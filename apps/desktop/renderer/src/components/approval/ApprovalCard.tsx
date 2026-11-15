/**
 * Ported from DSH (deepseek-harness), MIT-licensed.
 * sourceCommit: fcc0ad462172522aaf5c93a7b2e01f6b9f0b0159
 * sourcePath: packages/client/ui-approval/src/client/ApprovalCard.tsx
 * targetPath: apps/desktop/renderer/src/components/approval/ApprovalCard.tsx
 * Copyright (c) 2026 DeepSeek. Full license: THIRD_PARTY_NOTICES.md.
 * Local changes: local `ApprovalView` + Chinese copy replace the slot contract,
 * `t()` and Button/StateDot; the frozen diff is rendered by the local DiffBlock.
 * Kept: keyed reset per request, focus-scoped Enter/Esc, IME/composition and
 * repeat guards, single in-flight decision, busy state and failure re-arm.
 */

import { useEffect, useRef, useState, type KeyboardEvent } from 'react'
import type { ApprovalView } from '@agent-desktop/desktop-protocol'
import { DiffBlock } from '../diff/DiffBlock'
import type { ApprovalWarningContent } from './approval-warning'
import { ApprovalWarning } from './ApprovalWarning'
import { handleApprovalKey } from './approval-keys'
import { createDecisionGate, type DecisionGate } from './decision-gate'
import css from './ApprovalPanel.module.css'

export type ApprovalDecisionValue = 'approved' | 'denied'

export interface ApprovalCardProps {
  readonly item: ApprovalView
  readonly disabled: boolean
  readonly warning?: ApprovalWarningContent | undefined
  /** Late/expired decisions resolve false; the card then waits for Host convergence. */
  readonly onDecide: (item: ApprovalView, decision: ApprovalDecisionValue) => Promise<boolean>
}

function headline(item: ApprovalView): string {
  if (item.external !== null) return `外部调用待批准：${item.external.tool}`
  if (item.command !== null) return `命令执行待批准：${item.command}`
  if (item.diff !== '') return '文件修改待批准'
  return '操作待批准'
}

export function ApprovalCard({ item, disabled, warning, onDecide }: ApprovalCardProps) {
  const [busy, setBusy] = useState(false)
  const canAnswer = useRef(!disabled)
  canAnswer.current = !disabled
  const gate = useRef<DecisionGate | null>(null)
  if (gate.current === null) {
    gate.current = createDecisionGate({
      canAnswer: () => canAnswer.current,
      onBusyChange: setBusy,
    })
  }
  const active = useRef(true)
  const composing = useRef(false)
  const compositionEnded = useRef(false)

  useEffect(() => {
    active.current = true
    gate.current?.activate()
    return () => {
      active.current = false
      gate.current?.dispose()
    }
  }, [])

  const answer = (decision: ApprovalDecisionValue): void => {
    gate.current?.submit(() => onDecide(item, decision))
  }

  const keydown = (event: KeyboardEvent<HTMLDivElement>): void => {
    // oxlint-disable-next-line typescript/no-deprecated -- 229 covers engines without isComposing.
    const keyCode = event.keyCode
    handleApprovalKey(
      {
        key: event.key,
        repeat: event.repeat,
        ctrlKey: event.ctrlKey,
        metaKey: event.metaKey,
        altKey: event.altKey,
        shiftKey: event.shiftKey,
        defaultPrevented: event.defaultPrevented,
        isComposing: event.nativeEvent.isComposing,
        keyCode,
        composing: composing.current,
        compositionEnded: compositionEnded.current,
        target: event.target as Element,
        currentTarget: event.currentTarget,
        activeElement: document.activeElement,
        preventDefault: () => event.preventDefault(),
        stopPropagation: () => event.stopPropagation(),
      },
      (decision) => {
        if (active.current) answer(decision === 'allow' ? 'approved' : 'denied')
      },
    )
  }

  const command = item.command === null ? '' : [item.command, ...item.args].join(' ')

  return (
    <div
      className={css.root}
      data-approval-key={item.id}
      data-run-id={item.runId}
      aria-busy={busy}
      onKeyDown={keydown}
      onKeyUpCapture={() => { compositionEnded.current = false }}
      onCompositionStartCapture={() => { composing.current = true }}
      onCompositionEndCapture={() => { composing.current = false; compositionEnded.current = true }}
    >
      <div className={css.card}>
        <div className={css.strip}>等待审批 · Run {item.runId}</div>
        <div
          className={css.body}
          data-approval-body=""
          data-approval-scroll=""
          tabIndex={0}
          role="group"
          aria-label="审批详情"
        >
          <div className={css.heading}>
            <div className={css.headline}>{headline(item)}</div>
            {warning === undefined ? null : <ApprovalWarning warning={warning} />}
          </div>
          <p className={css.description}>
            工具 {item.toolName} · 审批 {item.id} · 路径 {item.paths.join('、') || '（无文件）'} · 过期{' '}
            {new Date(item.expiresAt).toLocaleTimeString()}
          </p>
          {command === '' ? null : <code className={css.command}>{command}</code>}
          {item.background === true ? <p className={css.description}>后台任务：命令返回后继续运行；使用 job_output 查看输出，job_kill 停止。</p> : null}
          {item.cwd === undefined ? null : <p className={css.description}>工作目录：{item.cwd}</p>}
          {item.external === null ? null : (
            <code className={css.command}>{item.external.server}/{item.external.tool}</code>
          )}
          {item.diff === '' ? (
            <p className={css.description}>（本次操作无文件差异）</p>
          ) : (
            <DiffBlock diff={item.diff} diffHash={item.diffHash} />
          )}
          <p className={css.description}>冻结差异哈希：{item.diffHash}</p>
        </div>
        <div className={css.actionRow}>
          <button
            type="button"
            className={css.reject}
            disabled={disabled || busy}
            data-decision="denied"
            onClick={() => answer('denied')}
          >
            拒绝
          </button>
          <button
            type="button"
            disabled={disabled || busy}
            data-decision="approved"
            onClick={() => answer('approved')}
          >
            批准
          </button>
          <span className={css.description}>{busy ? '等待提交结果…' : ''}</span>
        </div>
      </div>
    </div>
  )
}
