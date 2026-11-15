import { expect, it } from 'vitest'
import { MAX_PATH_CHARS, MAX_TEXT_CHARS, codingChangesViewAt, parseHostResult } from '@agent-desktop/desktop-protocol'

const longPath = `${'directory/'.repeat(24)}file.txt`
const gitEmpty = { status: '', diff: '', stagedDiff: '', untracked: [], truncated: false }
const file = { path: longPath, revertible: true, origin: 'file-tool' as const }
const revert = { revision: 'rev', allowed: true, files: [file] }

it.each(['available', 'not-repository', 'unavailable', 'failed'])('accepts empty Git output for %s', state => {
  const value = { git: { ...gitEmpty, state }, revert: { ...revert, files: [] } }
  expect(parseHostResult('codingChanges', value)).toEqual({ ok: true, value })
})

it('preserves long Git text and workspace paths up to their protocol limits', () => {
  const git = {
    state: 'available', status: `?? ${longPath}\n`, diff: 'd'.repeat(256 * 1024),
    stagedDiff: 's'.repeat(256 * 1024), message: 'm'.repeat(250), untracked: [longPath], truncated: true,
  }
  const value = { git, revert }
  expect(parseHostResult('codingChanges', value)).toEqual({ ok: true, value })
  expect(parseHostResult('codingChanges', { git: { ...git, diff: 'x'.repeat(MAX_TEXT_CHARS + 1) }, revert }))
    .toMatchObject({ ok: false, error: { path: 'result.git.diff' } })
  expect(parseHostResult('codingChanges', { git: { ...git, untracked: ['x'.repeat(MAX_PATH_CHARS + 1)] }, revert }))
    .toMatchObject({ ok: false, error: { path: 'result.git.untracked[0]' } })
  expect(parseHostResult('codingChanges', { git, revert: { ...revert, files: [{ path: '', revertible: true }] } }))
    .toMatchObject({ ok: false, error: { path: 'result.revert.files[0].path' } })
})

it('accepts every origin, preexisting flags and scan states', () => {
  const value = {
    git: { ...gitEmpty, state: 'available' },
    revert: {
      revision: 'rev', allowed: true, scan: { state: 'incomplete', message: '部分目录无法读取' },
      files: [
        { path: 'file-tool.ts', revertible: true, origin: 'file-tool' },
        { path: 'turn-change.ts', revertible: false, reason: '命令产生的改动', origin: 'turn-change' },
        { path: 'old.ts', revertible: false, reason: '轮次开始前已有改动', origin: 'preexisting', preexisting: true },
      ],
    },
  }
  expect(codingChangesViewAt(value)).toEqual(value)
  expect(parseHostResult('codingChanges', value)).toEqual({ ok: true, value })
  expect(parseHostResult('codingChanges', { ...value, revert: { ...value.revert, scan: { state: 'complete' } } }))
    .toEqual({ ok: true, value: { ...value, revert: { ...value.revert, scan: { state: 'complete' } } } })
  expect(parseHostResult('codingChanges', { ...value, revert: { ...value.revert, scan: { state: 'unavailable', message: '扫描不可用' } } }))
    .toEqual({ ok: true, value: { ...value, revert: { ...value.revert, scan: { state: 'unavailable', message: '扫描不可用' } } } })
})

it('rejects an unknown origin and an unknown scan state', () => {
  const value = {
    git: { ...gitEmpty, state: 'available' },
    revert: { revision: 'rev', allowed: true, files: [{ path: 'a.ts', revertible: true, origin: 'file-tool' }] },
  }
  expect(parseHostResult('codingChanges', { ...value, revert: { ...value.revert, files: [{ path: 'a.ts', revertible: true, origin: 'tool' }] } }))
    .toMatchObject({ ok: false, error: { path: 'result.revert.files[0].origin' } })
  expect(() => codingChangesViewAt({ ...value, revert: { ...value.revert, files: [{ path: 'a.ts', revertible: true, origin: 'tool' }] } }))
    .toThrow(/origin/u)
  expect(parseHostResult('codingChanges', { ...value, revert: { ...value.revert, scan: { state: 'partial' } } }))
    .toMatchObject({ ok: false, error: { path: 'result.revert.scan.state' } })
  expect(parseHostResult('codingChanges', { ...value, revert: { ...value.revert, files: [{ path: 'a.ts', revertible: true, origin: 'file-tool', preexisting: 'yes' }] } }))
    .toMatchObject({ ok: false, error: { path: 'result.revert.files[0].preexisting' } })
})

it('defaults a legacy result without origin to file-tool and keeps a missing scan absent', () => {
  const legacy = {
    git: { ...gitEmpty, state: 'available' },
    revert: { revision: 'rev', allowed: true, files: [{ path: 'legacy.ts', revertible: true }] },
  }
  expect(codingChangesViewAt(legacy)).toEqual({
    ...legacy,
    revert: { ...legacy.revert, files: [{ path: 'legacy.ts', revertible: true, origin: 'file-tool' }] },
  })
})
