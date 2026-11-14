import { describe, expect, it } from 'vitest'
import { loadChanges, revertPreview, type ChangesBridge, type ChangesView } from '../../../vendor/dsh-frontend/source/packages/client/ui-sidebar-files/src/client/git-changes.js'

const changes: ChangesView = { git: { state: 'available', status: ' M a.ts', diff: 'diff', stagedDiff: '', untracked: ['new.ts'], truncated: false },
  revert: { revision: 'rev1', allowed: true, files: [{ path: 'a.ts', revertible: true }, { path: 'new.ts', revertible: false, reason: 'No trusted snapshot' }] } }
function fixture() {
  const state = { sessionId: 's', revision: 'rev1', calls: [] as string[] }
  const host: ChangesBridge = {
    getView: async () => ({ hostInstanceId: 'h', snapshot: { coding: { workspaceId: 'w', sessionId: state.sessionId } } }),
    codingChanges: async () => ({ ...changes, revert: { ...changes.revert, revision: state.revision } }),
    revertChanges: async revision => { state.calls.push(revision); return { reverted: ['a.ts'], conflicts: ['b.ts'] } },
  }
  return { state, host }
}
describe('Git panel actions', () => {
  it('reads actual staged, unstaged, untracked and failure states without mutation', async () => {
    const { host, state } = fixture()
    expect(await loadChanges(host, 'w:s')).toEqual(changes)
    expect(state.calls).toEqual([])
    host.codingChanges = async () => ({ ...changes, git: { ...changes.git, state: 'failed', message: 'Git failed', truncated: true } })
    expect((await loadChanges(host, 'w:s')).git).toMatchObject({ state: 'failed', message: 'Git failed', truncated: true })
  })
  it('does not mutate when confirmation is cancelled or the preview becomes stale', async () => {
    const { host, state } = fixture()
    expect(await revertPreview(host, 'w:s', changes.revert, async () => false)).toBeUndefined()
    await expect(revertPreview(host, 'w:s', changes.revert, async () => { state.revision = 'rev2'; return true })).rejects.toThrow(/changed/u)
    expect(state.calls).toEqual([])
  })
  it('blocks another session and session switches during confirmation', async () => {
    const { host, state } = fixture()
    await expect(loadChanges(host, 'w:other')).rejects.toThrow(/session/u)
    await expect(revertPreview(host, 'w:s', changes.revert, async () => { state.sessionId = 'other'; return true })).rejects.toThrow(/session/u)
    expect(state.calls).toEqual([])
  })
  it('submits only the confirmed revision and returns individual results', async () => {
    const { host, state } = fixture()
    expect(await revertPreview(host, 'w:s', changes.revert, async () => true)).toEqual({ reverted: ['a.ts'], conflicts: ['b.ts'] })
    expect(state.calls).toEqual(['rev1'])
    await expect(revertPreview(host, 'w:s', { ...changes.revert, allowed: false, reason: 'read-only' }, async () => true)).rejects.toThrow('read-only')
  })
})
