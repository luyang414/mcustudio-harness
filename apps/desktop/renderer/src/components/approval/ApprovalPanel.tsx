/** Local composition of the ported approval components over the frozen snapshot. */

import type { ApprovalView, EnforcementLevel } from '@agent-desktop/desktop-protocol'
import { ApprovalCard, type ApprovalDecisionValue } from './ApprovalCard'
import { approvalWarning } from './approval-warning'

export interface ApprovalPanelProps {
  readonly pending: readonly ApprovalView[]
  readonly connected: boolean
  readonly level: EnforcementLevel
  readonly onDecide: (item: ApprovalView, decision: ApprovalDecisionValue) => Promise<boolean>
}

/**
 * The Host owns expiry: once a pending item disappears from the snapshot the
 * card disappears too, and late decisions for it resolve false on the Host.
 */
export function ApprovalPanel({ pending, connected, level, onDecide }: ApprovalPanelProps) {
  if (pending.length === 0) return <p className="muted">没有待审批项。</p>
  return (
    <div className="stack" data-approval-list="">
      {pending.map((item) => (
        <ApprovalCard
          key={item.id}
          item={item}
          disabled={!connected}
          warning={approvalWarning(item, level)}
          onDecide={onDecide}
        />
      ))}
    </div>
  )
}
