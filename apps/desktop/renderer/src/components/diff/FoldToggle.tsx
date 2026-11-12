/**
 * Ported from DSH (deepseek-harness), MIT-licensed.
 * sourceCommit: fcc0ad462172522aaf5c93a7b2e01f6b9f0b0159
 * sourcePath: packages/client/ui-primitives/src/FoldToggle.tsx
 * targetPath: apps/desktop/renderer/src/components/diff/FoldToggle.tsx
 * Copyright (c) 2026 DeepSeek. Full license: THIRD_PARTY_NOTICES.md.
 * Local changes: provenance header only; labels are supplied by the local caller.
 */

export interface FoldToggleLabels {
  readonly collapseAria: string
  readonly expandAria: (hidden: number) => string
  readonly collapse: string
  readonly expand: (hidden: number) => string
}

export interface FoldToggleProps {
  readonly className: string | undefined
  readonly expanded: boolean
  readonly hidden: number
  readonly labels: FoldToggleLabels
  readonly onToggle: () => void
}

/**
 * Render the shared head-tail fold control with caller-owned localized copy.
 * @param props - Fold state, localized labels, and toggle callback.
 * @returns The accessible expand or collapse button.
 */
export function FoldToggle({
  className, expanded, hidden, labels, onToggle,
}: FoldToggleProps) {
  return (
    <button
      type="button"
      className={className}
      aria-expanded={expanded}
      aria-label={expanded ? labels.collapseAria : labels.expandAria(hidden)}
      onClick={onToggle}
      data-fold-toggle=""
    >
      {expanded ? labels.collapse : labels.expand(hidden)}
    </button>
  )
}
