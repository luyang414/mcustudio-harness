/**
 * Ported from DSH (deepseek-harness), MIT-licensed.
 * sourceCommit: fcc0ad462172522aaf5c93a7b2e01f6b9f0b0159
 * sourcePath: packages/client/ui-approval/src/client/ApprovalWarning.tsx
 * targetPath: apps/desktop/renderer/src/components/approval/warning-keys.ts
 * Copyright (c) 2026 DeepSeek. Full license: THIRD_PARTY_NOTICES.md.
 * Local changes: the capture-phase dismiss handler is a pure function; modal
 * layering and pointer-grace helpers are not ported (no modal layer in batch 1).
 */

export interface WarningKeyEventLike {
  readonly key: string
  readonly repeat: boolean
  readonly defaultPrevented: boolean
  readonly ctrlKey: boolean
  readonly altKey: boolean
  readonly metaKey: boolean
  readonly shiftKey: boolean
  readonly compositionGuarded: boolean
  readonly behindModal?: boolean
}

export interface WarningEscapeOutcome {
  /** Capture-phase Esc: preventDefault + stopPropagation so the card never sees it. */
  readonly consume: boolean
  readonly dismiss: boolean
}

export interface WarningKeyHandlerEvent extends WarningKeyEventLike {
  preventDefault(): void
  stopPropagation(): void
}

/** Capture-phase wiring: a consumed Esc must not reach the approval card. */
export function handleWarningEscape(
  event: WarningKeyHandlerEvent,
  close: () => void,
): WarningEscapeOutcome {
  const outcome = readWarningEscape(event)
  if (outcome.consume) {
    event.preventDefault()
    event.stopPropagation()
  }
  if (outcome.dismiss) close()
  return outcome
}

const NONE: WarningEscapeOutcome = { consume: false, dismiss: false }

/**
 * Esc inside an open risk notice closes only the notice. The card's own Esc
 * handler must not run, so a consumed event is swallowed at capture phase.
 */
export function readWarningEscape(event: WarningKeyEventLike): WarningEscapeOutcome {
  if (
    event.compositionGuarded ||
    event.behindModal === true ||
    event.defaultPrevented ||
    event.ctrlKey ||
    event.altKey ||
    event.metaKey ||
    event.shiftKey ||
    event.key !== 'Escape'
  ) {
    return NONE
  }
  return { consume: true, dismiss: !event.repeat }
}
