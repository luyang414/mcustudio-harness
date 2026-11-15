import { describe, expect, it, vi } from 'vitest'
import { revertCodingChanges } from '../src/change-revert.js'
import type { CodingActionContext, CodingActionResult, CodingChangesView } from '@agent-desktop/desktop-protocol'
import type { HostClient } from '../src/host-client.js'

const context: CodingActionContext = { hostInstanceId: 'host-a', workspaceId: 'workspace-a', sessionId: 'session-a' }
const request = { context, revision: 'rev-a' }
const receipt = { reverted: ['private.ts'], conflicts: ['untouched.ts'] }
const preview: CodingChangesView = {
  git: { state: 'available', status: '', diff: '', stagedDiff: '', untracked: [], truncated: false },
  revert: {
    allowed: true, revision: request.revision, scan: { state: 'complete' },
    files: [
      { path: 'private.ts', revertible: true, origin: 'file-tool' },
      { path: 'run.log', revertible: false, origin: 'turn-change', reason: '命令产生的改动' },
      { path: 'old.ts', revertible: false, origin: 'preexisting', reason: '轮次开始前已有改动' },
    ],
  },
}

function fixture() {
  const state = { trusted: true, hostInstanceId: context.hostInstanceId, coding: { ...context }, preview }
  let resolve!: (value: CodingActionResult) => void
  let reject!: (reason: Error) => void
  const promise = new Promise<CodingActionResult>((accept, decline) => { resolve = accept; reject = decline })
  const pending = { resolve, reject }
  let dispatched!: () => void
  const started = new Promise<void>(done => { dispatched = done })
  const call = vi.fn((_method: string, _params: unknown) => { dispatched(); return promise })
  const confirm = vi.fn(async (_preview: CodingChangesView['revert']) => true)
  const readChanges = vi.fn(async () => state.preview)
  const host = {
    get instanceId() { return state.hostInstanceId },
    snapshot: () => ({ coding: state.coding }),
    call: ((method: string, params: unknown) => method === 'codingChanges' ? readChanges() : call(method, params)) as HostClient['call'],
  }
  const active = { host }
  const invoke = (payload: unknown = request) => revertCodingChanges(payload, () => active.host, () => state.trusted, confirm, () => true)
  return { state, active, host, call, confirm, invoke, pending, started }
}

describe('DSH revision-bound revert receipt', () => {
  it('does not dispatch to another session or an untrusted frame', async () => {
    const { state, call, invoke } = fixture()
    state.coding.sessionId = 'session-b'
    expect(await invoke()).toEqual({ reverted: [], conflicts: [], code: 'changes/revision-stale' })
    state.coding.sessionId = 'session-a'
    state.trusted = false
    expect(await invoke()).toEqual({ reverted: [], conflicts: [], code: 'changes/revert-unavailable' })
    expect(call).not.toHaveBeenCalled()
  })

  it('returns the full receipt to the same active context', async () => {
    const { call, confirm, invoke, pending, started } = fixture()
    const result = invoke()
    await started
    expect(confirm).toHaveBeenCalledExactlyOnceWith(preview.revert)
    expect(call).toHaveBeenCalledExactlyOnceWith('codingAction', { ...request, kind: 'revertChanges' })
    pending.resolve({ sessionId: context.sessionId, revertChanges: receipt })
    expect(await result).toEqual(receipt)
  })

  it('never treats turn-change or preexisting files as revertible', async () => {
    const { state, call, confirm, invoke } = fixture()
    state.preview = {
      ...preview,
      revert: { ...preview.revert, files: [
        { path: 'run.log', revertible: true, origin: 'turn-change', reason: '命令产生的改动' },
        { path: 'old.ts', revertible: true, origin: 'preexisting', reason: '轮次开始前已有改动' },
      ] },
    }
    expect(await invoke()).toEqual({ reverted: [], conflicts: [], code: 'changes/revert-unavailable' })
    expect(confirm).not.toHaveBeenCalled()
    expect(call).not.toHaveBeenCalled()
  })

  it('does not treat a non-revertible file-tool file as revertible', async () => {
    const { state, call, confirm, invoke } = fixture()
    state.preview = {
      ...preview,
      revert: { ...preview.revert, files: [{ path: 'private.ts', revertible: false, origin: 'file-tool', reason: '快照缺失' }] },
    }
    expect(await invoke()).toEqual({ reverted: [], conflicts: [], code: 'changes/revert-unavailable' })
    expect(confirm).not.toHaveBeenCalled()
    expect(call).not.toHaveBeenCalled()
  })

  it('rejects stale previews before prompting and does not dispatch after cancelling or switching', async () => {
    const { state, call, confirm, invoke } = fixture()
    state.preview = { ...preview, revert: { ...preview.revert, revision: 'newer' } }
    expect(await invoke()).toMatchObject({ code: 'changes/revision-stale' })
    expect(confirm).not.toHaveBeenCalled()
    state.preview = preview
    confirm.mockResolvedValueOnce(false)
    expect(await invoke()).toEqual({ outcome: 'cancelled' })
    confirm.mockImplementationOnce(async () => { state.coding.sessionId = 'session-b'; return true })
    expect(await invoke()).toMatchObject({ code: 'changes/revision-stale' })
    expect(call).not.toHaveBeenCalled()
  })

  it('reports completed counts to the trusted frame after its session changes', async () => {
    const { state, invoke, pending, started } = fixture()
    const result = invoke()
    await started
    state.coding.sessionId = 'session-b'
    pending.resolve({ sessionId: context.sessionId, revertChanges: receipt })
    expect(await result).toEqual({ outcome: 'completed', revertedCount: 1, conflictCount: 1 })
  })

  it('reports a genuine Host rejection without paths after a Host replacement', async () => {
    const { active, host, invoke, pending, started } = fixture()
    const result = invoke()
    await started
    active.host = { ...host }
    pending.resolve({ sessionId: context.sessionId, revertChanges: { reverted: [], conflicts: receipt.conflicts, code: 'changes/revision-stale' } })
    expect(await result).toEqual({ outcome: 'rejected' })
  })

  it('does not claim rejection when the receipt was lost after dispatch', async () => {
    const { state, invoke, pending, started } = fixture()
    const result = invoke()
    await started
    state.hostInstanceId = 'host-b'
    pending.reject(new Error('host exited'))
    expect(await result).toEqual({ outcome: 'unknown' })
  })

  it('returns no results when the initiating frame is no longer trusted', async () => {
    const { state, invoke, pending, started } = fixture()
    const result = invoke()
    await started
    state.trusted = false
    pending.resolve({ sessionId: context.sessionId, revertChanges: receipt })
    await expect(result).rejects.toThrow('Untrusted DSH frame')
  })
})
