import { existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs'
import fs from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import * as host from '../src/index.js'

// Inject errors at the filesystem boundary while running real operations on disk.
vi.mock(import('node:fs'), async importOriginal => {
  const actual = await importOriginal()
  return {
    ...actual,
    linkSync: vi.fn(actual.linkSync),
    renameSync: vi.fn(actual.renameSync),
    unlinkSync: vi.fn(actual.unlinkSync),
    writeFileSync: vi.fn(actual.writeFileSync),
  }
})

const roots: string[] = []
afterEach(() => {
  vi.resetAllMocks()
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

function workspace() {
  const root = mkdtempSync(join(tmpdir(), 'peripheral-edits-'))
  roots.push(root)
  return root
}

function change(path: string, oldText = 'old', newText = 'new') {
  return { path, edits: [{ oldText, newText }] }
}

it('exports the grouped peripheral edit helper from the package', () => {
  expect(host).toHaveProperty('preparePeripheralEdits', expect.any(Function))
})

it('previews and applies exact replacements and a new file, then returns complete Diff snapshots', () => {
  const root = workspace()
  mkdirSync(join(root, 'Src'))
  const before = '\ufeff/* 时钟 */\r\nbaud = 9600;\r\nmode = TX;\n'
  const after = '\ufeff/* 时钟 */\r\nbaud = 115200;\r\nmode = TX_RX;\n'
  writeFileSync(join(root, 'Src', 'usart.c'), before)
  const input = [change('Src/usart.c', 'baud = 9600;\r\n', 'baud = 115200;\r\n'), change('Src/pins.h', '', '#define TX_PIN 2\n')]
  input[0]!.edits.push({ oldText: 'mode = TX;', newText: 'mode = TX_RX;' })

  const edit = host.preparePeripheralEdits(root, input)
  expect(edit.preview).toContain('Src/usart.c')
  expect(edit.preview).toContain('"baud = 9600;\\r\\n"')
  expect(edit.preview).toContain('"mode = TX_RX;"')
  expect(edit.preview).toContain('Src/pins.h')
  expect(edit.preview).toContain('"#define TX_PIN 2\\n"')
  expect(edit.preview.length).toBeLessThanOrEqual(8192)
  expect(readdirSync(join(root, 'Src'))).toEqual(['usart.c'])
  expect(readFileSync(join(root, 'Src', 'usart.c'), 'utf8')).toBe(before)
  input[0]!.edits[0]!.newText = 'unapproved'

  expect(edit.apply()).toEqual({ fileDiffs: [
    { path: 'Src/usart.c', oldText: before, newText: after },
    { path: 'Src/pins.h', oldText: null, newText: '#define TX_PIN 2\n' },
  ] })
  expect(readFileSync(join(root, 'Src', 'usart.c'))).toEqual(Buffer.from(after))
  expect(readFileSync(join(root, 'Src', 'pins.h'), 'utf8')).toBe('#define TX_PIN 2\n')
  expect(readdirSync(join(root, 'Src')).sort()).toEqual(['pins.h', 'usart.c'])
  expect(() => edit.apply()).toThrow()
})

it.each([
  [[], /1.*6/],
  [Array.from({ length: 7 }, (_, index) => change(`file${index}.h`, '')), /1.*6/],
  [[{ path: 'uart.c', edits: [{ oldText: 1, newText: 'new' }] }], /text/i],
  [[{ path: 'uart.c', edits: [] }], /edit/i],
  [[change('uart.c'), change('uart.c')], /duplicate/i],
  [[change('uart.c', 'old', 'old')], /no change/i],
  [[change('uart.c', 'OLD', 'new')], /not found/i],
  [[change('uart.c', 'a\nb', 'new')], /not found/i],
  [[change('uart.c', 'aa', 'new')], /not unique/i],
  [[change('uart.c', '', 'new')], /empty/i],
  [[change('uart.c', 'old', 'x'.repeat(8192))], /preview.*8192/i],
  [[change('uart.c', 'old', '\ud800')], /text/i],
])('rejects invalid, ambiguous, unchanged, or oversized edit input %#', (changes, error) => {
  const root = workspace()
  const before = 'old aaa a\r\nb\r\n'
  writeFileSync(join(root, 'uart.c'), before)
  expect(() => host.preparePeripheralEdits(root, changes)).toThrow(error)
  expect(readFileSync(join(root, 'uart.c'), 'utf8')).toBe(before)
  expect(readdirSync(root)).toEqual(['uart.c'])
})

it.each(['../uart.c', './uart.c', 'Src//uart.c', 'Src\\uart.c', '.git/uart.c', '.mcu-desktop/uart.c', '.env.local', 'uart.c:stream'])('rejects noncanonical or protected path %s', path => {
  const root = workspace()
  expect(() => host.preparePeripheralEdits(root, [change(path, '')])).toThrow()
  expect(readdirSync(root)).toEqual([])
})

it('rejects directories, binary files, junctions and hard-linked inputs', () => {
  const root = workspace()
  const other = workspace()
  writeFileSync(join(other, 'uart.c'), 'old')
  symlinkSync(other, join(root, 'alias'), 'junction')
  linkSync(join(other, 'uart.c'), join(root, 'hard.c'))
  writeFileSync(join(root, 'bin.c'), Buffer.from([0xff, 0xfe]))
  mkdirSync(join(root, 'folder.c'))
  for (const path of ['alias/uart.c', 'hard.c', 'bin.c', 'folder.c']) {
    expect(() => host.preparePeripheralEdits(root, [change(path)])).toThrow()
  }
  expect(readFileSync(join(other, 'uart.c'), 'utf8')).toBe('old')
})

it.each(['edit', 'replace with identical bytes', 'create'])('aborts the whole group after an external %s', kind => {
  const root = workspace()
  writeFileSync(join(root, 'first.c'), 'old')
  const second = join(root, 'second.c')
  if (kind !== 'create') writeFileSync(second, 'old')
  const plan = host.preparePeripheralEdits(root, [change('first.c'), change('second.c', kind === 'create' ? '' : 'old')])

  const actual = kind === 'replace with identical bytes' ? 'old' : 'user saved'
  if (kind === 'replace with identical bytes') renameSync(second, join(root, 'original.c'))
  writeFileSync(second, actual)

  expect(() => plan.apply()).toThrow(/stale/i)
  expect(readFileSync(join(root, 'first.c'), 'utf8')).toBe('old')
  expect(readFileSync(second, 'utf8')).toBe(actual)
  const expectedPaths = kind === 'replace with identical bytes' ? ['first.c', 'original.c', 'second.c'] : ['first.c', 'second.c']
  expect(readdirSync(root).sort()).toEqual(expectedPaths)
})

it.each(['workspace', 'parent'])('binds the preview to the identity of the %s directory', kind => {
  const base = workspace()
  const root = join(base, 'root')
  const parent = join(root, 'Src')
  mkdirSync(parent, { recursive: true })
  writeFileSync(join(parent, 'uart.c'), 'old')
  const plan = host.preparePeripheralEdits(root, [change('Src/uart.c')])
  renameSync(kind === 'workspace' ? root : parent, join(base, 'displaced'))
  mkdirSync(parent, { recursive: true })
  writeFileSync(join(parent, 'uart.c'), 'old')
  expect(() => plan.apply()).toThrow(/stale/i)
  expect(readFileSync(join(parent, 'uart.c'), 'utf8')).toBe('old')
})

it('stages the full group before publishing and rechecks after staging', () => {
  const root = workspace()
  const first = join(root, 'first.c')
  const second = join(root, 'second.c')
  writeFileSync(first, 'old')
  writeFileSync(second, 'old')
  const plan = host.preparePeripheralEdits(root, [change('first.c'), change('second.c')])
  vi.mocked(writeFileSync).mockImplementationOnce(fs.writeFileSync).mockImplementationOnce((...args) => {
    fs.writeFileSync(second, 'saved during staging')
    expect(readFileSync(first, 'utf8')).toBe('old')
    fs.writeFileSync(...args)
  })
  expect(() => plan.apply()).toThrow(/stale/i)
  expect(readFileSync(first, 'utf8')).toBe('old')
  expect(readFileSync(second, 'utf8')).toBe('saved during staging')
  expect(readdirSync(root).sort()).toEqual(['first.c', 'second.c'])
})

it('restores earlier publications if a later publication fails', () => {
  const root = workspace()
  writeFileSync(join(root, 'first.c'), 'old')
  writeFileSync(join(root, 'third.c'), 'old')
  const plan = host.preparePeripheralEdits(root, [change('first.c'), change('second.c', ''), change('third.c')])
  vi.mocked(linkSync).mockImplementation((source, destination) => {
    if (basename(source.toString()) === 'after' && destination === join(root, 'third.c')) throw new Error('injected publication failure')
    fs.linkSync(source, destination)
  })
  expect(() => plan.apply()).toThrow(/publication failure/i)
  expect(readFileSync(join(root, 'first.c'), 'utf8')).toBe('old')
  expect(existsSync(join(root, 'second.c'))).toBe(false)
  expect(readFileSync(join(root, 'third.c'), 'utf8')).toBe('old')
  expect(readdirSync(root).sort()).toEqual(['first.c', 'third.c'])
})

it('restores user bytes captured between revalidation and publication', () => {
  const root = workspace()
  const file = join(root, 'uart.c')
  writeFileSync(file, 'old')
  const plan = host.preparePeripheralEdits(root, [change('uart.c')])
  vi.mocked(renameSync).mockImplementationOnce((source, target) => {
    fs.writeFileSync(file, 'saved during capture')
    fs.renameSync(source, target)
  })
  expect(() => plan.apply()).toThrow(/stale/i)
  expect(readFileSync(file, 'utf8')).toBe('saved during capture')
  expect(readdirSync(root)).toEqual(['uart.c'])
})

it('preserves external bytes and reports the retained original if rollback cannot restore it', () => {
  const root = workspace()
  const first = join(root, 'first.c')
  const second = join(root, 'second.c')
  writeFileSync(first, 'old')
  writeFileSync(second, 'old')
  const plan = host.preparePeripheralEdits(root, [change('first.c'), change('second.c')])
  vi.mocked(linkSync).mockImplementation((source, destination) => {
    if (basename(source.toString()) === 'after' && destination === second) {
      fs.unlinkSync(first)
      fs.writeFileSync(first, 'user saved during commit')
      throw new Error('injected publication failure')
    }
    fs.linkSync(source, destination)
  })
  expect(() => plan.apply()).toThrow(/rollback incomplete.*first\.c/i)
  expect(readFileSync(first, 'utf8')).toBe('user saved during commit')
  expect(readFileSync(second, 'utf8')).toBe('old')
  const recovery = readdirSync(root).filter(entry => entry !== basename(first) && entry !== basename(second))
  expect(recovery).toHaveLength(1)
  expect(readFileSync(join(root, recovery[0]!, 'before'), 'utf8')).toBe('old')
})

it('fails during staging if the filesystem cannot publish a hard link', () => {
  const root = workspace()
  const file = join(root, 'uart.c')
  writeFileSync(file, 'old')
  const plan = host.preparePeripheralEdits(root, [change('uart.c')])
  vi.mocked(linkSync).mockImplementation(() => { throw new Error('hard links unsupported') })
  expect(() => plan.apply()).toThrow('hard links unsupported')
  expect(readFileSync(file, 'utf8')).toBe('old')
  expect(readdirSync(root)).toEqual(['uart.c'])
})

it('keeps a file created externally even if it appears inside publication', () => {
  const root = workspace()
  const first = join(root, 'first.c')
  const second = join(root, 'second.c')
  writeFileSync(first, 'old')
  const plan = host.preparePeripheralEdits(root, [change('first.c'), change('second.c', '')])
  vi.mocked(linkSync).mockImplementation((source, destination) => {
    if (destination === second) fs.writeFileSync(second, 'user created this')
    fs.linkSync(source, destination)
  })
  expect(() => plan.apply()).toThrow(/EEXIST/i)
  expect(readFileSync(first, 'utf8')).toBe('old')
  expect(readFileSync(second, 'utf8')).toBe('user created this')
  expect(readdirSync(root).sort()).toEqual(['first.c', 'second.c'])
})

it('reports exact applied diffs if cleanup fails after publication', () => {
  const root = workspace()
  const file = join(root, 'uart.c')
  writeFileSync(file, 'old')
  const plan = host.preparePeripheralEdits(root, [change('uart.c')])
  vi.mocked(unlinkSync).mockImplementation(path => {
    if (basename(path.toString()) === 'before') throw new Error('injected cleanup failure')
    fs.unlinkSync(path)
  })
  expect(() => plan.apply()).toThrow(expect.objectContaining({
    status: 'applied-cleanup-incomplete', fileDiffs: [{ path: 'uart.c', oldText: 'old', newText: 'new' }],
  }))
  expect(readFileSync(file, 'utf8')).toBe('new')
})
