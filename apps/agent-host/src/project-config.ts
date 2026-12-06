import { isUtf8 } from 'node:buffer'
import { createHash } from 'node:crypto'
import { closeSync, constants, fstatSync, lstatSync, openSync, readFileSync, realpathSync, type BigIntStats } from 'node:fs'
import { join, resolve } from 'node:path'

export interface ProjectConfigReadOptions {
  /** Test seam for an atomic save between `lstat` and `open`. */
  readonly testHooks?: { readonly afterLstat?: () => void }
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value)

/** 与桌面 project-config 的读取边界一致：普通文件、UTF-8、schemaVersion 1。 */
export function readProjectConfig(workspaceRoot: string, options: ProjectConfigReadOptions = {}): {
  value?: Record<string, unknown>; detailsRevision?: string; missing?: true; problem?: string
} {
  let root: string
  try {
    root = realpathSync.native(resolve(workspaceRoot))
    if (!lstatSync(root, { bigint: true }).isDirectory()) return { problem: '工程根目录不可用。' }
  } catch (error) {
    return { problem: `工程根目录不可用: ${error instanceof Error ? error.message : String(error)}` }
  }
  const file = join(root, 'mcustudio.json')
  let info: BigIntStats | undefined
  try {
    info = lstatSync(file, { bigint: true, throwIfNoEntry: false })
  } catch (error) {
    return { problem: `mcustudio.json 不可读: ${error instanceof Error ? error.message : String(error)}` }
  }
  if (info === undefined) return { missing: true }
  if (!info.isFile() || info.nlink !== 1n) return { problem: 'mcustudio.json 必须是工程根目录中的普通文件。' }
  let fd: number | undefined
  try {
    options.testHooks?.afterLstat?.()
    fd = openSync(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0))
    const before = fstatSync(fd, { bigint: true })
    if (!unchangedConfig(info, before)) return { problem: 'mcustudio.json 已变更，请重试。' }
    const bytes = readFileSync(fd)
    const after = fstatSync(fd, { bigint: true })
    if (!unchangedConfig(info, after)) return { problem: 'mcustudio.json 已变更，请重试。' }
    if (!isUtf8(bytes)) return { problem: 'mcustudio.json 必须使用 UTF-8 编码。' }
    const value: unknown = JSON.parse(bytes.toString('utf8'))
    if (!isRecord(value)) return { problem: 'mcustudio.json 顶层必须是对象' }
    if (value['schemaVersion'] !== undefined && value['schemaVersion'] !== 1) {
      return { problem: `不支持的 mcustudio.json schemaVersion：${String(value['schemaVersion'])}` }
    }
    return { value, detailsRevision: `sha256:${createHash('sha256').update(bytes).digest('hex')}` }
  } catch (error) {
    return { problem: `mcustudio.json 不可读: ${error instanceof Error ? error.message : String(error)}` }
  } finally {
    if (fd !== undefined) closeSync(fd)
  }
}

function sameFile(left: BigIntStats, right: BigIntStats): boolean {
  return left.dev === right.dev && left.ino === right.ino
}

function unchangedConfig(initial: BigIntStats, current: BigIntStats): boolean {
  return current.isFile() && current.nlink === 1n && sameFile(initial, current)
    && initial.size === current.size && initial.mtimeNs === current.mtimeNs && initial.ctimeNs === current.ctimeNs
}
