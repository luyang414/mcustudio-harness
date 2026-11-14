import type { CodingView } from '@agent-desktop/desktop-protocol'
import { retainedToolResult } from './projection'

/** Observation reads only committed retained data. It never invokes a tool or expands clipped output. */
export async function* observeToolResult(views: AsyncIterable<CodingView>, seq: number, signal: AbortSignal,
  loadOlder?: (seq: number) => Promise<ReturnType<typeof retainedToolResult>>) {
  if (!Number.isSafeInteger(seq) || seq < 0) throw new Error('工具结果序号无效。')
  let previous: string | undefined
  let historical: ReturnType<typeof retainedToolResult>
  let historyRead = false
  for await (const coding of views) {
    if (signal.aborted) return
    let value = retainedToolResult(coding, seq)
    if (value === undefined && !historyRead && loadOlder !== undefined && coding.journal !== undefined && seq <= coding.journal.cursor) {
      historical = await loadOlder(seq)
      historyRead = true
      if (signal.aborted) return
    }
    value ??= historical
    const next = value === undefined ? { available: false as const } : { available: true as const, value }
    const key = JSON.stringify(next)
    if (key !== previous) { previous = key; yield next }
  }
}
