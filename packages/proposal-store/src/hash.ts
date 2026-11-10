import { createHash } from 'node:crypto'
import { readFileSync, realpathSync, statSync } from 'node:fs'
import { isAbsolute, relative, resolve } from 'node:path'
import type { FileFingerprint, Precondition } from './types.js'

/** 单文件 ≤8 MiB 直接哈希字节；更大文件按 8 MiB 分块。 */
export const INLINE_LIMIT_BYTES = 8 * 1024 * 1024
const CHUNK_BYTES = 8 * 1024 * 1024

export function sha256(data: Buffer | string): string {
  return createHash('sha256').update(data).digest('hex')
}

function hashBufferChunked(buffer: Buffer): string {
  const digest = createHash('sha256')
  digest.update(`size:${buffer.length}\n`)
  for (let offset = 0; offset < buffer.length; offset += CHUNK_BYTES) {
    digest.update(sha256(buffer.subarray(offset, offset + CHUNK_BYTES)))
    digest.update('\n')
  }
  return digest.digest('hex')
}

export function fingerprintFile(workspaceRoot: string, path: string): FileFingerprint {
  const root = realpathSync.native(resolve(workspaceRoot))
  const absolute = realpathSync.native(resolve(path))
  const rel = relative(root, absolute)
  if (rel.startsWith('..') || isAbsolute(rel) || rel === '') throw new Error(`path outside workspace: ${path}`)
  const buffer = readFileSync(absolute)
  if (buffer.length !== statSync(absolute).size) throw new Error(`file changed while hashing: ${path}`)
  const digest = buffer.length <= INLINE_LIMIT_BYTES ? sha256(buffer) : hashBufferChunked(buffer)
  return { path: rel.replaceAll('\\', '/'), size: buffer.length, sha256: digest }
}

/** 多文件按相对路径字典序拼接；单文件直接使用其内容哈希。 */
export function preconditionHash(files: readonly FileFingerprint[]): string {
  if (files.length === 0) throw new Error('precondition requires at least one file')
  if (files.length === 1) {
    const [only] = files
    if (!only) throw new Error('precondition requires at least one file')
    return only.sha256
  }
  const sorted = [...files].sort((left, right) => left.path.localeCompare(right.path))
  return sha256(sorted.map((file) => `${file.path}\0${file.size}\0${file.sha256}`).join('\n'))
}

export function filePrecondition(workspaceRoot: string, paths: readonly string[]): Precondition {
  const files = [...new Set(paths)].map((path) => fingerprintFile(workspaceRoot, path))
  return { kind: 'files', files, preconditionHash: preconditionHash(files) }
}

export function nonePrecondition(): Precondition {
  return { kind: 'none', preconditionHash: null }
}

/** 结构一致性：只校验传入的 files 与 hash 是否自洽，不读盘。 */
export function verifyPrecondition(precondition: Precondition): boolean {
  if (precondition.kind === 'none') return precondition.preconditionHash === null
  try {
    return preconditionHash(precondition.files) === precondition.preconditionHash
  } catch {
    return false
  }
}

/** 执行前唯一可信校验：按当前磁盘内容重算指纹。 */
export function verifyPreconditionOnDisk(workspaceRoot: string, precondition: Precondition): boolean {
  if (precondition.kind === 'none') return precondition.preconditionHash === null
  try {
    const fresh = precondition.files.map((file) => fingerprintFile(workspaceRoot, resolve(workspaceRoot, file.path)))
    if (fresh.length !== precondition.files.length) return false
    for (let index = 0; index < fresh.length; index += 1) {
      const before = precondition.files[index]
      const after = fresh[index]
      if (!before || !after) return false
      if (before.path !== after.path || before.size !== after.size || before.sha256 !== after.sha256) return false
    }
    return preconditionHash(fresh) === precondition.preconditionHash
  } catch {
    return false
  }
}
