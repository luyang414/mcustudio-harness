import { MAX_PATH_CHARS, type CodingActionContext } from '@mcustudio/desktop-protocol'
import { dshSessionId } from './session-id'

const MAX_DIAGNOSTIC_LENGTH = MAX_PATH_CHARS * 2
const gccLocation = /^(?<path>[^\r\n]+?):(?<line>\d{1,16})(?::(?<column>\d{1,16}))?:[ \t]+(?:fatal error|error|warning|note):/u
const cmakePrefix = /^CMake (?:Error|(?:Deprecation )?Warning(?: \(dev\))?) at /u
const cmakeLocation = /^(?<path>[^\r\n]+?):(?<line>\d{1,16}) \([^\r\n():]+\):/u
const absolutePath = /^(?:\/|[A-Za-z]:[/\\]|\\\\)/u

/** Parse the location at the start of a GCC or CMake diagnostic, leaving the displayed text intact. */
export function parseTerminalDiagnostic(text: string) {
  if (text.length > MAX_DIAGNOSTIC_LENGTH || /[\r\n]/u.test(text)) return undefined
  const start = text.match(cmakePrefix)?.[0].length ?? 0
  const match = (start === 0 ? gccLocation : cmakeLocation).exec(text.slice(start))
  if (match?.groups === undefined) return undefined
  const { path: printedPath = '', line: lineNumber, column: columnNumber } = match.groups
  const first = printedPath[0]
  const quoted = first === '"' || first === "'"
  if (quoted && !printedPath.endsWith(first)) return undefined
  const path = quoted ? printedPath.slice(1, -1) : printedPath
  // A drive letter is the only colon that can belong to a browser-side candidate.
  if (path === '' || path.length > MAX_PATH_CHARS || path !== path.trim()
    || /[:<>"|\p{Cc}]/u.test(path.replace(/^[A-Za-z]:(?=[/\\])/u, ''))) return undefined
  const line = Number(lineNumber)
  const column = columnNumber === undefined ? undefined : Number(columnNumber)
  if (!Number.isSafeInteger(line) || line < 1 || (column !== undefined && (!Number.isSafeInteger(column) || column < 1))) {
    return undefined
  }
  const end = start + printedPath.length + 1 + (lineNumber?.length ?? 0) + (columnNumber === undefined ? 0 : 1 + columnNumber.length)
  return { path, line, column, start, end }
}

interface BufferCell {
  getChars(): string
  getWidth(): number
}

interface BufferLine {
  readonly isWrapped: boolean
  readonly length: number
  getCell(column: number): BufferCell | undefined
}

interface TerminalBuffer {
  getLine(index: number): BufferLine | undefined
}

/** Translate a logical xterm line into an inclusive range of screen cells across soft wraps. */
export function terminalDiagnosticLink(buffer: TerminalBuffer, requestedY: number, cols: number) {
  let firstRow = requestedY - 1
  while (buffer.getLine(firstRow)?.isWrapped) {
    firstRow--
    if (firstRow < 0 || requestedY - firstRow > Math.ceil(MAX_DIAGNOSTIC_LENGTH / cols)) return undefined
  }
  let text = ''
  const positions: { x: number; y: number; lastX: number }[] = []
  for (let row = firstRow; text.length < MAX_DIAGNOSTIC_LENGTH; row++) {
    const line = buffer.getLine(row)
    if (line === undefined) break
    const next = buffer.getLine(row + 1)
    const wraps = next?.isWrapped === true
    const width = Math.min(cols, line.length)
    for (let col = 0; col < width; col++) {
      const cell = line.getCell(col)
      if (cell === undefined || cell.getWidth() === 0) continue
      const chars = cell.getChars()
      // xterm can leave one empty cell before moving a wide glyph to the next row.
      if (chars === '' && col === cols - 1 && wraps && next.getCell(0)?.getWidth() === 2) continue
      const rendered = chars || ' '
      const position = { x: col + 1, y: row + 1, lastX: col + cell.getWidth() }
      text += rendered
      for (let i = 0; i < rendered.length; i++) positions.push(position)
    }
    if (!wraps) break
  }
  const diagnostic = parseTerminalDiagnostic(text.slice(0, MAX_DIAGNOSTIC_LENGTH))
  // The startup directory says nothing about where an interactive command ran.
  if (diagnostic === undefined || !absolutePath.test(diagnostic.path)) return undefined
  const { path, line, column, start, end } = diagnostic
  const from = positions[start]
  const through = positions[end - 1]
  if (from === undefined || through === undefined || requestedY < from.y || requestedY > through.y) return undefined
  return { path, line, column, text: text.slice(start, end),
    range: { start: { x: from.x, y: from.y }, end: { x: through.lastX, y: through.y } } }
}

type Location = NonNullable<ReturnType<typeof terminalDiagnosticLink>>
type PreviewPosition = Pick<Location, 'line' | 'column'>
type LinkClick = Pick<MouseEvent, 'button' | 'ctrlKey' | 'metaKey' | 'shiftKey' | 'altKey'>
type DiagnosticLink = Pick<Location, 'text' | 'range'> & { activate(event: LinkClick): void }

interface DiagnosticTerminal {
  readonly cols: number
  readonly buffer: { readonly active: TerminalBuffer & { readonly type: string } }
  readonly modes: { readonly mouseTrackingMode: string }
  registerLinkProvider(provider: {
    provideLinks(y: number, callback: (links: DiagnosticLink[] | undefined) => void): void
  }): { dispose(): void }
}

export function registerTerminalDiagnosticLinks(terminal: DiagnosticTerminal,
  terminalId: () => string | undefined,
  resolve: (id: string, path: string) => Promise<string | undefined>,
  open: (path: string, position: PreviewPosition) => void) {
  let disposed = false
  const available = () => !disposed && terminal.buffer.active.type === 'normal' && terminal.modes.mouseTrackingMode === 'none'
  const registration = terminal.registerLinkProvider({
    provideLinks(y, callback) {
      const id = available() ? terminalId() : undefined
      const location = id === undefined ? undefined : terminalDiagnosticLink(terminal.buffer.active, y, terminal.cols)
      if (id === undefined || location === undefined) { callback(undefined); return }
      const { line, column, text, range, path } = location
      callback([{ text, range, activate(event) {
        if (event.button !== 0 || event.ctrlKey === event.metaKey || event.shiftKey || event.altKey) return
        if (!available() || terminalId() !== id) return
        void resolve(id, path).then(validated => {
          if (validated !== undefined && available() && terminalId() === id) open(validated, { line, column })
        })
      } }])
    },
  })
  return { dispose() { disposed = true; registration.dispose() } }
}

/** Interpret GCC's default display columns, including eight-column tab stops. */
export function diagnosticColumnOffset(text: string, column: number): number | undefined {
  if (!Number.isSafeInteger(column) || column < 1) return undefined
  let cursor = 1
  for (let offset = 0; offset < text.length; offset++) {
    const code = text.charCodeAt(offset)
    // The terminal does not report its compiler's column unit. Keep the line
    // highlight when byte offsets and display widths can differ.
    if (code !== 9 && (code < 32 || code > 126)) return undefined
    cursor += code === 9 ? 8 - (cursor - 1) % 8 : 1
    if (column < cursor) return offset
  }
  return undefined
}

/** Narrow the document preview's existing fading band to the resolved character. */
export function markDiagnosticColumn(body: HTMLElement, row: HTMLElement, column: unknown): void {
  if (typeof column !== 'number') return
  const offset = diagnosticColumnOffset(row.textContent ?? '', column)
  const mark = body.querySelector<HTMLElement>(':scope > [data-textpreview-mark]')
  if (offset === undefined || mark === null) return
  let remaining = offset
  const walker = row.ownerDocument.createTreeWalker(row, NodeFilter.SHOW_TEXT)
  for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
    const length = node.textContent?.length ?? 0
    if (remaining >= length) { remaining -= length; continue }
    const range = row.ownerDocument.createRange()
    range.setStart(node, remaining)
    range.setEnd(node, remaining + 1)
    const bounds = range.getBoundingClientRect()
    if (bounds.width <= 0 || bounds.height <= 0) return
    const viewport = body.getBoundingClientRect()
    const left = bounds.left - viewport.left + body.scrollLeft
    mark.style.top = row.offsetTop + bounds.top - row.getBoundingClientRect().top + 'px'
    mark.style.left = left + 'px'
    mark.style.width = bounds.width + 'px'
    mark.style.height = bounds.height + 'px'
    if (bounds.left < viewport.left || bounds.right > viewport.right) body.scrollLeft = Math.max(0, left - 12)
    return
  }
}

type ResolveLocation = (request: CodingActionContext & {
  kind: 'resolveLocation'; id: string; path: string
}) => Promise<unknown>

/** Pins a click to the original renderer scope while Main validates the terminal and file. */
export function createTerminalLocationResolver(invoke: ResolveLocation | undefined) {
  let context: CodingActionContext | undefined
  let generation = 0
  return {
    setContext(next: CodingActionContext | undefined) {
      if (context?.workspaceId !== next?.workspaceId || context?.sessionId !== next?.sessionId
        || context?.hostInstanceId !== next?.hostInstanceId) generation++
      context = next
    },
    async run(sessionId: string, id: string, path: string): Promise<string | undefined> {
      if (context === undefined || sessionId !== dshSessionId(context.workspaceId, context.sessionId)) return undefined
      const start = generation
      try {
        const validated = await invoke?.({ ...context, kind: 'resolveLocation', id, path })
        return generation === start && typeof validated === 'string' ? validated : undefined
      } catch {
        return undefined
      }
    },
  }
}
