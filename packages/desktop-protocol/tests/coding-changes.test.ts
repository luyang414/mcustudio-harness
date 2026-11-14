import { expect, it } from 'vitest'
import { MAX_PATH_CHARS, MAX_TEXT_CHARS, parseHostResult } from '@agent-desktop/desktop-protocol'

const longPath = `${'directory/'.repeat(24)}file.txt`
const gitEmpty = { status: '', diff: '', stagedDiff: '', untracked: [], truncated: false }
const revert = { revision: 'rev', allowed: true, files: [{ path: longPath, revertible: true }] }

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
