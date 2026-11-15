import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import type { ApprovalView } from '@agent-desktop/desktop-protocol'
import { ApprovalPanel } from '../ApprovalPanel'
import { FROZEN_DIFF, makeApproval } from './fixture'

function render(pending: readonly ApprovalView[], connected = true): string {
  return renderToStaticMarkup(createElement(ApprovalPanel, {
    pending,
    connected,
    level: 'acl',
    onDecide: async () => true,
  }))
}

describe('approval card rendering over the frozen snapshot', () => {
  it('renders request identity, frozen diff, hash and exactly one decision pair', () => {
    const html = render([makeApproval()])
    expect(html).toContain('data-approval-key="ap-1"')
    expect(html).toContain('data-run-id="run-1"')
    expect(html).toContain('aria-busy="false"')
    expect(html).toContain('data-diff=""')
    expect(html).toContain('data-frozen-hash="sha256-frozen"')
    expect(html).toContain('冻结差异哈希：sha256-frozen')
    expect(html).toContain('-  delay(100);')
    expect(html).toContain('+  delay_ms(100);')
    expect(html).toContain('data-decision="approved"')
    expect(html).toContain('data-decision="denied"')
    expect(html.match(/data-decision="approved"/g)).toHaveLength(1)
    expect(html).toContain(FROZEN_DIFF.split('\n')[0] ?? '')
  })

  it('identifies a command that continues as a background task', () => {
    const html = render([makeApproval({ command: 'node', args: ['server.js'], background: true })])
    expect(html).toContain('后台任务：命令返回后继续运行')
  })

  it('shows the risk notice trigger but no open dialog before user activation', () => {
    const html = render([makeApproval()])
    expect(html).toContain('data-approval-warning-trigger=""')
    expect(html).not.toContain('data-approval-warning-panel=""')
  })

  it('disables decisions when the Host is disconnected', () => {
    const html = render([makeApproval()], false)
    expect(html).toContain('data-decision="approved"')
    expect(html).toContain('disabled=""')
  })

  it('removes the card when the Host converges an expired approval', () => {
    const before = render([makeApproval()])
    expect(before).toContain('data-approval-key="ap-1"')
    const after = render([])
    expect(after).not.toContain('data-approval-key')
    expect(after).toContain('没有待审批项')
  })

  it('never renders a late action for an old Run after the snapshot advances', () => {
    const next = makeApproval({ id: 'ap-2', runId: 'run-2' })
    const html = render([next])
    expect(html).not.toContain('data-approval-key="ap-1"')
    expect(html).not.toContain('data-run-id="run-1"')
    expect(html).toContain('data-run-id="run-2"')
  })

  it('does not call the decision transport during rendering', () => {
    const onDecide = vi.fn(async () => true)
    renderToStaticMarkup(createElement(ApprovalPanel, {
      pending: [makeApproval()], connected: true, level: 'acl', onDecide,
    }))
    expect(onDecide).not.toHaveBeenCalled()
  })
})
