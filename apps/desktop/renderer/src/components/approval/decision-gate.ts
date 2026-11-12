/**
 * Ported from DSH (deepseek-harness), MIT-licensed.
 * sourceCommit: fcc0ad462172522aaf5c93a7b2e01f6b9f0b0159
 * sourcePath: packages/client/ui-approval/src/client/ApprovalCard.tsx (answer closure)
 * targetPath: apps/desktop/renderer/src/components/approval/decision-gate.ts
 * Copyright (c) 2026 DeepSeek. Full license: THIRD_PARTY_NOTICES.md.
 * Local changes: extracted from the component's `waiting`/`active` refs; a
 * resolved `false` (expired or duplicate decision) now also re-arms the card,
 * because the Host rejects late decisions instead of throwing.
 */

export interface DecisionGateOptions {
  readonly canAnswer: () => boolean
  readonly onBusyChange?: (busy: boolean) => void
}

export interface DecisionGate {
  /** Returns false when a decision is already in flight or answering is disabled. */
  submit(send: () => Promise<boolean>): boolean
  /** Re-arm after a StrictMode remount; the source component did this in useEffect. */
  activate(): void
  dispose(): void
  isBusy(): boolean
}

/** One in-flight decision per request; failure re-arms, success waits for Host convergence. */
export function createDecisionGate(options: DecisionGateOptions): DecisionGate {
  let waiting = false
  let active = true
  const restore = (): void => {
    if (!active || !options.canAnswer()) return
    waiting = false
    options.onBusyChange?.(false)
  }
  return {
    submit: (send) => {
      if (waiting || !active || !options.canAnswer()) return false
      waiting = true
      options.onBusyChange?.(true)
      try {
        void Promise.resolve(send())
          .then((accepted) => {
            if (accepted || !active) return
            restore()
          })
          .catch(() => restore())
      } catch {
        restore()
      }
      return true
    },
    activate: () => {
      active = true
    },
    dispose: () => {
      active = false
    },
    isBusy: () => waiting,
  }
}
