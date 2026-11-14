import type { CodingView } from '@agent-desktop/desktop-protocol'
import { retainedToolResult } from './projection'

/** Observation reads only committed retained data. It never invokes a tool or expands clipped output. */
export async function* observeToolResult(views: AsyncIterable<CodingView>, seq: number, signal: AbortSignal) {
  if (!Number.isSafeInteger(seq) || seq < 0) throw new Error('工具结果序号无效。')
  let previous: string | undefined
  for await (const coding of views) {
    if (signal.aborted) return
    const value = retainedToolResult(coding, seq)
    const next = value === undefined ? { available: false as const } : { available: true as const, value }
    const key = JSON.stringify(next)
    if (key !== previous) { previous = key; yield next }
  }
}
