/**
 * 受限令牌子进程：匿名管道 stdio + kill-on-close Job + 最小环境。
 * 移植自 DSH `win32-process/src/process.ts`（MIT，DSH-005），差异均在此登记：
 *  - 显式构造 UTF-16 环境块（`lpEnvironment` + `CREATE_UNICODE_ENVIRONMENT`），
 *    不再像 DSH 那样改宿主进程环境；子进程只拿到最小变量，不继承宿主密钥；
 *  - 管道子进程也放入 `KILL_ON_JOB_CLOSE` Job（DSH 只在继承 stdio 模式使用 Job），
 *    超时/取消可整棵进程树终止；
 *  - 等待与管道读取用非阻塞轮询（`WaitForSingleObject(handle, 0)` + 定时器），
 *    不阻塞 Electron 主进程；
 *  - 不继承调用方 stdio，不绑定 `uv_get_osfhandle` / control pipe。
 */

import { resolveExecutable as resolveExecutablePortable } from '../executable.js'
import * as abi from './abi.js'
import {
  allocProcessInfo,
  allocPtrSlot,
  allocStartupInfo,
  allocUint32,
  decodeProcessInfo,
  decodePtr,
  decodeUint32,
  encodeStartupInfo,
  freeNative,
  isNullPtr,
  throwLastError,
  throwWin32,
  type NativePtr,
  type Win32Bindings,
} from './ffi.js'

const PIPE_POLL_MS = 5
const EXIT_POLL_MS = 15
const READ_CHUNK = 64 * 1024

/** 按 CommandLineToArgvW 规则引用一个参数。 */
export function quoteArg(argument: string): string {
  if (argument === '') return '""'
  if (!/[\s"]/u.test(argument)) return argument
  let quoted = '"'
  for (let index = 0; index < argument.length; index++) {
    let backslashes = 0
    while (index < argument.length && argument.charAt(index) === '\\') {
      backslashes += 1
      index += 1
    }
    if (index === argument.length) {
      quoted += '\\'.repeat(backslashes * 2)
    } else if (argument.charAt(index) === '"') {
      quoted += '\\'.repeat(backslashes * 2 + 1) + '"'
    } else {
      quoted += '\\'.repeat(backslashes) + argument.charAt(index)
    }
  }
  return quoted + '"'
}

export function buildCommandLine(program: string, args: readonly string[]): string {
  return [program, ...args].map(quoteArg).join(' ')
}

/** 生成 UTF-16 环境块（键名不区分大小写排序，与 Windows 惯例一致）。 */
export function buildEnvironmentBlock(env: Readonly<Record<string, string>>): Buffer {
  const entries = Object.entries(env)
    .sort(([left], [right]) => {
      const a = left.toUpperCase()
      const b = right.toUpperCase()
      return a < b ? -1 : a > b ? 1 : 0
    })
    .map(([key, value]) => `${key}=${value}`)
  return Buffer.from(`${entries.join('\0')}\0\0`, 'utf16le')
}

/**
 * Win32 后端的可执行文件解析：与跨平台实现共用同一套规则，非 Windows 直接返回
 * undefined（AclSandbox 本身只在 Windows 可用）。找不到必须由调用方 fail-closed。
 */
export function resolveExecutable(command: string, pathEnv: string): string | undefined {
  if (process.platform !== 'win32') return undefined
  return resolveExecutablePortable(command, pathEnv, 'win32')
}

function closeBestEffort(api: Win32Bindings, handle: NativePtr | null | undefined): void {
  if (!isNullPtr(handle)) api.closeHandle(handle)
}

function createKillOnCloseJob(api: Win32Bindings): NativePtr {
  const job = api.createJobObjectW(null, null)
  if (isNullPtr(job)) throwLastError(api, 'CreateJobObjectW')
  const information = Buffer.alloc(abi.JOBOBJECT_EXTENDED_LIMIT_SIZE)
  information.writeUInt32LE(abi.JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE, abi.JOBOBJECT_EXTENDED_LIMIT_FLAGS_OFFSET)
  if (api.setInformationJobObject(job, abi.JobObjectExtendedLimitInformation, information, information.length) === 0) {
    const win32Code = api.getLastError()
    api.closeHandle(job)
    throwWin32(api, 'SetInformationJobObject', win32Code)
  }
  return job
}

interface PipePair {
  read: NativePtr
  write: NativePtr
}

function createPipe(api: Win32Bindings): PipePair {
  const readSlot = allocPtrSlot()
  const writeSlot = allocPtrSlot()
  try {
    if (api.createPipe(readSlot, writeSlot, null, 0) === 0) throwLastError(api, 'CreatePipe')
    const read = decodePtr(readSlot)
    const write = decodePtr(writeSlot)
    if (read === null || write === null) {
      closeBestEffort(api, read)
      closeBestEffort(api, write)
      throwLastError(api, 'CreatePipe', '管道句柄为空')
    }
    return { read, write }
  } finally {
    freeNative(readSlot)
    freeNative(writeSlot)
  }
}

export interface SpawnRestrictedOptions {
  /** 已解析的绝对可执行文件路径。 */
  applicationName: string
  /** 传给子进程的 argv[0]（原命令名）。 */
  command: string
  args: readonly string[]
  cwd: string
  /** 只传给子进程的最小环境；不会泄漏宿主其余变量。 */
  env: Readonly<Record<string, string>>
}

export interface RestrictedChild {
  pid: number
  process: NativePtr
  job: NativePtr
  stdoutRead: NativePtr
  stderrRead: NativePtr
}

/** 创建受限子进程（挂起 → 分配 Job → 恢复）。任何失败都清理已创建资源并抛出。 */
export function spawnRestricted(api: Win32Bindings, token: NativePtr, options: SpawnRestrictedOptions): RestrictedChild {
  const owned = new Set<NativePtr>()
  let job: NativePtr | undefined
  let startupInfo: NativePtr | undefined
  let processInfo: NativePtr | undefined
  try {
    job = createKillOnCloseJob(api)
    const stdIn = createPipe(api)
    owned.add(stdIn.read).add(stdIn.write)
    const stdOut = createPipe(api)
    owned.add(stdOut.read).add(stdOut.write)
    const stdErr = createPipe(api)
    owned.add(stdErr.read).add(stdErr.write)

    for (const [handle, label] of [
      [stdIn.read, 'stdin 读端'],
      [stdOut.write, 'stdout 写端'],
      [stdErr.write, 'stderr 写端'],
    ] as const) {
      if (api.setHandleInformation(handle, abi.HANDLE_FLAG_INHERIT, abi.HANDLE_FLAG_INHERIT) === 0) {
        throwLastError(api, 'SetHandleInformation', label)
      }
    }

    startupInfo = allocStartupInfo()
    encodeStartupInfo(startupInfo, {
      cb: abi.STARTUPINFOW_SIZE,
      dwFlags: abi.STARTF_USESTDHANDLES | abi.STARTF_USESHOWWINDOW,
      wShowWindow: abi.SW_HIDE,
      hStdInput: stdIn.read,
      hStdOutput: stdOut.write,
      hStdError: stdErr.write,
    })
    processInfo = allocProcessInfo()
    const created = api.createProcessAsUserW(
      token,
      options.applicationName,
      buildCommandLine(options.command, options.args),
      null,
      null,
      1,
      abi.CREATE_SUSPENDED | abi.CREATE_UNICODE_ENVIRONMENT,
      buildEnvironmentBlock(options.env),
      options.cwd,
      startupInfo,
      processInfo,
    )
    if (created === 0) {
      throwWin32(api, 'CreateProcessAsUserW', api.getLastError(), `command: ${options.applicationName}, cwd: ${options.cwd}`)
    }

    const info = decodeProcessInfo(processInfo)
    if (info.hProcess === null || info.hThread === null) {
      if (info.hProcess !== null) api.terminateProcess(info.hProcess, 1)
      closeBestEffort(api, info.hThread)
      closeBestEffort(api, info.hProcess)
      throw new Error(`CreateProcessAsUserW 成功但进程/线程句柄为空（pid ${info.dwProcessId}）`)
    }
    owned.add(info.hProcess)

    if (api.assignProcessToJobObject(job, info.hProcess) === 0) {
      const win32Code = api.getLastError()
      api.terminateProcess(info.hProcess, 1)
      closeBestEffort(api, info.hThread)
      throwWin32(api, 'AssignProcessToJobObject', win32Code, `pid ${info.dwProcessId}`)
    }
    if (api.resumeThread(info.hThread) === 0xFFFFFFFF) {
      const win32Code = api.getLastError()
      api.terminateJobObject(job, 1)
      closeBestEffort(api, info.hThread)
      throwWin32(api, 'ResumeThread', win32Code, `pid ${info.dwProcessId}`)
    }
    api.closeHandle(info.hThread)

    // 父进程不再需要子进程端的管道副本：关闭后子进程退出时读端才会收到 EOF。
    closeBestEffort(api, stdIn.read)
    closeBestEffort(api, stdIn.write)
    closeBestEffort(api, stdOut.write)
    closeBestEffort(api, stdErr.write)
    owned.delete(stdIn.read)
    owned.delete(stdIn.write)
    owned.delete(stdOut.write)
    owned.delete(stdErr.write)
    owned.delete(info.hProcess)

    return {
      pid: info.dwProcessId,
      process: info.hProcess,
      job,
      stdoutRead: stdOut.read,
      stderrRead: stdErr.read,
    }
  } catch (error) {
    for (const handle of owned) api.closeHandle(handle)
    closeBestEffort(api, job)
    throw error
  } finally {
    freeNative(processInfo)
    freeNative(startupInfo)
  }
}

export interface DrainResult {
  data: Buffer
  truncated: boolean
}

/** 读完一个匿名管道；超出 cap 的字节继续读走但丢弃，避免子进程写满管道阻塞。 */
export async function drainPipe(
  api: Win32Bindings,
  handle: NativePtr,
  capBytes: number,
  stop?: AbortSignal,
  onChunk?: (chunk: Buffer, truncated: boolean) => void,
): Promise<DrainResult> {
  const chunks: Buffer[] = []
  let total = 0
  let truncated = false
  const countSlot = allocUint32()
  try {
    for (;;) {
      if (stop?.aborted === true) break
      if (api.peekNamedPipe(handle, null, 0, null, countSlot, null) === 0) {
        const win32Code = api.getLastError()
        if (win32Code === abi.ERROR_BROKEN_PIPE || win32Code === abi.ERROR_NO_DATA) break
        throwLastError(api, 'PeekNamedPipe', `读取 ${chunks.length} 个分片后失败`)
      }
      const available = decodeUint32(countSlot)
      if (available > 0) {
        const size = Math.min(available, READ_CHUNK)
        const chunk = Buffer.alloc(size)
        if (api.readFile(handle, chunk, size, countSlot, null) === 0) {
          throwLastError(api, 'ReadFile', `读取 ${chunks.length} 个分片后失败`)
        }
        const read = chunk.subarray(0, decodeUint32(countSlot))
        const wasTruncated: boolean = truncated
        let kept = Buffer.alloc(0)
        if (total < capBytes) {
          const keep = Math.min(read.length, capBytes - total)
          kept = read.subarray(0, keep)
          chunks.push(kept)
          total += keep
          if (keep < read.length) truncated = true
        } else {
          truncated = true
        }
        if (kept.length > 0 || truncated !== wasTruncated) onChunk?.(kept, truncated)
      }
      await new Promise<void>((resolve) => setTimeout(resolve, PIPE_POLL_MS))
    }
    return { data: Buffer.concat(chunks), truncated }
  } finally {
    freeNative(countSlot)
    api.closeHandle(handle)
  }
}

export interface ExitResult {
  exitCode: number
  timedOut: boolean
  aborted: boolean
}

/**
 * 轮询等待子进程退出；超时或取消时终止整个 Job（含孙进程）。
 * 无论成功失败都关闭进程与 Job 句柄。
 */
export async function waitForExit(
  api: Win32Bindings,
  processHandle: NativePtr,
  job: NativePtr,
  options: { timeoutMs: number; signal?: AbortSignal },
): Promise<ExitResult> {
  const deadline = Date.now() + options.timeoutMs
  let killReason: 'timeout' | 'abort' | null = null
  const kill = (reason: 'timeout' | 'abort'): void => {
    if (killReason !== null) return
    killReason = reason
    api.terminateJobObject(job, 1)
  }
  const onAbort = (): void => kill('abort')
  options.signal?.addEventListener('abort', onAbort, { once: true })
  try {
    for (;;) {
      if (options.signal?.aborted === true) kill('abort')
      const wait = api.waitForSingleObject(processHandle, 0)
      if (wait === abi.WAIT_FAILED) throwLastError(api, 'WaitForSingleObject')
      if (wait === abi.ERROR_SUCCESS) {
        const exitCodeSlot = allocUint32()
        try {
          if (api.getExitCodeProcess(processHandle, exitCodeSlot) === 0) throwLastError(api, 'GetExitCodeProcess')
          return { exitCode: decodeUint32(exitCodeSlot), timedOut: killReason === 'timeout', aborted: killReason === 'abort' }
        } finally {
          freeNative(exitCodeSlot)
        }
      }
      if (killReason === null && Date.now() >= deadline) kill('timeout')
      await new Promise<void>((resolve) => setTimeout(resolve, EXIT_POLL_MS))
    }
  } finally {
    options.signal?.removeEventListener('abort', onAbort)
    api.closeHandle(processHandle)
    closeBestEffort(api, job)
  }
}
