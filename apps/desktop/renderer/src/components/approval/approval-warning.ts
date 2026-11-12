/** Local presentation layer: derive risk-notice copy from the frozen approval view. */

import type { ApprovalView, EnforcementLevel } from '@agent-desktop/desktop-protocol'

export interface ApprovalWarningContent {
  readonly label: string
  readonly title: string
  readonly detail: string
}

const DEGRADED: readonly EnforcementLevel[] = ['acl-partial', 'degraded', 'unrestricted', 'denied']

function short(value: string, limit = 200): string {
  return value.length <= limit ? value : `${value.slice(0, limit)}…`
}

/**
 * Build the risk notice shown beside an approval headline. It never reads the
 * workspace and never recomputes the diff: everything comes from the frozen
 * `ApprovalView` that the Host will execute after approval.
 */
export function approvalWarning(
  item: ApprovalView,
  level: EnforcementLevel,
): ApprovalWarningContent | undefined {
  const parts: string[] = []
  let label = '执行风险'
  if (item.external !== null) {
    label = '外部调用'
    parts.push(
      `外部 MCP 调用 ${item.external.server}/${item.external.tool}，参数：${short(item.external.arguments)}`,
    )
  }
  if (item.command !== null) {
    label = '命令执行'
    parts.push(`将执行：${short([item.command, ...item.args].join(' '))}`)
  }
  if (item.diff !== '') {
    label = parts.length === 0 ? '文件写入' : label
    parts.push(
      `将按下列冻结差异写盘（${item.paths.join('、') || '路径见差异'}），差异哈希 ${item.diffHash}`,
    )
  }
  if (DEGRADED.includes(level)) {
    parts.push(`当前执行隔离档位为 ${level}，能力可能降级或不完整。`)
  }
  if (parts.length === 0) return undefined
  return {
    label,
    title: '这一操作会产生真实副作用',
    detail: `${parts.join('\n\n')}\n\n只有批准当前 Run 的未决项才会派发；停止或过期后该审批不可再用。`,
  }
}
