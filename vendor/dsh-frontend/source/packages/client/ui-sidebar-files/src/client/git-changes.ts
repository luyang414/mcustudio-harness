/** The local files page reads changes without shell access and confirms a revision before restoring. */
export interface ChangePreview { revision: string; allowed: boolean; reason?: string; files: readonly { path: string; revertible: boolean; reason?: string }[] }
export interface ChangesView {
  git: { state: 'available' | 'not-repository' | 'unavailable' | 'failed'; status: string; diff: string; stagedDiff: string; untracked: readonly string[]; truncated: boolean; message?: string }
  revert: ChangePreview
}
export interface RevertResult { reverted: readonly string[]; conflicts: readonly string[]; code?: string }
export interface ChangesBridge {
  getView(): Promise<{ hostInstanceId?: string; snapshot?: { coding?: { workspaceId: string; sessionId: string } } }>
  codingChanges(): Promise<ChangesView>
  revertChanges(revision: string): Promise<RevertResult | boolean>
}

async function scope(host: ChangesBridge, sessionId: string): Promise<string> {
  const view = await host.getView()
  const coding = view.snapshot?.coding
  if (coding === undefined || `${coding.workspaceId}:${coding.sessionId}` !== sessionId || view.hostInstanceId === undefined) {
    throw new Error('当前文件页不是活动会话，无法检查或撤回改动。 (inactive session)')
  }
  return JSON.stringify([view.hostInstanceId, coding.workspaceId, coding.sessionId])
}

export async function loadChanges(host: ChangesBridge, sessionId: string): Promise<ChangesView> {
  const before = await scope(host, sessionId)
  const result = await host.codingChanges()
  if (await scope(host, sessionId) !== before) throw new Error('活动会话已更改，请刷新。 (session changed)')
  return result
}

export async function revertPreview(host: ChangesBridge, sessionId: string, preview: ChangePreview, confirm: () => Promise<boolean>): Promise<RevertResult | undefined> {
  if (!preview.allowed || !preview.files.some(file => file.revertible)) throw new Error(preview.reason ?? '没有具备可信快照的可撤回文件。')
  const before = await scope(host, sessionId)
  if (!await confirm()) return undefined
  const latest = await loadChanges(host, sessionId)
  if (latest.revert.revision !== preview.revision || await scope(host, sessionId) !== before) throw new Error('改动范围已变化，请刷新并重新确认。 (preview changed)')
  if (!latest.revert.allowed) throw new Error(latest.revert.reason ?? '当前会话不能撤回改动。')
  const result = await host.revertChanges(preview.revision)
  if (typeof result === 'boolean') throw new Error(result ? '撤回已请求，但桥接未返回逐项结果，请刷新检查。' : '撤回被拒绝，请刷新检查。')
  return result
}
