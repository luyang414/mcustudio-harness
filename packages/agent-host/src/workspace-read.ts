/**
 * Read continuation/EOF presentation adapted from DSH's read-render.ts.
 * sourceCommit: 39163dd30f703a79079e2d2446545cff3c453738
 * sourcePath: packages/fs/tool-fs/src/read-render.ts
 * Copyright (c) 2026 DeepSeek. MIT; see THIRD_PARTY_NOTICES.md.
 */
import { createReadStream } from 'node:fs'
import { stat } from 'node:fs/promises'
import { relative } from 'node:path'
import { createInterface } from 'node:readline'
import { MAX_UNTRUSTED_BYTES, neutralizeReservedMarkers } from '@agent-desktop/runtime-pi'
import { workspacePath } from '@agent-desktop/workspace-fs'

export const MAX_READ_LINES = 2000
const OUTPUT_BYTES = 48 * 1024
const MAX_LINE_BYTES = 4 * 1024

export interface WorkspaceReadResult {
  path: string
  text: string
  startLine: number
  endLine: number
  eof: boolean
  truncated: boolean
  nextOffset?: number
  totalLines?: number
  lineTruncated?: boolean
}

function positiveInteger(value: unknown, name: string, fallback: number): number {
  if (value === undefined) return fallback
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1) throw new Error(`${name} must be a positive integer`)
  return value
}

function displayPath(root: string, absolute: string): string {
  return relative(root, absolute).replaceAll('\\', '/') || '.'
}

function clipLine(line: string): { text: string; truncated: boolean } {
  if (Buffer.byteLength(line, 'utf8') <= MAX_LINE_BYTES) return { text: line, truncated: false }
  let text = ''
  let bytes = 0
  for (const char of line) {
    const size = Buffer.byteLength(char, 'utf8')
    if (bytes + size > MAX_LINE_BYTES) break
    text += char
    bytes += size
  }
  return { text: `${text}\n[... line truncated ...]`, truncated: true }
}

/**
 * 有界读取：只消费到所需窗口后即停止；总行数只在完整读到 EOF 时提供。
 * 行号从 1 开始，显示文本与 details 使用同一组 start/end/nextOffset。
 */
export async function readWorkspaceFile(
  root: string,
  inputPath: string,
  options: { offset?: number; limit?: number; signal?: AbortSignal } = {},
): Promise<WorkspaceReadResult> {
  const offset = positiveInteger(options.offset, 'offset', 1)
  const limit = positiveInteger(options.limit, 'limit', MAX_READ_LINES)
  if (limit > MAX_READ_LINES) throw new Error(`limit must be at most ${MAX_READ_LINES}`)
  const absolute = workspacePath(root, inputPath)
  const info = await stat(absolute)
  if (info.isDirectory()) throw new Error('path is a directory')
  if (info.size === 0) {
    if (offset > 1) throw new Error(`offset ${offset} is beyond end of file (0 lines total)`)
    const path = displayPath(root, absolute)
    return { path, text: `<file path="${path}" total="0">\n(End of file - total 0 lines)\n</file>`, startLine: offset, endLine: offset - 1, eof: true, truncated: false, totalLines: 0 }
  }
  if (options.signal?.aborted) throw new Error('read aborted')
  const stream = createReadStream(absolute, { encoding: 'utf8', signal: options.signal })
  const reader = createInterface({ input: stream, crlfDelay: Infinity })
  const collected: Array<{ number: number; text: string; clipped: boolean }> = []
  let lineNumber = 0
  let complete = true
  try {
    for await (const line of reader) {
      if (options.signal?.aborted) throw new Error('read aborted')
      if (line.includes('\0')) throw new Error('binary file')
      lineNumber += 1
      if (lineNumber < offset) continue
      if (collected.length >= limit) { complete = false; break }
      const clipped = clipLine(line)
      collected.push({ number: lineNumber, text: clipped.text, clipped: clipped.truncated })
    }
  } finally {
    reader.close()
    stream.destroy()
  }
  if (lineNumber < offset) throw new Error(`offset ${offset} is beyond end of file (${lineNumber} lines total)`)
  const path = displayPath(root, absolute)
  const header = (end: number) => `<file path="${path}" lines="${offset}-${end}"${complete ? ` total="${lineNumber}"` : ''}>`
  const footer = (end: number, more: boolean) => more
    ? `(Output capped. Showing lines ${offset}-${end}. Use offset=${end + 1} to continue.)`
    : `(End of file - total ${lineNumber} lines)`
  const output: string[] = []
  let used = 0
  let sanitizedUsed = 0
  let endLine = offset - 1
  let truncated = false
  let lineTruncated = false
  for (const line of collected) {
    const candidate = `${line.number}: ${line.text}`
    const candidateBytes = Buffer.byteLength(candidate, 'utf8') + 1
    // Budget the complete envelope using the candidate's actual final line.
    const more = line.number < collected.at(-1)!.number || !complete
    const envelope = `${header(line.number)}\n${footer(line.number, more)}\n</file>`
    const envelopeBytes = Buffer.byteLength(envelope, 'utf8')
    const sanitizedCandidateBytes = Buffer.byteLength(neutralizeReservedMarkers(candidate), 'utf8') + 1
    const sanitizedEnvelopeBytes = Buffer.byteLength(neutralizeReservedMarkers(envelope), 'utf8')
    // Reserved-marker escaping expands text. Preserve the range/footer through
    // the runtime's existing untrusted-data cap as well as our raw output cap.
    if (used + candidateBytes + envelopeBytes > OUTPUT_BYTES
      || sanitizedUsed + sanitizedCandidateBytes + sanitizedEnvelopeBytes > MAX_UNTRUSTED_BYTES) break
    output.push(candidate)
    used += candidateBytes
    sanitizedUsed += sanitizedCandidateBytes
    endLine = line.number
    if (line.clipped) { lineTruncated = true; truncated = true }
  }
  const more = endLine < collected.at(-1)!.number || !complete
  const nextOffset = more ? endLine + 1 : undefined
  truncated ||= more
  return {
    path,
    text: [header(endLine), ...output, footer(endLine, more), '</file>'].join('\n'),
    startLine: offset,
    endLine: endLine < offset ? offset - 1 : endLine,
    eof: !more,
    truncated,
    ...(nextOffset === undefined ? {} : { nextOffset }),
    ...(complete ? { totalLines: lineNumber } : {}),
    ...(lineTruncated ? { lineTruncated: true } : {}),
  }
}
