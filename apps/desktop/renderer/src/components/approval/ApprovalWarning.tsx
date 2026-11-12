/**
 * Ported from DSH (deepseek-harness), MIT-licensed.
 * sourceCommit: fcc0ad462172522aaf5c93a7b2e01f6b9f0b0159
 * sourcePath: packages/client/ui-approval/src/client/ApprovalWarning.tsx
 * sourcePath: packages/client/ui-primitives/src/keyboard-composition.ts
 * targetPath: apps/desktop/renderer/src/components/approval/ApprovalWarning.tsx
 * Copyright (c) 2026 DeepSeek. Full license: THIRD_PARTY_NOTICES.md.
 * Local changes: local copy/labels instead of the slot contract; MenuSurface,
 * Tag, icon, pointer-grace and modal-layering helpers replaced by a plain
 * portal dialog. Kept: capture-phase Esc that ignores modifiers/IME/repeat,
 * focus return to the anchor, outside-pointer/focus dismissal and the
 * composition lifetime guard.
 */

import { useEffect, useId, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import type { ApprovalWarningContent } from './approval-warning'
import { createCompositionGuard } from './approval-keys'
import { handleWarningEscape } from './warning-keys'
import css from './ApprovalPanel.module.css'

export interface ApprovalWarningProps {
  readonly warning: ApprovalWarningContent
}

/** A nonmodal risk notice: Esc closes only this notice, never the approval card. */
export function ApprovalWarning({ warning }: ApprovalWarningProps) {
  const [open, setOpen] = useState(false)
  const [position, setPosition] = useState({ top: 12, left: 12 })
  const anchor = useRef<HTMLButtonElement>(null)
  const panel = useRef<HTMLDivElement>(null)
  const id = useId()
  const titleId = useId()

  const show = (): void => {
    const rect = anchor.current?.getBoundingClientRect()
    if (rect !== undefined) {
      setPosition({
        top: Math.max(12, Math.min(rect.bottom + 8, window.innerHeight - 24)),
        left: Math.max(12, Math.min(rect.left, window.innerWidth - 432)),
      })
    }
    setOpen(true)
  }

  useEffect(() => {
    if (!open) return
    panel.current?.focus()
    const composition = createCompositionGuard()
    const start = (): void => composition.start()
    const end = (): void => composition.end()
    const release = (): void => composition.release()
    const blur = (): void => {
      composition.blur()
      setOpen(false)
    }
    const dismiss = (event: KeyboardEvent): void => {
      handleWarningEscape(
        {
          key: event.key,
          repeat: event.repeat,
          defaultPrevented: event.defaultPrevented,
          ctrlKey: event.ctrlKey,
          altKey: event.altKey,
          metaKey: event.metaKey,
          shiftKey: event.shiftKey,
          compositionGuarded: composition.guards(event),
          preventDefault: () => event.preventDefault(),
          stopPropagation: () => event.stopPropagation(),
        },
        () => {
          anchor.current?.focus()
          setOpen(false)
        },
      )
    }
    const outside = (event: Event): void => {
      const target = event.target
      if (!(target instanceof Node)) return
      if (anchor.current?.contains(target) || panel.current?.contains(target)) return
      setOpen(false)
    }
    const visibility = (): void => {
      if (document.visibilityState === 'hidden') setOpen(false)
    }
    document.addEventListener('compositionstart', start, true)
    document.addEventListener('compositionend', end, true)
    document.addEventListener('keyup', release, true)
    document.addEventListener('keydown', dismiss, true)
    document.addEventListener('pointerdown', outside, true)
    document.addEventListener('focusin', outside)
    document.addEventListener('visibilitychange', visibility)
    window.addEventListener('blur', blur)
    return () => {
      document.removeEventListener('compositionstart', start, true)
      document.removeEventListener('compositionend', end, true)
      document.removeEventListener('keyup', release, true)
      document.removeEventListener('keydown', dismiss, true)
      document.removeEventListener('pointerdown', outside, true)
      document.removeEventListener('focusin', outside)
      document.removeEventListener('visibilitychange', visibility)
      window.removeEventListener('blur', blur)
    }
  }, [open])

  return (
    <>
      <button
        ref={anchor}
        type="button"
        className={css.warningTrigger}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        onClick={show}
        onFocus={(event) => {
          if (event.currentTarget.matches(':focus-visible')) show()
        }}
        data-approval-warning-trigger=""
      >
        {warning.label}
      </button>
      {open && createPortal(
        <div
          ref={panel}
          id={id}
          role="dialog"
          aria-labelledby={titleId}
          tabIndex={-1}
          className={css.warningPopover}
          style={{ top: position.top, left: position.left }}
          data-approval-warning-panel=""
        >
          <h3 id={titleId} className={css.warningTitle}>{warning.title}</h3>
          {warning.detail.split('\n\n').map((paragraph) => <p key={paragraph}>{paragraph}</p>)}
        </div>,
        document.body,
      )}
    </>
  )
}
