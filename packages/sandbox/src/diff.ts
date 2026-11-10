export class DiffError extends Error {
  constructor(
    readonly code: 'malformed' | 'no-match' | 'unsafe-path',
    message: string,
  ) {
    super(message)
    this.name = 'DiffError'
  }
}

const HUNK = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/

/** 从 `+++ b/<path>` 提取目标路径；拒绝绝对路径与 `..`。 */
export function diffTargetPath(diff: string): string {
  const lines = diff.split('\n')
  const plus = lines.find((line) => line.startsWith('+++ '))
  if (!plus) throw new DiffError('malformed', 'missing +++ header')
  const raw = plus.slice(4).trim().split('\t')[0] ?? ''
  const path = raw.replace(/^[ab]\//, '')
  if (!path || path.startsWith('/') || path.includes('..')) {
    throw new DiffError('unsafe-path', `unsafe diff target: ${raw}`)
  }
  return path
}

/**
 * 最小 unified diff 应用器：只支持单文件、LF 换行、context/add/remove 三类行。
 * 不匹配即抛错（fail-closed），不做模糊匹配或三路合并。
 */
export function applyUnifiedDiff(base: string, diff: string): string {
  const crlf = base.includes('\r\n')
  const normalizedBase = crlf ? base.replaceAll('\r\n', '\n') : base
  const lines = diff.split(/\r?\n/)
  if (!lines[0]?.startsWith('--- ')) throw new DiffError('malformed', 'missing --- header')
  if (!lines[1]?.startsWith('+++ ')) throw new DiffError('malformed', 'missing +++ header')
  diffTargetPath(diff)

  const baseLines = normalizedBase.split('\n')
  const output: string[] = []
  let cursor = 0
  let index = 2
  let hunks = 0

  while (index < lines.length) {
    const header = lines[index]
    if (header === undefined) break
    if (header === '' || header.startsWith('\\')) {
      index += 1
      continue
    }
    const match = HUNK.exec(header)
    if (!match) throw new DiffError('malformed', `unexpected line: ${header}`)
    hunks += 1
    const oldStart = Number(match[1])
    const oldCount = match[2] === undefined ? 1 : Number(match[2])
    const newStart = Number(match[3])
    const newCount = match[4] === undefined ? 1 : Number(match[4])
    if (oldStart < 1) throw new DiffError('malformed', `invalid hunk start: ${oldStart}`)
    if (newStart < 1) throw new DiffError('malformed', `invalid hunk target start: ${newStart}`)
    index += 1

    const body: string[] = []
    while (index < lines.length) {
      const line = lines[index]
      if (line === undefined) break
      if (line.startsWith('@@') || line.startsWith('--- ')) break
      body.push(line)
      index += 1
    }

    const copyUntil = oldStart - 1
    if (copyUntil < cursor) throw new DiffError('malformed', 'overlapping hunks')
    if (copyUntil > baseLines.length) throw new DiffError('no-match', `hunk starts beyond EOF: ${oldStart}`)
    output.push(...baseLines.slice(cursor, copyUntil))
    cursor = copyUntil

    let consumed = 0
    let produced = 0
    for (const line of body) {
      if (line === '' || line.startsWith('\\')) continue
      const marker = line[0]
      const text = line.slice(1)
      if (marker === ' ') {
        if (baseLines[cursor] !== text) throw new DiffError('no-match', `context mismatch at line ${cursor + 1}`)
        output.push(text)
        cursor += 1
        consumed += 1
        produced += 1
      } else if (marker === '-') {
        if (baseLines[cursor] !== text) throw new DiffError('no-match', `removed line mismatch at ${cursor + 1}`)
        cursor += 1
        consumed += 1
      } else if (marker === '+') {
        output.push(text)
        produced += 1
      } else {
        throw new DiffError('malformed', `unsupported diff line: ${line}`)
      }
    }
    if (consumed !== oldCount) {
      throw new DiffError('malformed', `hunk expects ${oldCount} old lines, consumed ${consumed}`)
    }
    if (produced !== newCount) {
      throw new DiffError('malformed', `hunk expects ${newCount} new lines, produced ${produced}`)
    }
  }

  if (hunks === 0) throw new DiffError('malformed', 'no hunks found')
  output.push(...baseLines.slice(cursor))
  const result = output.join('\n')
  return crlf ? result.replaceAll('\n', '\r\n') : result
}
