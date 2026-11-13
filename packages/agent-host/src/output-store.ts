/** 命令输出的会话内存储；只保留执行器返回的内容，超限丢弃部分无法恢复。 */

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

/** 单个输出上限；超出即丢弃最旧记录，避免长会话无限增长。 */
const MAX_ENTRIES = 100
const MAX_BYTES = 4 * 1024 * 1024

export function createCommandOutputStore(): CommandOutputStore {
  const entries = new Map<string, CommandOutputEntry>()
  let bytes = 0

  const sizeOf = (entry: CommandOutputEntry): number =>
    Buffer.byteLength(entry.stdout, 'utf8') + Buffer.byteLength(entry.stderr, 'utf8')

  return {
    put(entry: CommandOutputEntry): void {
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
      return entries.get(toolCallId)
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
