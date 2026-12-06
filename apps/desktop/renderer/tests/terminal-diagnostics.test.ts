import { expect, it } from 'vitest'
import { Terminal } from '@xterm/headless'
import { createTerminalLocationResolver, diagnosticColumnOffset, markDiagnosticColumn, parseTerminalDiagnostic, registerTerminalDiagnosticLinks,
  terminalDiagnosticLink } from '../src/adapters/desktop-client/terminal-diagnostics'

it.each([
  ['../Src/main.c:42:7: error: undeclared identifier', '../Src/main.c', 42, 7],
  ["C:\\work\\compile example.c:1:25: error: 'missing_name' undeclared", 'C:\\work\\compile example.c', 1, 25],
  ['"D:\\My workspace\\src\\main.c":42:7: warning: unused', 'D:\\My workspace\\src\\main.c', 42, 7],
  ['/project/C code/界.c:9: note: previous definition', '/project/C code/界.c', 9, undefined],
  ['CMake Error at D:/work/My project/CMakeLists.txt:18 (find_package):', 'D:/work/My project/CMakeLists.txt', 18, undefined],
])('locates the path in a compiler diagnostic %s', (text, path, line, column) => {
  const location = parseTerminalDiagnostic(text)
  expect(location).toMatchObject({ path, line })
  expect(location?.column).toBe(column)
  expect(text.slice(location?.start, location?.end)).toContain(path)
})

it.each([
  'warning: diagnostic without a location',
  'make: *** [target] Error 2',
  'https://example.com/main.c:8:4: error: not a file path',
  'file:///C:/main.c:8:4: error: exclude URL',
  '<command-line>:3:1: warning: unknown option',
  '/work/main.c:0:7: error: invalid line',
  '/work/main.c:3:0: error: invalid column',
  '/work/main.c:3:-1: error: invalid column',
  '/work/main.c:9007199254740992: error: too large',
  'note: see /work/main.c:8:4: error: only match the start of the diagnostic',
  '/work/main.c:8:4:\r\nerror: do not join hard line breaks',
])('leaves non-location and malformed lines untouched: %s', text => {
  expect(parseTerminalDiagnostic(text)).toBeUndefined()
})

function buffer(rows: readonly { text: string; isWrapped?: boolean }[]) {
  return {
    getLine(index: number) {
      const row = rows[index]
      if (row === undefined) return undefined
      const cells = Array.from(row.text).flatMap(char => char === '界' ? [{ char, width: 2 }, { char: '', width: 0 }] : [{ char, width: 1 }])
      return { isWrapped: row.isWrapped === true, length: cells.length, getCell(column: number) {
        const cell = cells[column]
        return cell && { getChars: () => cell.char, getWidth: () => cell.width }
      } }
    },
  }
}

it('maps a wrapped diagnostic to xterm cells without consuming wide glyphs or following lines', () => {
  const data = buffer([{ text: '/src/界.c:42:' }, { text: '7: error: typo', isWrapped: true }, { text: 'normal text' }])
  expect(terminalDiagnosticLink(data, 2, 14)).toEqual({
    path: '/src/界.c', line: 42, column: 7, text: '/src/界.c:42:7',
    range: { start: { x: 1, y: 1 }, end: { x: 1, y: 2 } },
  })
  expect(terminalDiagnosticLink(data, 3, 14)).toBeUndefined()
  expect(terminalDiagnosticLink(buffer([{ text: '../Src/main.c:42:7: error: ambiguous' }]), 1, 64)).toBeUndefined()
})

it('uses the actual xterm buffer after colored output wraps and CRLF terminates the diagnostic', async () => {
  const screen = new Terminal({ cols: 10, rows: 10, allowProposedApi: true })
  try {
    await new Promise<void>(done => screen.write('/project/\x1b[1m界.c:2:4:\x1b[0m error: typo\r\nordinary text\r\n', done))
    expect(terminalDiagnosticLink(screen.buffer.active, 2, 10)).toEqual({
      path: '/project/界.c', line: 2, column: 4, text: '/project/界.c:2:4',
      range: { start: { x: 1, y: 1 }, end: { x: 8, y: 2 } },
    })
    expect(terminalDiagnosticLink(screen.buffer.active, 4, 10)).toBeUndefined()
  } finally {
    screen.dispose()
  }
})

it('binds asynchronous clicks to the original active workspace and terminal', async () => {
  const resolve = createTerminalLocationResolver(async () => '/a/Src/main.c')
  const context = { hostInstanceId: 'host-a', workspaceId: 'a', sessionId: 'same' }
  resolve.setContext(context)
  expect(await resolve.run('b:same', 'terminal', '/a/Src/main.c')).toBeUndefined()
  expect(await resolve.run('a:same', 'terminal', '/a/Src/main.c')).toBe('/a/Src/main.c')

  const pending = resolve.run('a:same', 'terminal', '/a/Src/main.c')
  resolve.setContext({ ...context, workspaceId: 'b' })
  resolve.setContext(context)
  expect(await pending).toBeUndefined()
})

it('opens validated positions only while the same terminal is visible and permits mouse tracking', async () => {
  const data = buffer([{ text: '/project/main.c:13:4: error: typo' }])
  const modes = { mouseTrackingMode: 'none' }
  type Provider = Parameters<Parameters<typeof registerTerminalDiagnosticLinks>[0]['registerLinkProvider']>[0]
  let provider: Provider | undefined
  const terminal = {
    cols: 80, modes, buffer: { active: { ...data, type: 'normal' } },
    registerLinkProvider(value: Provider) {
      provider = value
      return { dispose() { provider = undefined } }
    },
  }
  let id: string | undefined = 'terminal-a'
  const paths: unknown[] = []
  const registration = registerTerminalDiagnosticLinks(terminal, () => id, async () => '/project/main.c',
    (path, position) => { paths.push({ path, ...position }) })
  const click = (overrides: Partial<MouseEvent> = {}) => provider?.provideLinks(1, links => links?.[0]?.activate({
    button: 0, ctrlKey: true, metaKey: false, shiftKey: false, altKey: false, ...overrides,
  }))
  click()
  await Promise.resolve()
  expect(paths).toEqual([{ path: '/project/main.c', line: 13, column: 4 }])
  click()
  id = undefined
  await Promise.resolve()
  id = 'terminal-a'
  modes.mouseTrackingMode = 'any'
  click()
  await Promise.resolve()
  registration.dispose()
  expect(paths).toHaveLength(1)
  expect(provider).toBeUndefined()
})

it('opens a link only on a primary Ctrl-click or Cmd-click', async () => {
  const data = buffer([{ text: '/project/main.c:13:4: error: typo' }])
  type Provider = Parameters<Parameters<typeof registerTerminalDiagnosticLinks>[0]['registerLinkProvider']>[0]
  let provider: Provider | undefined
  const actions: string[] = []
  registerTerminalDiagnosticLinks({
    cols: 80, modes: { mouseTrackingMode: 'none' }, buffer: { active: { ...data, type: 'normal' } },
    registerLinkProvider(value: Provider) {
      provider = value
      return { dispose() { provider = undefined } }
    },
  }, () => 'terminal', async () => '/project/main.c', path => { actions.push(path) })
  const click = (overrides: Partial<MouseEvent>) => provider?.provideLinks(1, links => links?.[0]?.activate({
    button: 0, ctrlKey: false, metaKey: false, shiftKey: false, altKey: false, ...overrides,
  }))
  click({})
  click({ button: 2, ctrlKey: true })
  click({ ctrlKey: true, metaKey: true })
  click({ ctrlKey: true, shiftKey: true })
  click({ metaKey: true, altKey: true })
  await Promise.resolve()
  expect(actions).toEqual([])
  click({ ctrlKey: true })
  click({ metaKey: true })
  await Promise.resolve()
  expect(actions).toEqual(['/project/main.c', '/project/main.c'])
})

it.each([
  ['int main(void)', 5, 4],
  ['\tint x;', 10, 2],
  ['\tint x;', 7, 0],
  ['int\n', 4, undefined],
  ['// 界', 4, undefined],
])('resolves a compiler display column only when its character is known: %s at %i', (line, column, offset) => {
  expect(diagnosticColumnOffset(line, column)).toBe(offset)
})

it('leaves the preview line mark in place when a Unicode column cannot be verified', () => {
  const mark = { style: { width: '400px', height: '16px' } }
  const body = { querySelector: () => mark } as unknown as HTMLElement
  const row = { textContent: '// 界 comment' } as HTMLElement
  markDiagnosticColumn(body, row, 6)
  expect(mark.style).toEqual({ width: '400px', height: '16px' })
})
