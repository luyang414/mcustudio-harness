import { describe, expect, it } from 'vitest'
import { changeGroups, loadChanges, revertPreview, revertReceiptMessage, scanMessage, type ChangesBridge, type ChangesView } from '../../../vendor/dsh-frontend/source/packages/client/ui-sidebar-files/src/client/git-changes.js'

const changes: ChangesView = {
  git: { state: 'available', status: ' M a.ts', diff: 'diff', stagedDiff: '', untracked: ['new.ts'], truncated: false },
  revert: {
    revision: 'rev1', allowed: true, scan: { state: 'complete' },
    files: [
      { path: 'a.ts', revertible: true, origin: 'file-tool' },
      { path: 'new.ts', revertible: false, origin: 'file-tool', reason: 'No trusted snapshot' },
      { path: 'run.log', revertible: false, origin: 'turn-change', reason: '命令产生的改动' },
      { path: 'old.ts', revertible: false, origin: 'preexisting', reason: '轮次开始前已有改动' },
    ],
  },
}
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
  it('groups previews in file-tool, turn-change and preexisting order while omitting empty groups', () => {
    const groups = changeGroups(changes.revert)
    expect(groups.map(group => [group.origin, group.title, group.files.map(file => file.path)])).toEqual([
      ['file-tool', '文件工具改动（可撤回）', ['a.ts', 'new.ts']],
      ['turn-change', '本轮出现，来源不明或不可撤回', ['run.log']],
      ['preexisting', '轮次开始前已有改动', ['old.ts']],
    ])
    expect(changeGroups({ files: [{ path: 'only.ts', revertible: true, origin: 'turn-change' }] }).map(group => group.origin))
      .toEqual(['turn-change'])
    expect(changeGroups({ files: [] })).toEqual([])
  })
  it('reports complete scans as no notice and surfaces incomplete or unavailable messages', () => {
    expect(scanMessage({ state: 'complete' })).toBeUndefined()
    expect(scanMessage({ state: 'complete', message: 'ignored' })).toBeUndefined()
    expect(scanMessage(undefined)).toBeUndefined()
    expect(scanMessage({ state: 'incomplete', message: '部分目录无法读取' })).toMatch(/不完整.*部分目录无法读取/u)
    expect(scanMessage({ state: 'unavailable', message: '扫描不可用' })).toMatch(/不可用.*扫描不可用/u)
    expect(scanMessage({ state: 'incomplete' })).toMatch(/空白不能证明没有改动/u)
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
  it('does not treat turn-change or preexisting files as revertible', async () => {
    const { host, state } = fixture()
    const otherOrigins: ChangesView['revert'] = {
      ...changes.revert,
      files: [
        { path: 'run.log', revertible: true, origin: 'turn-change', reason: '命令产生的改动' },
        { path: 'old.ts', revertible: true, origin: 'preexisting', reason: '轮次开始前已有改动' },
      ],
    }
    await expect(revertPreview(host, 'w:s', otherOrigins)).rejects.toThrow(/没有具备可信快照的可撤回文件/u)
    const nonRevertibleTool: ChangesView['revert'] = {
      ...changes.revert,
      files: [{ path: 'a.ts', revertible: false, origin: 'file-tool', reason: '快照缺失' }],
    }
    await expect(revertPreview(host, 'w:s', nonRevertibleTool)).rejects.toThrow(/没有具备可信快照的可撤回文件/u)
    expect(state.calls).toEqual([])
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
