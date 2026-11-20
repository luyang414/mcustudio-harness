/**
 * 固定入口执行器：`python -B kb_local_query.py`，无命令行参数，stdin 一份宿主信封，
 * stdout 恰好一份契约回执，stderr 诊断。
 *
 * 这里只负责进程边界：超时、取消、stdout/stderr 限额、退出码与回执解析。
 * 语义校验（请求/回执/资产）在 `protocol.ts`、`runtime.ts` 与本模块的调用方完成。
 */
import { spawn, spawnSync } from 'node:child_process'
import { dirname } from 'node:path'
import { MAX_RECEIPT_BYTES, type AdapterReceipt } from './protocol.js'

/** stderr 只用于诊断；超出上限截断，避免无界占用内存。 */
const MAX_STDERR_BYTES = 32 * 1024
const MAX_STDOUT_BYTES = MAX_RECEIPT_BYTES + 8 * 1024
/** 取消/超时后等待进程收敛的上限；超时则强制结束进程树。 */
const KILL_GRACE_MS = 500

export interface ExecutorOutcome {
  readonly status: 'receipt'
  readonly receipt: AdapterReceipt
  readonly exitCode: number
  readonly stderr: string
}

export interface ExecutorFailure {
  readonly status: 'error'
  readonly code: 'executor_unavailable' | 'execution_timeout' | 'cancelled' | 'result_invalid'
  readonly detail: string
  readonly exitCode: number | null
  readonly stderr: string
}

export type ExecutorResult = ExecutorOutcome | ExecutorFailure

export interface ExecutorRequest {
  readonly python: string
  readonly entry: string
  readonly document: unknown
  readonly timeoutMs: number
  readonly signal?: AbortSignal | undefined
  /** 仅用于诊断与测试注入：默认 `dirname(entry)`。 */
  readonly cwd?: string | undefined
}

function killTree(pid: number | undefined): void {
  if (pid === undefined) return
  try {
    if (process.platform === 'win32') {
      spawnSync('taskkill', ['/T', '/F', '/PID', String(pid)], { stdio: 'ignore', windowsHide: true })
    } else {
      process.kill(-pid, 'SIGKILL')
    }
  } catch {
    try { process.kill(pid, 'SIGKILL') } catch { /* 进程已退出 */ }
  }
}

/**
 * 启动固定入口并等待其契约回执。
 *
 * 取消与超时都会结束进程树并返回分类错误；调用方据此记录同一 `request_id`，
 * 不产出成功回执。
 */
export async function runLocalQuery(request: ExecutorRequest): Promise<ExecutorResult> {
  const document = `${JSON.stringify(request.document)}\n`
  const pythonArgs = ['-B', request.entry]
  const cwd = request.cwd ?? dirname(request.entry)
  return await new Promise<ExecutorResult>((resolve) => {
    let settled = false
    let stdout = ''
    let stderr = ''
    let stdoutBytes = 0
    let timedOut = false
    let aborted = request.signal?.aborted === true
    let timer: NodeJS.Timeout | undefined
    let child: ReturnType<typeof spawn> | undefined
    const finish = (result: ExecutorResult): void => {
      if (settled) return
      settled = true
      if (timer !== undefined) clearTimeout(timer)
      request.signal?.removeEventListener('abort', onAbort)
      resolve(result)
    }
    const terminate = (code: 'cancelled' | 'execution_timeout', detail: string): void => {
      killTree(child?.pid)
      setTimeout(() => finish({ status: 'error', code, detail, exitCode: null, stderr: stderr.slice(-4000) }), KILL_GRACE_MS).unref()
    }
    const onAbort = (): void => {
      aborted = true
      terminate('cancelled', 'knowledge invocation was cancelled before its receipt was published')
    }
    try {
      child = spawn(request.python, pythonArgs, {
        cwd,
        stdio: ['pipe', 'pipe', 'pipe'],
        windowsHide: true,
        env: { ...process.env, PYTHONUTF8: '1', PYTHONDONTWRITEBYTECODE: '1' },
        ...(process.platform === 'win32' ? {} : { detached: true }),
      })
    } catch (error) {
      finish({ status: 'error', code: 'executor_unavailable', detail: error instanceof Error ? error.message : String(error), exitCode: null, stderr: '' })
      return
    }
    const timerSet = setTimeout(() => {
      timedOut = true
      terminate('execution_timeout', `knowledge invocation exceeded ${request.timeoutMs} ms`)
    }, request.timeoutMs)
    timerSet.unref()
    timer = timerSet
    if (request.signal !== undefined) {
      if (aborted) {
        onAbort()
        return
      }
      request.signal.addEventListener('abort', onAbort, { once: true })
    }
    child.on('error', (error) => {
      finish({ status: 'error', code: 'executor_unavailable', detail: error.message, exitCode: null, stderr: stderr.slice(-4000) })
    })
    child.stdout?.setEncoding('utf8')
    child.stdout?.on('data', (chunk: string) => {
      stdoutBytes += Buffer.byteLength(chunk, 'utf8')
      if (stdoutBytes > MAX_STDOUT_BYTES) {
        killTree(child?.pid)
        finish({ status: 'error', code: 'result_invalid', detail: `receipt exceeds ${MAX_RECEIPT_BYTES} bytes`, exitCode: null, stderr: stderr.slice(-4000) })
        return
      }
      stdout += chunk
    })
    child.stderr?.setEncoding('utf8')
    child.stderr?.on('data', (chunk: string) => {
      if (stderr.length < MAX_STDERR_BYTES) stderr += chunk.slice(0, MAX_STDERR_BYTES - stderr.length)
    })
    child.stdin?.on('error', () => { /* 入口提前退出时忽略 EPIPE；退出码/回执说明原因。 */ })
    child.stdin?.end(document)
    child.on('close', (code) => {
      if (settled) return
      if (aborted) {
        finish({ status: 'error', code: 'cancelled', detail: 'knowledge invocation was cancelled before its receipt was published', exitCode: code, stderr: stderr.slice(-4000) })
        return
      }
      if (timedOut) {
        finish({ status: 'error', code: 'execution_timeout', detail: `knowledge invocation exceeded ${request.timeoutMs} ms`, exitCode: code, stderr: stderr.slice(-4000) })
        return
      }
      const text = stdout.trim()
      if (text === '') {
        finish({ status: 'error', code: 'result_invalid', detail: `knowledge entry produced no receipt (exit ${code ?? 'unknown'})`, exitCode: code, stderr: stderr.slice(-4000) })
        return
      }
      let parsed: unknown
      try {
        parsed = JSON.parse(text)
      } catch (error) {
        finish({ status: 'error', code: 'result_invalid', detail: `knowledge receipt is not valid JSON: ${error instanceof Error ? error.message : String(error)}`, exitCode: code, stderr: stderr.slice(-4000) })
        return
      }
      if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
        finish({ status: 'error', code: 'result_invalid', detail: 'knowledge receipt is not a JSON object', exitCode: code, stderr: stderr.slice(-4000) })
        return
      }
      finish({ status: 'receipt', receipt: parsed as AdapterReceipt, exitCode: code ?? 0, stderr: stderr.slice(-4000) })
    })
  })
}
