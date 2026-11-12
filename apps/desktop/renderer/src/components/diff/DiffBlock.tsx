/**
 * Ported from DSH (deepseek-harness), MIT-licensed.
 * sourceCommit: fcc0ad462172522aaf5c93a7b2e01f6b9f0b0159
 * sourcePath: packages/client/ui-primitives/src/DiffBlock.tsx
 * targetPath: apps/desktop/renderer/src/components/diff/DiffBlock.tsx
 * Copyright (c) 2026 DeepSeek. Full license: THIRD_PARTY_NOTICES.md.
 * Local changes: `structuredPatch`/`languageForPath`/`CodeToolbar`/shiki are not
 * ported (D-4). The input is the Host's frozen unified diff: rows keep their
 * original bytes, copy restores the same text, and only head/tail folding,
 * totals, wrap toggle and horizontal scrolling remain.
 */

import { useCallback, useMemo, useState } from 'react'
import clsx from 'clsx'
import cardCss from '../../styles/vendor/primitives/CodeCard.module.css'
import diffCss from '../../styles/vendor/primitives/DiffBlock.module.css'
import local from './DiffLocal.module.css'
import { FoldToggle, type FoldToggleLabels } from './FoldToggle'
import { writeClipboard } from './clipboard'
import {
  DEFAULT_DIFF_MAX_LINES,
  diffTotals,
  foldRows,
  parseFrozenDiff,
  rowsToFrozenText,
  type DiffRow,
  type DiffRowKind,
} from './diff-rows'

export interface DiffBlockLabels extends FoldToggleLabels {
  readonly copy: string
  readonly copied: string
  readonly wrap: string
  readonly unwrap: string
  readonly totals: (added: number, removed: number) => string
  readonly hashLabel: string
}

export const DEFAULT_DIFF_LABELS: DiffBlockLabels = {
  copy: '复制差异',
  copied: '已复制',
  wrap: '自动换行',
  unwrap: '横向滚动',
  totals: (added, removed) => `+${added} / -${removed}`,
  hashLabel: '冻结哈希：',
  collapseAria: '收起中间未显示的行',
  expandAria: (hidden) => `展开中间 ${hidden} 行`,
  collapse: '收起',
  expand: (hidden) => `展开中间 ${hidden} 行`,
}

export interface DiffBlockProps {
  /** Frozen unified diff from the Proposal; never recomputed in the renderer. */
  readonly diff: string
  readonly diffHash?: string | undefined
  readonly maxLines?: number | undefined
  readonly labels?: DiffBlockLabels
  readonly className?: string | undefined
}

const ROW_CLASS: Record<DiffRowKind, string | undefined> = {
  add: local.add,
  del: local.del,
  context: local.context,
  path: local.path,
  hunk: local.hunk,
  meta: local.meta,
  gap: local.gap,
}

function DiffRowLine({ row, index }: { row: DiffRow; index: number }) {
  return (
    <div
      className={clsx(diffCss.line, ROW_CLASS[row.kind])}
      data-diff-kind={row.kind}
      data-diff-line={index}
    >
      {row.text}
    </div>
  )
}

/** Render the frozen file diff with fold, copy and long-line horizontal scrolling. */
export function DiffBlock({
  diff,
  diffHash,
  maxLines = DEFAULT_DIFF_MAX_LINES,
  labels = DEFAULT_DIFF_LABELS,
  className,
}: DiffBlockProps) {
  const parsed = useMemo(() => parseFrozenDiff(diff), [diff])
  const [expanded, setExpanded] = useState(false)
  const [copied, setCopied] = useState(false)
  const [wrapped, setWrapped] = useState(false)
  const folded = useMemo(
    () => foldRows(parsed.rows, maxLines, expanded),
    [parsed.rows, maxLines, expanded],
  )
  const totals = useMemo(() => diffTotals(parsed.rows), [parsed.rows])

  const onCopy = useCallback(() => {
    if (copied) return
    void writeClipboard(rowsToFrozenText(parsed)).then((ok) => {
      if (!ok) return
      setCopied(true)
      window.setTimeout(() => setCopied(false), 1000)
    })
  }, [copied, parsed])

  const onToggle = useCallback(() => setExpanded((value) => !value), [])

  if (parsed.rows.length === 0) return null

  return (
    <div
      className={clsx(cardCss.card, diffCss.block, className)}
      data-diff=""
      data-code-wrap={wrapped}
      data-frozen-hash={diffHash ?? ''}
    >
      <div className={local.toolbar}>
        <span className={local.totals}>{labels.totals(totals.added, totals.removed)}</span>
        <button type="button" className={local.toolbarButton} onClick={onCopy} data-diff-copy="">
          {copied ? labels.copied : labels.copy}
        </button>
        <button
          type="button"
          className={local.toolbarButton}
          aria-pressed={wrapped}
          onClick={() => setWrapped((value) => !value)}
          data-diff-wrap=""
        >
          {wrapped ? labels.unwrap : labels.wrap}
        </button>
        {diffHash === undefined ? null : (
          <span className={clsx(local.hash, local.totals)}>{labels.hashLabel}{diffHash}</span>
        )}
      </div>
      <div className={diffCss.body} data-diff-body="">
        {folded.head.map((row, index) => <DiffRowLine key={`h-${index}`} row={row} index={index} />)}
        {folded.hidden > 0 && (
          <FoldToggle
            className={diffCss.expand}
            expanded={expanded}
            hidden={folded.hidden}
            labels={labels}
            onToggle={onToggle}
          />
        )}
        {folded.tail.map((row, index) => (
          <DiffRowLine key={`t-${index}`} row={row} index={folded.head.length + folded.hidden + index} />
        ))}
      </div>
    </div>
  )
}
