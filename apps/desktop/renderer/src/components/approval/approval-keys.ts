/**
 * Ported from DSH (deepseek-harness), MIT-licensed.
 * sourceCommit: fcc0ad462172522aaf5c93a7b2e01f6b9f0b0159
 * sourcePath: packages/client/ui-approval/src/client/ApprovalCard.tsx
 * sourcePath: packages/client/ui-primitives/src/keyboard-composition.ts
 * targetPath: apps/desktop/renderer/src/components/approval/approval-keys.ts
 * Copyright (c) 2026 DeepSeek. Full license: THIRD_PARTY_NOTICES.md.
 * Local changes: keydown guards extracted into a DOM-shaped pure function so the
 * focus/IME/repeat semantics can be exercised without a browser; the component
 * still performs preventDefault/stopPropagation exactly where the source did.
 */

/** Structural subset of `Element` used by the source's `closest`/`contains` checks. */
export interface ApprovalKeyTarget {
  closest(selectors: string): unknown | null
  contains(other: unknown | null): boolean
}

export interface ApprovalKeyEventLike {
  readonly key: string
  readonly repeat: boolean
  readonly ctrlKey: boolean
  readonly metaKey: boolean
  readonly altKey: boolean
  readonly shiftKey: boolean
  readonly defaultPrevented: boolean
  /** `event.nativeEvent.isComposing` in the React source. */
  readonly isComposing: boolean
  /** 229 is the IME fallback for engines without `isComposing`. */
  readonly keyCode: number
  /** Set by compositionstart capture, cleared by compositionend capture. */
  readonly composing: boolean
  /** Set by compositionend capture, cleared by the next keyup capture. */
  readonly compositionEnded: boolean
  readonly target: ApprovalKeyTarget
  readonly currentTarget: ApprovalKeyTarget
  readonly activeElement: ApprovalKeyTarget | null
}

export type ApprovalDecision = 'allow' | 'reject'

export interface ApprovalKeyOutcome {
  /** Whether the card must preventDefault + stopPropagation (even for a guarded key). */
  readonly consume: boolean
  readonly decision: ApprovalDecision | null
}

export const TEXT_INPUT_SELECTOR =
  'input, textarea, select, [contenteditable="true"], [contenteditable=""]'
export const INTERACTIVE_SELECTOR = 'button, a[href], [role="button"]'

const NONE: ApprovalKeyOutcome = { consume: false, decision: null }

/**
 * Decide what one key press means for the approval card.
 * Mirrors the source order: scope and input guards, key filter, interactive-target
 * filter, modifier filter, then IME/repeat guards after the event is consumed.
 */
export function readApprovalKey(event: ApprovalKeyEventLike): ApprovalKeyOutcome {
  if (
    event.defaultPrevented ||
    !event.currentTarget.contains(event.activeElement) ||
    event.target.closest(TEXT_INPUT_SELECTOR) !== null
  ) {
    return NONE
  }
  if (event.key !== 'Enter' && event.key !== 'Escape') return NONE
  if (event.key === 'Enter' && event.target.closest(INTERACTIVE_SELECTOR) !== null) return NONE
  if (event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return NONE
  if (
    event.repeat ||
    event.composing ||
    event.compositionEnded ||
    event.isComposing ||
    event.keyCode === 229
  ) {
    return { consume: true, decision: null }
  }
  return { consume: true, decision: event.key === 'Enter' ? 'allow' : 'reject' }
}

export interface ApprovalKeyHandlerEvent extends ApprovalKeyEventLike {
  preventDefault(): void
  stopPropagation(): void
}

/**
 * The card's `onKeyDown` wiring: consume the scoped key before the IME guards,
 * then decide. Exported so the wiring itself (not just the guard) is testable.
 */
export function handleApprovalKey(
  event: ApprovalKeyHandlerEvent,
  decide: (decision: ApprovalDecision) => void,
): ApprovalKeyOutcome {
  const outcome = readApprovalKey(event)
  if (outcome.consume) {
    event.preventDefault()
    event.stopPropagation()
  }
  if (outcome.decision !== null) decide(outcome.decision)
  return outcome
}

export interface CompositionKeyEventLike {
  readonly isComposing: boolean
  readonly keyCode: number
}

/**
 * Composition lifetime guard, matching `observeComposition(document)`:
 * guards the closing keydown until its keyup, and clears on window blur.
 */
export function createCompositionGuard(): {
  start(): void
  end(): void
  release(): void
  blur(): void
  guards(event: CompositionKeyEventLike): boolean
} {
  let composing = false
  let ended = false
  return {
    start: () => {
      composing = true
    },
    end: () => {
      composing = false
      ended = true
    },
    release: () => {
      ended = false
    },
    blur: () => {
      composing = false
      ended = false
    },
    guards: (event) => {
      const guarded = composing || ended || event.isComposing || event.keyCode === 229
      ended = false
      return guarded
    },
  }
}
