import { createHash } from 'node:crypto'
import { realpathSync } from 'node:fs'
import { parse, resolve } from 'node:path'

const isWindows = process.platform === 'win32'

function stripExtendedPrefix(value: string): string {
  if (!isWindows) return value
  if (value.startsWith('\\\\?\\UNC\\')) return `\\\\${value.slice('\\\\?\\UNC\\'.length)}`
  if (value.startsWith('\\\\?\\')) return value.slice(4)
  return value
}

function trimTrailingSeparators(value: string): string {
  const root = parse(value).root
  if (value === root) return value
  const separator = (char: string | undefined): boolean => char === '/' || (isWindows && char === '\\')
  let end = value.length
  while (end > root.length && separator(value[end - 1])) end -= 1
  return value.slice(0, end)
}

/**
 * 规范绝对路径：只用于比较、窗口去重和安全边界，不代表持久化 workspaceId。
 * 路径存在时解析 realpath；不存在时保留词法绝对路径，不对未来路径做推断。
 */
export function canonicalAbsolutePath(input: string): string {
  if (typeof input !== 'string' || input.trim() === '' || input.includes('\0')) {
    throw new Error('path must be a non-empty string without NUL')
  }
  const absolute = resolve(input)
  let real = absolute
  try {
    real = realpathSync.native(absolute)
  } catch {
    // A missing path is still a valid lexical path; callers that write will fail later.
  }
  const normalized = trimTrailingSeparators(stripExtendedPrefix(real))
  return isWindows ? normalized.toLowerCase() : normalized
}

/** 工程根的规范比较键；Windows 大小写不敏感，macOS/Linux 保留真实大小写。 */
export function canonicalWorkspaceRoot(input: string): string {
  return canonicalAbsolutePath(input)
}

/** Phase 1 的持久化 workspaceId 公式，必须与旧版逐字一致。 */
export function workspaceLegacyId(input: string): string {
  if (typeof input !== 'string' || input.trim() === '' || input.includes('\0')) {
    throw new Error('workspace path must be a non-empty string without NUL')
  }
  const absolute = resolve(input)
  const normalized = isWindows ? absolute.toLowerCase() : absolute
  return `workspace-${createHash('sha256').update(normalized).digest('hex')}`
}

/** 规范 ID：别名、junction、大小写和尾分隔符共享同一 ID。 */
export function workspaceCanonicalId(input: string): string {
  return `workspace-${createHash('sha256').update(canonicalWorkspaceRoot(input)).digest('hex')}`
}

/** Host 进程使用的真实工程路径：解析 junction/符号链接，保留大小写用于显示和终端。 */
export function workspaceRealPath(input: string): string {
  if (typeof input !== 'string' || input.trim() === '' || input.includes('\0')) {
    throw new Error('workspace path must be a non-empty string without NUL')
  }
  const absolute = resolve(input)
  let real = absolute
  try {
    real = realpathSync.native(absolute)
  } catch {
    // 目录暂不存在时保留绝对路径；Host 启动会在真正访问时失败。
  }
  return trimTrailingSeparators(stripExtendedPrefix(real))
}

/** 当前持久化语义：Phase 2 使用 canonical ID；旧 ID 仅作为读取别名。 */
export function workspaceIdForRoot(input: string): string {
  return workspaceCanonicalId(input)
}

/** 同一工程别名（junction、符号链接、大小写、尾分隔符）比较。 */
export function sameWorkspace(left: string, right: string): boolean {
  return canonicalWorkspaceRoot(left) === canonicalWorkspaceRoot(right)
}
