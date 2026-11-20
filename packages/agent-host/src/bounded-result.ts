import { MAX_UNTRUSTED_BYTES, neutralizeReservedMarkers } from '@agent-desktop/runtime-pi'
import type { CommandOutputStore } from './output-store.js'

/** 超过该字节数才启用有界取回；小结果保持原样内联，不改变既有行为。 */
export const BOUNDED_RESULT_THRESHOLD = 24 * 1024

/** head / tail 各 8 KiB，远低于包装层 64 KiB 预算，给保留标记消毒的膨胀留余量。 */
const HEAD_BYTES = 8 * 1024
const TAIL_BYTES = 8 * 1024

/**
 * 04′ P1：分页按最终可见字节预算，而不是固定码点数。
 * 包装层按 UTF-8 字节截断，若 nextOffset 仍按码点推进，续读会跳过被截掉的正文。
 * 24 KiB 给 JSON 元数据、包装标签与保留标记消毒留出余量，远低于 64 KiB。
 */
export const READ_OUTPUT_PAGE_BYTES = 24 * 1024

export function pageByBytes(chars: readonly string[], offset: number, limit: number,
  maxBytes: number = READ_OUTPUT_PAGE_BYTES): { text: string; nextOffset: number } {
  let end = offset
  let bytes = 0
  while (end < chars.length && end - offset < limit) {
    const char = chars[end]!
    const size = Buffer.byteLength(char, 'utf8')
    // 保底推进一个字符，避免 maxBytes 小于首字符字节数时返回空页导致调用方死循环。
    if (bytes + size > maxBytes && end > offset) break
    bytes += size
    end += 1
  }
  return { text: chars.slice(offset, end).join(''), nextOffset: end }
}

/** 保存失败时放在正文开头，确保包装层截断前模型可见；明确告知没有可回读记录。 */
function retentionFailureText(reason: string): string {
  return `[Result retention failed] ${reason} The complete result is included inline below, but it may be truncated by the context wrapper and there is NO retained copy to read back. Do not assume the inline body is complete.`
}

/**
 * 回读页必须保证「序列化 + 消毒」后仍完整可见：`wrapUntrusted` 先消毒再按 64 KiB 截断，
 * 保留标记（`[mcu-status]`、`<available_skills>` 等）转义后可能变长，所以按消毒后的字节数
 * 反算本页大小，保证 `nextOffset` 对应模型实际看到的全部正文，不会跳字。
 */
export function pageForUntrustedRead(chars: readonly string[], offset: number,
  limit: number, maxBytes = READ_OUTPUT_PAGE_BYTES): { text: string; nextOffset: number } {
  let take = limit
  for (;;) {
    const page = pageByBytes(chars, offset, take, maxBytes)
    const escapedBytes = Buffer.byteLength(neutralizeReservedMarkers(page.text), 'utf8')
    if (escapedBytes <= MAX_UNTRUSTED_BYTES - 256 || take <= 1) return page
    take = Math.max(1, Math.floor(take * 0.75))
  }
}

export interface BoundedResult {
  text: string
  retained: boolean
  error?: string
  omittedCharacters?: number
}

/** 按 UTF-8 字节预算取前缀，不拆坏 Unicode 码点。 */
function headWithin(text: string, budget: number): string {
  const out: string[] = []
  let bytes = 0
  for (const char of text) {
    const size = Buffer.byteLength(char, 'utf8')
    if (bytes + size > budget) break
    out.push(char)
    bytes += size
  }
  return out.join('')
}

/** 按 UTF-8 字节预算取后缀，不拆坏 Unicode 码点。 */
function tailWithin(text: string, budget: number): string {
  const chars = Array.from(text)
  const out: string[] = []
  let bytes = 0
  for (let index = chars.length - 1; index >= 0; index -= 1) {
    const char = chars[index]!
    const size = Buffer.byteLength(char, 'utf8')
    if (bytes + size > budget) break
    out.push(char)
    bytes += size
  }
  return out.reverse().join('')
}

/**
 * 04′：Coding MCP 文本结果的有界取回。
 *
 * 用 CommandOutputEntry 的兼容字段（command 记为 mcp:<tool>，stdout 存完整正文）复用
 * 同一个 store 与 read_output，因此**不改 CommandOutputEntry 结构、不动旧命令输出与读取行为**。
 * 只有保存成功才缩为预览；失败时保留完整内联结果并说明原因。
 * 续读指引用纯文本、不含尖括号，避免被 neutralizeReservedMarkers 转义或被包装层截断。
 */
export function boundMcpResult(store: CommandOutputStore | undefined, toolCallId: string,
  toolName: string, texts: readonly string[]): BoundedResult {
  const full = texts.join('\n')
  if (Buffer.byteLength(full, 'utf8') <= BOUNDED_RESULT_THRESHOLD) return { text: full, retained: false }
  if (store === undefined) {
    const error = 'Result retention unavailable; complete result is included inline.'
    return { text: `${retentionFailureText(error)}\n\n${full}`, retained: false, error }
  }
  try {
    store.put({ toolCallId, command: `mcp:${toolName}`, stdout: full, stderr: '', exitCode: null, truncated: false })
  } catch {
    const error = 'Result retention failed; complete result is included inline.'
    return { text: `${retentionFailureText(error)}\n\n${full}`, retained: false, error }
  }
  const head = headWithin(full, HEAD_BYTES)
  const tail = tailWithin(full, TAIL_BYTES)
  const omitted = Math.max(0, Array.from(full).length - Array.from(head).length - Array.from(tail).length)
  // 指引放在预览末尾；预览整体远小于 64 KiB，包装层不会把它截掉。
  const hint = `Result retained. Read it with read_output({"toolCallId":${JSON.stringify(toolCallId)},"offset":0,"limit":32768}); nextOffset is computed from the visible byte budget, so continue at that exact offset. ${omitted} characters omitted from this preview.`
  return {
    text: `${head}\n[... omitted ${omitted} characters ...]\n${tail}\n${hint}`,
    retained: true,
    omittedCharacters: omitted,
  }
}

export interface BoundedMcpContent {
  /** 小结果保持逐块返回；超阈值时合并为一个有界预览块。 */
  blocks: ReadonlyArray<{ type: 'text'; text: string }>
  retained: boolean
  omittedCharacters?: number
  error?: string
}

/** 04′ P2：小结果不改变 MCP 的块边界，只有超过阈值才合并为有界预览。 */
export function boundMcpContent(store: CommandOutputStore | undefined, toolCallId: string,
  toolName: string, texts: readonly string[]): BoundedMcpContent {
  if (Buffer.byteLength(texts.join('\n'), 'utf8') <= BOUNDED_RESULT_THRESHOLD) {
    return { blocks: texts.map(text => ({ type: 'text' as const, text })), retained: false }
  }
  const bounded = boundMcpResult(store, toolCallId, toolName, texts)
  return {
    blocks: [{ type: 'text', text: bounded.text }],
    retained: bounded.retained,
    ...(bounded.omittedCharacters === undefined ? {} : { omittedCharacters: bounded.omittedCharacters }),
    ...(bounded.error === undefined ? {} : { error: bounded.error }),
  }
}
