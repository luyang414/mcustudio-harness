import { canonicalProjectKey } from './project-window-registry.js'
import type { PendingAgentTurn, PendingOperation } from './shell-lifecycle.js'

export interface CancellationOwnership {
  readonly workspaceRoot: string
  readonly turn: PendingAgentTurn | undefined
}

export type CancellationPlan =
  | { readonly ok: true; readonly builds: PendingOperation[]; readonly turn: PendingAgentTurn | undefined }
  | { readonly ok: false; readonly reason: 'other-project' | 'approval' | 'no-active-turn' | 'turn-changed'; readonly error: string; readonly operationId: string }

export function samePendingTurn(left: PendingAgentTurn, right: PendingAgentTurn | undefined): boolean {
  return right !== undefined && left.hostInstanceId === right.hostInstanceId && left.workspaceId === right.workspaceId
    && left.sessionId === right.sessionId && left.turnId === right.turnId
}

/** 以用户确认时的轮次和工程为准。整组核对完成后才执行停止。 */
export function planProjectCancellation(items: readonly PendingOperation[], ownership: CancellationOwnership): CancellationPlan {
  const builds: PendingOperation[] = []
  let turn: PendingAgentTurn | undefined
  for (const item of items) {
    if (canonicalProjectKey(item.projectRoot) !== canonicalProjectKey(ownership.workspaceRoot)) {
      return { ok: false, reason: 'other-project', error: `${item.operationId} 属于其他工程，未在此窗口取消`, operationId: item.operationId }
    }
    if (item.kind === 'approval') {
      return { ok: false, reason: 'approval', error: `待确认动作 ${item.operationId} 需要人工处理，请回到原会话处理`, operationId: item.operationId }
    }
    if (item.kind !== 'agent') {
      builds.push(item)
      continue
    }
    if (item.turn === undefined || ownership.turn === undefined) {
      return { ok: false, reason: 'no-active-turn', error: '无法核对已确认的 Agent 轮次，请回到原会话处理', operationId: item.operationId }
    }
    if (!samePendingTurn(item.turn, ownership.turn)) {
      return { ok: false, reason: 'turn-changed', error: 'Agent 会话或轮次已变化，请重新查看待停止操作', operationId: item.operationId }
    }
    turn = item.turn
  }
  return { ok: true, builds, turn }
}
