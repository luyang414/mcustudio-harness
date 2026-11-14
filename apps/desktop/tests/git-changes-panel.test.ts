import { describe, expect, it } from 'vitest'
import { loadChanges, revertPreview, revertReceiptMessage, type ChangesBridge, type ChangesView } from '../../../vendor/dsh-frontend/source/packages/client/ui-sidebar-files/src/client/git-changes.js'

const changes: ChangesView = { git: { state: 'available', status: ' M a.ts', diff: 'diff', stagedDiff: '', untracked: ['new.ts'], truncated: false },
  revert: { revision: 'rev1', allowed: true, files: [{ path: 'a.ts', revertible: true }, { path: 'new.ts', revertible: false, reason: 'No trusted snapshot' }] } }
function fixture() {
  const state = { sessionId: 's', revision: 'rev1', calls: [] as unknown[] }
  const host: ChangesBridge = {
    getView: async () => ({ hostInstanceId: 'h', snapshot: { coding: { workspaceId: 'w', sessionId: state.sessionId } } }),
    codingChanges: async () => ({ ...changes, revert: { ...changes.revert, revision: state.revision } }),
    revertChanges: async request => { state.calls.push(request); return { reverted: ['a.ts'], conflicts: ['b.ts'] } },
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
  it('shows cancellation from Main without reporting a failed write', async () => {
    const { host } = fixture()
    host.revertChanges = async () => ({ outcome: 'cancelled' })
    expect(await revertPreview(host, 'w:s', changes.revert)).toEqual({ outcome: 'cancelled' })
    expect(revertReceiptMessage({ outcome: 'cancelled' })).toBe('已取消撤回。')
  })
  it('blocks a preview belonging to another session', async () => {
    const { host, state } = fixture()
    await expect(loadChanges(host, 'w:other')).rejects.toThrow(/session/u)
    await expect(revertPreview(host, 'w:other', changes.revert)).rejects.toThrow(/session/u)
    expect(state.calls).toEqual([])
  })
  it('submits only the confirmed revision and returns individual results', async () => {
    const { host, state } = fixture()
    expect(await revertPreview(host, 'w:s', changes.revert)).toEqual({ reverted: ['a.ts'], conflicts: ['b.ts'] })
    expect(state.calls).toEqual([{ context: { hostInstanceId: 'h', workspaceId: 'w', sessionId: 's' }, revision: 'rev1' }])
    await expect(revertPreview(host, 'w:s', { ...changes.revert, allowed: false, reason: 'read-only' })).rejects.toThrow('read-only')
  })
  it('redacts the original file paths if the view changes after a detailed receipt returns', async () => {
    const { host, state } = fixture()
    host.revertChanges = async () => {
      state.sessionId = 'other'
      return { reverted: ['old-private.ts'], conflicts: ['other-private.ts'] }
    }
    expect(await revertPreview(host, 'w:s', changes.revert)).toEqual({
      outcome: 'completed', revertedCount: 1, conflictCount: 1,
    })
  })
  it('shows an unknown outcome without treating a lost receipt as a stale preview', async () => {
    const { host } = fixture()
    host.revertChanges = async () => ({ outcome: 'unknown' })
    const result = await revertPreview(host, 'w:s', changes.revert)
    expect(result).toEqual({ outcome: 'unknown' })
    expect(revertReceiptMessage({ outcome: 'unknown' })).toMatch(/有些文件可能已恢复/u)
    expect(revertReceiptMessage({ outcome: 'completed', revertedCount: 2, conflictCount: 1 })).toMatch(/已恢复 2 项.*未能恢复 1 项/u)
  })
})
