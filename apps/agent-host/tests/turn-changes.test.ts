import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { TurnChangesRecorder, type TurnChangesSnapshot } from '../src/turn-changes.js'

const roots: string[] = []
function workspace(): string {
  const root = mkdtempSync(join(tmpdir(), 'mcu-turn-changes-test-'))
  roots.push(root)
  return root
}
afterEach(() => {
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
      const summary = recorder.summary(9)
      expect(summary).toMatchObject({ turn: 1, cwd, total: 3 })
      expect(summary?.files.map(file => [file.path, file.added, file.deleted])).toEqual([
        ['a.txt', 1, 1],
        ['b.txt', 0, 1],
        ['c.txt', 1, 0],
      ])
      expect(recorder.changedTurns.has('turn-1')).toBe(true)
      const a = summary!.files.findIndex(file => file.path === 'a.txt')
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
      expect(recorder.summary(1)).toBeUndefined()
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
      expect(recorder.summary(2)?.files[0]?.path).toBe(name)
      expect(readFileSync(join(cwd, name), 'utf8')).toBe('after\n')
    } finally {
      await recorder.dispose()
    }
  })
})
