import { MCU_FAILURE_LABELS, type McuFailureCode } from '@agent-desktop/desktop-protocol/mcu-build'

/** 确认回执的展示语义：派发成功才提示“已派发”，阻塞/结束时显示未派发原因。 */
export interface ConfirmReceiptLike {
  lifecycle: string
  outcome?: string
  outcomeLabel?: string
  failureCode?: McuFailureCode
  failureLabel?: string
  reason?: string
}

export function describeConfirmReceipt(receipt: ConfirmReceiptLike): { kind: 'notice' | 'error'; text: string } {
  if (receipt.lifecycle === 'ended') {
    const label = receipt.outcomeLabel ?? (receipt.outcome === 'blocked' ? '被阻塞' : '未派发')
    const failure = receipt.failureLabel
      ?? (receipt.failureCode === undefined ? undefined : MCU_FAILURE_LABELS[receipt.failureCode])
    const detail = failure === undefined ? '' : `（${failure}）`
    // 生产回执带 failureCode + reason：把具体原因放进横幅，不能只显示“被阻塞”。
    const reason = receipt.reason === undefined || receipt.reason === '' ? '' : `：${receipt.reason}`
    return { kind: 'error', text: `未派发：${label}${detail}${reason}` }
  }
  return { kind: 'notice', text: `已确认并派发：${receipt.lifecycle}` }
}
