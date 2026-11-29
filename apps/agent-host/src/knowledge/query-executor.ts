/**
 * 受验证的知识查询执行器。
 *
 * 查询只从内存中的已验证包运行：query.cjs 与 references/knowledge 由 Host 读取并
 * 逐文件核对，子进程用虚拟只读 fs 执行。校验后磁盘内容即使被替换，也不会进入本次查询。
 */
import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { KnowledgeSkillEntry, KnowledgeSkillManifest, KnowledgeSkillStore } from './skill-store.js'

const MAX_REQUEST_BYTES = 16 * 1024
const MAX_OUTPUT_BYTES = 4 * 1024 * 1024
const DEFAULT_TIMEOUT_MS = 30_000
const KNOWLEDGE_PREFIX = 'references/knowledge/'

export interface KnowledgeQueryBundle {
  readonly entryPath: string
  readonly packRoot: string
  readonly entrySource: Buffer
  readonly files: ReadonlyMap<string, Buffer>
}

export interface KnowledgeQueryReceipt {
  readonly status: string
  readonly data?: unknown
  readonly [key: string]: unknown
}

export type KnowledgeQueryRunResult =
  | { readonly status: 'ok'; readonly receipt: KnowledgeQueryReceipt }
  | { readonly status: 'error'; readonly code: string; readonly message: string }

export interface KnowledgeQueryRunOptions {
  readonly request: Record<string, unknown>
  readonly timeoutMs?: number
  readonly signal?: AbortSignal
}

const RUNNER_SOURCE = String.raw`
const fs = require('node:fs')
const path = require('node:path')
const Module = require('node:module')
const input = fs.readFileSync(0, 'utf8')
const bundle = JSON.parse(input)
const files = new Map(Object.entries(bundle.files).map(([key, value]) => [path.resolve(key), Buffer.from(value, 'base64')]))
const readFileSync = (file, encoding) => {
  const data = files.get(path.resolve(String(file)))
  if (data === undefined) throw new Error('virtual file unavailable: ' + String(file))
  return encoding === undefined ? Buffer.from(data) : data.toString(encoding)
}
const existsSync = file => files.has(path.resolve(String(file)))
const virtualFs = { readFileSync, existsSync }
const originalRequire = Module.prototype.require
Module.prototype.require = function (id) {
  if (id === 'fs' || id === 'node:fs') return virtualFs
  if (id === 'path' || id === 'node:path') return path
  throw new Error('module not allowed: ' + id)
}
const loaded = new Module(bundle.entryPath, module)
loaded.filename = bundle.entryPath
loaded.paths = []
loaded._compile(Buffer.from(bundle.entrySource, 'base64').toString('utf8'), bundle.entryPath)
if (typeof loaded.exports.query !== 'function') throw new Error('query export missing')
const receipt = loaded.exports.query(bundle.packRoot, bundle.request)
process.stdout.write(JSON.stringify(receipt))
`

function sha256(bytes: Buffer): string {
  return createHash('sha256').update(bytes).digest('hex')
}

function virtualPath(path: string): string {
  return `/kb/${path}`
}

/** 从已安装版本构造内存查询包；query.cjs 与 knowledge 数据逐个核对。 */
export function buildKnowledgeQueryBundle(store: KnowledgeSkillStore, entry: KnowledgeSkillEntry): KnowledgeQueryBundle {
  const manifest: KnowledgeSkillManifest = store.manifest(entry)
  const directory = store.directory(entry)
  const declared = new Map(manifest.files.map(file => [file.path, file]))
  const queryEntry = declared.get('query.cjs')
  if (queryEntry === undefined) throw new Error('query.cjs is not declared by the skill manifest')
  const entrySource = readFileSync(join(directory, 'query.cjs'))
  if (entrySource.length !== queryEntry.bytes || sha256(entrySource) !== queryEntry.sha256) {
    throw new Error('query.cjs changed after verification')
  }
  const files = new Map<string, Buffer>()
  for (const file of manifest.files) {
    if (!file.path.startsWith(KNOWLEDGE_PREFIX)) continue
    const bytes = readFileSync(join(directory, ...file.path.split('/')))
    if (bytes.length !== file.bytes || sha256(bytes) !== file.sha256) {
      throw new Error(`${file.path} changed after verification`)
    }
    files.set(virtualPath(file.path.slice(KNOWLEDGE_PREFIX.length)), bytes)
  }
  if (!files.has(virtualPath('manifest.json'))) throw new Error('references/knowledge/manifest.json is missing')
  return { entryPath: virtualPath('query.cjs'), packRoot: '/kb', entrySource, files }
}

/** 执行已验证查询包；不把 store 路径交给子进程。 */
export async function runKnowledgeQuery(
  bundle: KnowledgeQueryBundle,
  options: KnowledgeQueryRunOptions,
): Promise<KnowledgeQueryRunResult> {
  const request = JSON.stringify(options.request)
  if (Buffer.byteLength(request, 'utf8') > MAX_REQUEST_BYTES) {
    return { status: 'error', code: 'request_too_large', message: 'knowledge request is too large' }
  }
  const files: Record<string, string> = {}
  for (const [path, bytes] of bundle.files) files[path] = bytes.toString('base64')
  const payload = JSON.stringify({
    entryPath: bundle.entryPath,
    packRoot: bundle.packRoot,
    entrySource: bundle.entrySource.toString('base64'),
    files,
    request: options.request,
  })
  return await new Promise((resolve) => {
    const env: NodeJS.ProcessEnv = {
      SystemRoot: process.env.SystemRoot,
      WINDIR: process.env.WINDIR,
      TEMP: process.env.TEMP,
      TMP: process.env.TMP,
      PATH: process.env.PATH,
      ...(process.versions.electron === undefined ? {} : { ELECTRON_RUN_AS_NODE: '1' }),
    }
    const child = spawn(process.execPath, ['-e', RUNNER_SOURCE], {
      cwd: process.cwd(),
      env,
      shell: false,
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'pipe'],
    })
    let stdout = ''
    let stderr = ''
    let settled = false
    let timer: ReturnType<typeof setTimeout> | undefined
    const finish = (result: KnowledgeQueryRunResult): void => {
      if (settled) return
      settled = true
      if (timer !== undefined) clearTimeout(timer)
      options.signal?.removeEventListener('abort', onAbort)
      resolve(result)
    }
    const kill = (): void => {
      try { child.kill() } catch { /* already exited */ }
      if (process.platform === 'win32' && child.pid !== undefined) {
        try { spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true }) } catch { /* best effort */ }
      }
    }
    const onAbort = (): void => {
      kill()
      finish({ status: 'error', code: 'cancelled', message: 'knowledge query was cancelled' })
    }
    if (options.signal?.aborted === true) {
      onAbort()
      return
    }
    options.signal?.addEventListener('abort', onAbort, { once: true })
    timer = setTimeout(() => {
      kill()
      finish({ status: 'error', code: 'timeout', message: 'knowledge query timed out' })
    }, options.timeoutMs ?? DEFAULT_TIMEOUT_MS)
    child.stdout.setEncoding('utf8')
    child.stderr.setEncoding('utf8')
    child.stdout.on('data', (chunk: string) => {
      stdout += chunk
      if (Buffer.byteLength(stdout, 'utf8') > MAX_OUTPUT_BYTES) {
        kill()
        finish({ status: 'error', code: 'output_too_large', message: 'knowledge query output is too large' })
      }
    })
    child.stderr.on('data', (chunk: string) => { stderr = (stderr + chunk).slice(-16_384) })
    child.on('error', (error) => finish({ status: 'error', code: 'spawn_failed', message: error.message }))
    child.on('close', (code) => {
      if (settled) return
      if (code !== 0) {
        finish({ status: 'error', code: 'query_failed', message: stderr.trim() || `knowledge query exited ${code ?? 'unknown'}` })
        return
      }
      let receipt: unknown
      try {
        receipt = JSON.parse(stdout)
      } catch {
        finish({ status: 'error', code: 'receipt_invalid', message: 'knowledge query returned invalid JSON' })
        return
      }
      if (receipt === null || typeof receipt !== 'object' || Array.isArray(receipt)
        || typeof (receipt as { status?: unknown }).status !== 'string') {
        finish({ status: 'error', code: 'receipt_invalid', message: 'knowledge query receipt is invalid' })
        return
      }
      finish({ status: 'ok', receipt: receipt as KnowledgeQueryReceipt })
    })
    child.stdin.on('error', () => undefined)
    child.stdin.end(payload)
  })
}
