import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { TurnChangesRecorder, type TurnChangesSnapshot } from '../src/turn-changes.js'
import { TurnChangesStore, turnChangesOwner, type TurnChangesRecord } from '../src/turn-changes-store.js'

const { failRemoval, exitedPid } = vi.hoisted(() => ({ failRemoval: vi.fn<(path: string) => void>(), exitedPid: 1_234_567 }))
vi.mock('@mcustudio/workspace-fs', async importOriginal => {
  const lock = await importOriginal<typeof import('@mcustudio/workspace-fs')>()
  return { ...lock, processAlive: (pid: number) => pid !== exitedPid }
})
vi.mock('node:fs', async importOriginal => {
  const fs = await importOriginal<typeof import('node:fs')>()
  return { ...fs, rmSync: ((path, options) => {
    failRemoval(String(path))
    fs.rmSync(path, options)
  }) satisfies typeof fs.rmSync }
})

const roots: string[] = []
function workspace(): string {
  const root = mkdtempSync(join(tmpdir(), 'mcu-turn-changes-test-'))
  roots.push(root)
  return root
}
afterEach(() => {
  failRemoval.mockReset()
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

function snapshot(entries: Record<string, string>, head = 'head-1', names?: Record<string, string>): TurnChangesSnapshot {
  return { state: 'available', entries: new Map(Object.entries(entries)), truncated: false,
    indexTruncated: false, head, ...(names === undefined ? {} : { names: new Map(Object.entries(names)) }) }
}

describe('per-turn changed files', () => {
  it('covers pre-existing edits, additions and deletions with counts and hunks', async () => {
    const cwd = workspace()
    writeFileSync(join(cwd, 'a.txt'), 'old\n')
    const baseline = snapshot({ 'a.txt': ' M' })
    const blobs = new Map([['b.txt', Buffer.from('bye\n')]])
    const recorder = new TurnChangesRecorder({
      readBlob: async (_rev, path) => blobs.get(path),
      warn: () => undefined,
    })
    try {
      await recorder.start('turn-1', 0, cwd, baseline)
      writeFileSync(join(cwd, 'a.txt'), 'new\n')
      writeFileSync(join(cwd, 'c.txt'), 'hello\n')
      const end = snapshot({ 'a.txt': ' M', 'c.txt': '??', 'b.txt': ' D' })
      await recorder.finish('turn-1', end)
      recorder.noteSequences([{ type: 'event', event: { seq: 9, type: 'workspace/changes', time: 1,
        data: { turn: 1, localTurnId: 'turn-1' } } }])
      const summary = await recorder.summary(9)
      expect(summary).toMatchObject({ turn: 1, cwd, total: 3 })
      if (summary === undefined || 'kind' in summary) throw new Error('summary was unavailable')
      expect(summary.files.map(file => [file.path, file.added, file.deleted])).toEqual([
        ['a.txt', 1, 1],
        ['b.txt', 0, 1],
        ['c.txt', 1, 0],
      ])
      expect(recorder.changedTurns.has('turn-1')).toBe(true)
      const a = summary.files.findIndex(file => file.path === 'a.txt')
      expect(await recorder.diff(9, a)).toMatchObject({ kind: 'text', before: true, after: true,
        hunks: [{ lines: ['-old', '+new'] }] })
    } finally {
      await recorder.dispose()
    }
  })

  it('does not claim a complete summary after a commit or incomplete snapshots', async () => {
    const cwd = workspace()
    writeFileSync(join(cwd, 'a.txt'), 'old\n')
    const recorder = new TurnChangesRecorder({ readBlob: async () => undefined, warn: () => undefined })
    try {
      await recorder.start('turn-2', 2, cwd, snapshot({ 'a.txt': ' M' }, 'head-1'))
      writeFileSync(join(cwd, 'a.txt'), 'new\n')
      await recorder.finish('turn-2', snapshot({ 'a.txt': ' M' }, 'head-2'))
      expect(recorder.changedTurns.size).toBe(0)
      expect(await recorder.summary(1)).toBeUndefined()
    } finally {
      await recorder.dispose()
    }
  })

  it('preserves original path spelling from the snapshot names map', async () => {
    const cwd = workspace()
    const name = 'MixedCase.txt'
    writeFileSync(join(cwd, name), 'before\n')
    const recorder = new TurnChangesRecorder({ readBlob: async () => undefined, warn: () => undefined })
    try {
      await recorder.start('turn-3', 3, cwd, snapshot({ [name.toLowerCase()]: ' M' }, 'head', { [name.toLowerCase()]: name }))
      writeFileSync(join(cwd, name), 'after\n')
      await recorder.finish('turn-3', snapshot({ [name.toLowerCase()]: ' M' }, 'head', { [name.toLowerCase()]: name }))
      recorder.noteSequences([{ type: 'event', event: { seq: 2, type: 'workspace/changes', time: 1,
        data: { turn: 3, localTurnId: 'turn-3' } } }])
      expect(await recorder.summary(2)).toMatchObject({ files: [{ path: name }] })
      expect(readFileSync(join(cwd, name), 'utf8')).toBe('after\n')
    } finally {
      await recorder.dispose()
    }
  })

  it('preserves counts while marking a comparison omitted by the record byte budget', async () => {
    const cwd = workspace()
    const store = new TurnChangesStore(join(cwd, '.mcu-desktop'), turnChangesOwner('test-workspace', cwd))
    const recorder = new TurnChangesRecorder({ readBlob: async () => undefined, warn: () => undefined }, { store, sessionId: 'session' })
    const before = `${'a'.repeat(2_000_000)}\n`
    const after = `${'b'.repeat(2_000_000)}\n`
    const entries = { 'a.txt': ' M', 'b.txt': ' M', '.env.local': ' M', '.env.example': ' M' }
    for (const path of Object.keys(entries)) writeFileSync(join(cwd, path), before)
    try {
      await recorder.start('turn-limit', 0, cwd, snapshot(entries))
      for (const path of Object.keys(entries)) writeFileSync(join(cwd, path), after)
      await recorder.finish('turn-limit', snapshot(entries))
      recorder.noteSequences([{ type: 'event', event: { seq: 2, type: 'workspace/changes', time: 1,
        data: { turn: 1, localTurnId: 'turn-limit' } } }])
      expect(await recorder.summary(2)).toMatchObject({ total: 2, added: 2, deleted: 2,
        files: [{ path: 'a.txt', added: 1, deleted: 1 }, { path: 'b.txt', added: 1, deleted: 1 }] })
      expect(await recorder.diff(2, 0)).toMatchObject({ kind: 'text', before: true, after: true })
      expect(await recorder.diff(2, 1)).toEqual({ kind: 'unavailable', reason: 'storage-limit' })
    } finally { await recorder.dispose() }
  })

  it('excludes protected directories reached through a workspace alias', async () => {
    const cwd = workspace()
    const protectedDir = join(cwd, '.env.backup')
    mkdirSync(protectedDir)
    writeFileSync(join(protectedDir, 'example.txt'), 'protected fixture\n')
    symlinkSync(protectedDir, join(cwd, 'alias'), process.platform === 'win32' ? 'junction' : 'dir')
    const recorder = new TurnChangesRecorder({ readBlob: async () => undefined, warn: () => undefined })
    try {
      await recorder.start('turn-alias', 0, cwd, snapshot({}))
      await recorder.finish('turn-alias', snapshot({ 'alias/example.txt': '??' }))
      expect(recorder.changedTurns.size).toBe(0)
    } finally { await recorder.dispose() }
  })

  it('indexes one oversized side and omits changes when neither oversized side can be compared', async () => {
    const cwd = workspace()
    const recorder = new TurnChangesRecorder({ readBlob: async () => undefined, warn: () => undefined })
    const oversized = Buffer.alloc(2 * 1024 * 1024 + 1, 'x')
    writeFileSync(join(cwd, 'both.txt'), oversized)
    try {
      await recorder.start('turn-large', 0, cwd, snapshot({ 'both.txt': ' M' }))
      writeFileSync(join(cwd, 'both.txt'), Buffer.concat([oversized, Buffer.from('x')]))
      writeFileSync(join(cwd, 'new.txt'), oversized)
      await recorder.finish('turn-large', snapshot({ 'both.txt': ' M', 'new.txt': '??' }))
      recorder.noteSequences([{ type: 'event', event: { seq: 2, type: 'workspace/changes', time: 1,
        data: { turn: 1, localTurnId: 'turn-large' } } }])
      expect(await recorder.summary(2)).toMatchObject({ total: 1, files: [{ path: 'new.txt', oversized: true }] })
      expect(await recorder.diff(2, 0)).toMatchObject({ kind: 'oversized', path: 'new.txt' })
    } finally { await recorder.dispose() }
  })

  it('records creation and deletion of empty files with zero line changes', async () => {
    const cwd = workspace()
    const store = new TurnChangesStore(join(cwd, '.mcu-desktop'), turnChangesOwner('test-workspace', cwd))
    const recorder = new TurnChangesRecorder({ readBlob: async (_rev, path) => path === 'erased.txt' ? Buffer.alloc(0) : undefined,
      warn: () => undefined }, { store, sessionId: 'session' })
    try {
      await recorder.start('turn-empty', 0, cwd, snapshot({}))
      writeFileSync(join(cwd, 'created.txt'), '')
      await recorder.finish('turn-empty', snapshot({ 'created.txt': '??', 'erased.txt': ' D' }))
      recorder.noteSequences([{ type: 'event', event: { seq: 2, type: 'workspace/changes', time: 1,
        data: { turn: 1, localTurnId: 'turn-empty' } } }])
      expect(await recorder.summary(2)).toMatchObject({ total: 2, added: 0, deleted: 0, files: [
        { path: 'created.txt', added: 0, deleted: 0 }, { path: 'erased.txt', added: 0, deleted: 0 },
      ] })
      expect(await recorder.diff(2, 0)).toMatchObject({ kind: 'text', before: false, after: true, hunks: [] })
      expect(await recorder.diff(2, 1)).toMatchObject({ kind: 'text', before: true, after: false, hunks: [] })
    } finally { await recorder.dispose() }
  })
})

it('prunes oldest workspace records and removes only the selected session’s remaining records', async () => {
  const cwd = workspace()
  const stateRoot = join(cwd, '.mcu-desktop')
  const owner = turnChangesOwner('test-workspace', cwd)
  const store = new TurnChangesStore(stateRoot, owner)
  const record: TurnChangesRecord = {
    summary: { turn: 1, cwd, total: 1, added: 0, deleted: 0, files: [{ path: 'foo.bin', display: 'foo.bin', added: 0, deleted: 0, binary: true }] },
    diffs: [Buffer.from(JSON.stringify({ kind: 'binary', path: 'foo.bin', display: 'foo.bin' }))],
  }
  for (let turn = 0; turn < 101; turn++) await store.save(turn % 2 === 0 ? 'even' : 'odd', `turn-${turn}`,
    { ...record, summary: { ...record.summary, turn: turn + 1 } })
  expect(readdirSync(join(stateRoot, 'turn-changes', owner))).toHaveLength(100)
  expect(await store.readSummary('even', 'turn-0')).toEqual({ kind: 'unavailable', reason: 'snapshot-missing' })
  expect(await store.readSummary('even', 'turn-100')).toMatchObject({ turn: 101 })
  expect(await store.readSummary('odd', 'turn-99')).toMatchObject({ turn: 100 })
  expect(await store.readSummary('odd', 'turn-100')).toEqual({ kind: 'unavailable', reason: 'snapshot-missing' })
  store.removeSession('even')
  expect(await store.readSummary('even', 'turn-100')).toEqual({ kind: 'unavailable', reason: 'snapshot-missing' })
  expect(await store.readSummary('odd', 'turn-99')).toMatchObject({ turn: 100 })
})

it('keeps a readable summary and adjacent comparison when one comparison is corrupt', async () => {
  const cwd = workspace()
  const owner = turnChangesOwner('test-workspace', cwd)
  const store = new TurnChangesStore(cwd, owner)
  const paths = ['foo.bin', 'bar.bin']
  const record: TurnChangesRecord = {
    summary: { turn: 1, cwd, total: 2, added: 0, deleted: 0,
      files: paths.map(path => ({ path, display: path, added: 0, deleted: 0, binary: true })) },
    diffs: paths.map(path => Buffer.from(JSON.stringify({ kind: 'binary', path, display: path }))),
  }
  await store.save('session', 'turn', record)
  const directory = join(cwd, 'turn-changes', owner)
  const file = join(directory, readdirSync(directory)[0]!)
  const data = readFileSync(file)
  const firstDiff = data.indexOf(record.diffs[0]!)
  expect(firstDiff).toBeGreaterThan(0)
  // Existing version-1 files use the same deterministic name.
  writeFileSync(file, JSON.stringify({ version: 1, owner, sessionId: 'session', turnId: 'turn',
    summary: record.summary, diffs: record.diffs.map(diff => JSON.parse(diff!.toString('utf8'))) }))
  await expect(store.readSummary('session', 'turn')).resolves.toEqual(record.summary)
  await expect(store.readDiff('session', 'turn', 1)).resolves.toEqual({ kind: 'binary', path: 'bar.bin', display: 'bar.bin' })
  data[firstDiff] = 0x21
  writeFileSync(file, data)
  await expect(store.readSummary('session', 'turn')).resolves.toEqual(record.summary)
  await expect(store.readDiff('session', 'turn', 0)).resolves.toEqual({ kind: 'unavailable', reason: 'snapshot-corrupt' })
  await expect(store.readDiff('session', 'turn', 1)).resolves.toEqual({ kind: 'binary', path: 'bar.bin', display: 'bar.bin' })
})

it('prunes other snapshots when the oldest stays locked and cleans up an unannounced payload', async () => {
  const cwd = workspace()
  const owner = turnChangesOwner('test-workspace', cwd)
  const store = new TurnChangesStore(cwd, owner)
  const dir = join(cwd, 'turn-changes', owner)
  const line = '+' + 'x'.repeat(7 * 1024 * 1024)
  const record: TurnChangesRecord = {
    summary: { turn: 1, cwd, total: 1, added: 1, deleted: 0,
      files: [{ path: 'file.txt', display: 'file.txt', added: 1, deleted: 0 }] },
    diffs: [Buffer.from(JSON.stringify({ kind: 'text', path: 'file.txt', display: 'file.txt',
      before: false, after: true, coarse: false,
      hunks: [{ oldStart: 0, oldLines: 0, newStart: 1, newLines: 1, lines: [line] }] }))],
  }
  for (let index = 0; index < 9; index++) await store.save('session', 'turn-' + index, record)
  const now = new Date()
  const first = join(dir, readdirSync(dir).sort((a, b) => statSync(join(dir, a)).mtimeMs - statSync(join(dir, b)).mtimeMs)[0]!)
  utimesSync(first, now, new Date(2000, 0, 1))
  failRemoval.mockImplementation(path => { if (path === first) throw new Error('retention denied') })
  const warn = vi.fn()
  const announce = vi.fn()
  await expect(store.save('session', 'turn-9', record, { announce, warn })).resolves.toBe('saved')
  expect(announce.mock.calls).toEqual([['saved']])
  expect(warn).toHaveBeenCalledWith(expect.stringContaining('prune'))
  await expect(store.readSummary('session', 'turn-9')).resolves.toEqual(record.summary)
  expect(readdirSync(dir)).toHaveLength(9)
  expect(statSync(first).size).toBeGreaterThan(0)

  const failedAnnounce = vi.fn(() => { throw new Error('marker write failed') })
  await expect(store.save('session', 'orphan', record, { announce: failedAnnounce, warn })).resolves.toBe('marker-failed')
  expect(failedAnnounce.mock.calls).toEqual([['saved']])
  await expect(store.readSummary('session', 'orphan')).resolves.toEqual({ kind: 'unavailable', reason: 'snapshot-missing' })
  expect(readdirSync(dir)).toHaveLength(9)
  expect(statSync(first).size).toBeGreaterThan(0)

  await store.save('session', 'turn-10', record, { warn })
  expect(readdirSync(dir)).toHaveLength(9)
  expect(statSync(first).size).toBeGreaterThan(0)
  expect(readdirSync(dir).reduce((sum, name) => sum + statSync(join(dir, name)).size, 0)).toBeLessThanOrEqual(64 * 1024 * 1024)
  await expect(store.readSummary('session', 'turn-10')).resolves.toEqual(record.summary)
})

it('continues deleting the selected session after a locked snapshot and prunes only abandoned pending writes', async () => {
  const cwd = workspace()
  const owner = turnChangesOwner('test-workspace', cwd)
  const store = new TurnChangesStore(cwd, owner)
  const dir = join(cwd, 'turn-changes', owner)
  const record: TurnChangesRecord = { summary: { turn: 1, cwd, total: 0, files: [], added: 0, deleted: 0 }, diffs: [] }
  await store.save('deleted', 'first', record)
  const locked = join(dir, readdirSync(dir)[0]!)
  await store.save('deleted', 'second', record)
  await store.save('preserved', 'turn', record)
  const token = '3a847ef1-c866-4c90-b127-377b1e449827'
  const dead = '.pending-' + exitedPid + '-' + token
  const live = '.pending-' + process.pid + '-' + token
  writeFileSync(join(dir, dead), 'abandoned pending file')
  writeFileSync(join(dir, live), 'active pending file')
  await store.save('preserved', 'new', record)
  expect(readdirSync(dir)).toContain(live)
  expect(readdirSync(dir)).not.toContain(dead)

  failRemoval.mockImplementation(path => { if (path === locked) throw new Error('permission denied') })
  const warn = vi.fn()
  store.removeSession('deleted', warn)
  expect(warn).toHaveBeenCalledOnce()
  await expect(store.readSummary('deleted', 'first')).resolves.toEqual(record.summary)
  await expect(store.readSummary('deleted', 'second')).resolves.toMatchObject({ reason: 'snapshot-missing' })
  await expect(store.readSummary('preserved', 'turn')).resolves.toEqual(record.summary)
})

it('marks a list truncated when the next summary would exceed its response budget', async () => {
  const cwd = workspace()
  const store = new TurnChangesStore(cwd, turnChangesOwner('test-workspace', cwd))
  const recorder = new TurnChangesRecorder({ readBlob: async () => undefined, warn: () => undefined }, { store, sessionId: 'session' })
  const files = Array.from({ length: 240 }, (_, index) => {
    const path = 'x'.repeat(2000) + index
    return { path, display: path, added: 1, deleted: 0 }
  })
  const markers = new Map<string, 'saved'>()
  for (let turn = 1; turn <= 8; turn++) {
    await store.save('session', String(turn), { summary: { turn, cwd, total: files.length, added: files.length, deleted: 0, files },
      diffs: files.map(() => undefined) })
    markers.set(String(turn), 'saved')
  }
  recorder.restoreMarkers(markers)
  recorder.noteSequences([...markers.keys()].map(id => ({ type: 'event', event: { seq: Number(id), type: 'workspace/changes',
    time: 1, data: { turn: Number(id), localTurnId: id } } })))
  const result = await recorder.list()
  expect(result).toMatchObject({ hasUnavailable: false, truncated: true })
  expect(result.entries.map(entry => entry.seq)).toEqual([8, 7, 6, 5, 4, 3])
  await expect(recorder.summary(2)).resolves.toMatchObject({ turn: 2 })
})

it('lists a clean tracked 3 MiB file when its Git blob was captured but its working-tree content exceeded the cap', async () => {
  const cwd = workspace()
  const before = Buffer.alloc(3 * 1024 * 1024, 'x')
  const recorder = new TurnChangesRecorder({ readBlob: async () => before, warn: () => undefined })
  try {
    await recorder.start('turn-clean', 0, cwd, snapshot({}))
    writeFileSync(join(cwd, 'large.txt'), Buffer.alloc(before.length, 'y'))
    await recorder.finish('turn-clean', snapshot({ 'large.txt': ' M' }))
    recorder.noteSequences([{ type: 'event', event: { seq: 2, type: 'workspace/changes', time: 1,
      data: { turn: 1, localTurnId: 'turn-clean' } } }])
    expect(await recorder.summary(2)).toMatchObject({ total: 1, files: [{ path: 'large.txt', oversized: true }] })
    expect(await recorder.diff(2, 0)).toMatchObject({ kind: 'oversized', path: 'large.txt' })
  } finally { await recorder.dispose() }
})
