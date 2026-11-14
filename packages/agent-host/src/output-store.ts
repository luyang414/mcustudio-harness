import { createHash, randomUUID } from 'node:crypto'
import { existsSync, lstatSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join, parse, resolve } from 'node:path'
/** 命令输出的会话缓存与可选持久存储；执行器未返回的内容无法恢复。 */

export interface CommandOutputEntry {
  toolCallId: string
  command: string
  stdout: string
  stderr: string
  exitCode: number | null
  truncated: boolean
}

export interface CommandOutputStore {
  put(entry: CommandOutputEntry): void
  get(toolCallId: string): CommandOutputEntry | undefined
  list(): readonly CommandOutputEntry[]
  clear(): void
}

/** 内存缓存预算；持久模式淘汰缓存后仍可按 ID 读取。 */
const MAX_ENTRIES = 100
const MAX_BYTES = 4 * 1024 * 1024
const MAX_PERSISTED_BYTES = 32 * 1024 * 1024

export function createCommandOutputStore(options?: { root: string; sessionId: string }): CommandOutputStore {
  const hash = (value: string) => createHash('sha256').update(value).digest('hex')
  const directory = options === undefined ? undefined : join(resolve(options.root), hash(options.sessionId))
  const check = (path: string): void => {
    let current = parse(path).root
    for (const part of path.slice(current.length).split(/[\\/]/u).filter(Boolean)) {
      current = join(current, part)
      if (existsSync(current) && lstatSync(current).isSymbolicLink()) throw new Error('Output storage cannot use symbolic links')
    }
  }
  const fileFor = (id: string) => join(directory!, `${hash(id)}.json`)

  const entries = new Map<string, CommandOutputEntry>()
  let bytes = 0

  const sizeOf = (entry: CommandOutputEntry): number =>
    Buffer.byteLength(entry.stdout, 'utf8') + Buffer.byteLength(entry.stderr, 'utf8')

  return {
    put(entry: CommandOutputEntry): void {
      if (directory !== undefined) {
        check(directory)
        mkdirSync(directory, { recursive: true, mode: 0o700 })
        const file = fileFor(entry.toolCallId)
        check(file)
        const temporary = `${file}.${randomUUID()}.tmp`
        try {
          const serialized = JSON.stringify(entry)
          if (Buffer.byteLength(serialized, 'utf8') > MAX_PERSISTED_BYTES) throw new Error('Retained output exceeds storage size limit')
          writeFileSync(temporary, serialized, { encoding: 'utf8', mode: 0o600, flag: 'wx' })
          renameSync(temporary, file)
        } finally { rmSync(temporary, { force: true }) }
      }
      const existing = entries.get(entry.toolCallId)
      if (existing !== undefined) bytes -= sizeOf(existing)
      entries.delete(entry.toolCallId)
      entries.set(entry.toolCallId, entry)
      bytes += sizeOf(entry)
      while (entries.size > MAX_ENTRIES || bytes > MAX_BYTES) {
        const oldest = entries.keys().next().value
        if (oldest === undefined || oldest === entry.toolCallId) break
        const dropped = entries.get(oldest)
        if (dropped !== undefined) bytes -= sizeOf(dropped)
        entries.delete(oldest)
      }
    },
    get(toolCallId: string): CommandOutputEntry | undefined {
      const cached = entries.get(toolCallId)
      if (cached !== undefined || directory === undefined) return cached
      const file = fileFor(toolCallId)
      check(file)
      if (!existsSync(file)) return undefined
      const stat = lstatSync(file)
      if (!stat.isFile() || stat.size > MAX_PERSISTED_BYTES) throw new Error('Invalid retained output file size or type')
      const entry: unknown = JSON.parse(readFileSync(file, 'utf8'))
      if (entry === null || typeof entry !== 'object' || Array.isArray(entry)) throw new Error('Invalid retained output')
      const row = entry as Record<string, unknown>
      if (row['toolCallId'] !== toolCallId || typeof row['command'] !== 'string' || typeof row['stdout'] !== 'string' || typeof row['stderr'] !== 'string' || typeof row['truncated'] !== 'boolean' || (row['exitCode'] !== null && (typeof row['exitCode'] !== 'number' || !Number.isSafeInteger(row['exitCode'])))) throw new Error('Invalid retained output')
      return entry as CommandOutputEntry
    },
    list(): readonly CommandOutputEntry[] {
      return [...entries.values()]
    },
    clear(): void {
      entries.clear()
      bytes = 0
    },
  }
}
