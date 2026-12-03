import type { ReactNode } from 'react'
import css from './primitives.module.css'
import { cx } from './cx'

export interface DisclosureProps {
  summary: ReactNode
  className?: string | undefined
  open?: boolean
  children: ReactNode
}

/** Native details/summary disclosure styled with the shared secondary tier. */
export function Disclosure({ summary, className, open, children }: DisclosureProps) {
  return (
    <details className={cx(css.disclosure, className)} {...(open === undefined ? {} : { open })}>
      <summary className={css.disclosureSummary}>{summary}</summary>
      <div className={css.disclosureBody}>{children}</div>
    </details>
  )
}
