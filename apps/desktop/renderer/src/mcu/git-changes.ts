/** The local files page reads changes without shell access and confirms a revision before restoring. */
export type ChangeOrigin = 'file-tool' | 'turn-change' | 'preexisting'
export type ChangeScanState = 'complete' | 'incomplete' | 'unavailable'
export interface ChangeScan { state: ChangeScanState; message?: string }
export interface ChangeFile { path: string; revertible: boolean; reason?: string; origin: ChangeOrigin; preexisting?: boolean }
export interface ChangePreview { revision: string; allowed: boolean; reason?: string; files: readonly ChangeFile[]; scan?: ChangeScan }
export interface ChangeGroup { origin: ChangeOrigin; title: string; files: readonly ChangeFile[] }
export interface ChangesView {
  git: { state: 'available' | 'not-repository' | 'unavailable' | 'failed'; status: string; diff: string; stagedDiff: string; untracked: readonly string[]; truncated: boolean; message?: string }
  revert: ChangePreview
}
const CHANGE_GROUP_TITLES: Record<ChangeOrigin, string> = {
  'file-tool': '文件工具改动（可撤回）',
  'turn-change': '本轮出现，来源不明或不可撤回',
  preexisting: '轮次开始前已有改动',
}

/** Group the preview in stable product order; empty groups are omitted. */
export function changeGroups(preview: Pick<ChangePreview, 'files'>): readonly ChangeGroup[] {
  return (['file-tool', 'turn-change', 'preexisting'] as const).map(origin => ({
    origin,
    title: CHANGE_GROUP_TITLES[origin],
    files: preview.files.filter(file => (file.origin ?? 'file-tool') === origin),
  })).filter(group => group.files.length > 0)
}

/** An incomplete scan can never be reported as "no changes"; complete scans have no notice. */
export function scanMessage(scan?: ChangeScan): string | undefined {
  if (scan === undefined || scan.state === 'complete') return undefined
  const detail = scan.message === undefined || scan.message.trim() === '' ? '' : `：${scan.message.trim()}`
  return scan.state === 'incomplete'
    ? `改动扫描不完整${detail}；结果可能缺少部分改动，空白不能证明没有改动。`
    : `改动扫描不可用${detail}；无法确认本轮改动，空白不能证明没有改动。`
}

export interface RevertResult { reverted: readonly string[]; conflicts: readonly string[]; code?: string }
export type DetachedRevertReceipt =
  | { outcome: 'completed'; revertedCount: number; conflictCount: number }
  | { outcome: 'cancelled' | 'rejected' | 'unknown' }
export type RevertReceipt = RevertResult | DetachedRevertReceipt
interface ChangesContext { hostInstanceId: string; workspaceId: string; sessionId: string }
export interface ChangesBridge {
  getView(): Promise<{ hostInstanceId?: string; snapshot?: { coding?: { workspaceId: string; sessionId: string } } }>
  codingChanges(): Promise<ChangesView>
  revertChanges(request: { context: ChangesContext; revision: string }): Promise<RevertReceipt>
}

async function scope(host: ChangesBridge, sessionId: string): Promise<ChangesContext> {
  const view = await host.getView()
  const coding = view.snapshot?.coding
  if (coding === undefined || `${coding.workspaceId}:${coding.sessionId}` !== sessionId || view.hostInstanceId === undefined) {
    throw new Error('当前文件页不是活动会话，无法检查或撤回改动。 (inactive session)')
  }
  return { hostInstanceId: view.hostInstanceId, workspaceId: coding.workspaceId, sessionId: coding.sessionId }
}

const sameScope = (before: ChangesContext, after: ChangesContext): boolean =>
  before.hostInstanceId === after.hostInstanceId && before.workspaceId === after.workspaceId && before.sessionId === after.sessionId

export async function loadChanges(host: ChangesBridge, sessionId: string): Promise<ChangesView> {
  const before = await scope(host, sessionId)
  const result = await host.codingChanges()
  if (!sameScope(before, await scope(host, sessionId))) throw new Error('活动会话已更改，请刷新。 (session changed)')
  return result
}

export async function revertPreview(host: ChangesBridge, sessionId: string, preview: ChangePreview): Promise<RevertReceipt> {
  if (!preview.allowed || !preview.files.some(file => (file.origin ?? 'file-tool') === 'file-tool' && file.revertible)) throw new Error(preview.reason ?? '没有具备可信快照的可撤回文件。')
  const before = await scope(host, sessionId)
  const result = await host.revertChanges({ context: before, revision: preview.revision }).catch(() => ({ outcome: 'unknown' }) as const)
  if ('outcome' in result) return result
  if (await scope(host, sessionId).then(after => sameScope(before, after), () => false)) return result
  if (result.code !== undefined) return { outcome: 'rejected' }
  return { outcome: 'completed', revertedCount: result.reverted.length, conflictCount: result.conflicts.length }
}

export function revertReceiptMessage(receipt: DetachedRevertReceipt): string {
  switch (receipt.outcome) {
    case 'completed': return `原会话的撤回请求已处理：已恢复 ${receipt.revertedCount} 项，冲突或未能恢复 ${receipt.conflictCount} 项。`
    case 'cancelled': return '已取消撤回。'
    case 'rejected': return '原会话的撤回请求未执行。'
    case 'unknown': return '无法确认撤回结果，有些文件可能已恢复。请在原工作区检查文件。'
  }
}
