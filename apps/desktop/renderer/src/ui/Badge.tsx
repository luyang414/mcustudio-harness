import type { ReactNode } from 'react'
import css from './primitives.module.css'
import { cx } from './cx'

/** Semantic tone of a badge; color carries state only. */
export type BadgeTone = 'neutral' | 'success' | 'warning' | 'danger' | 'info'

export interface BadgeProps {
  tone?: BadgeTone
  className?: string | undefined
  children: ReactNode
}

/** Small status pill. */
export function Badge({ tone = 'neutral', className, children }: BadgeProps) {
  return <span className={cx(css.badge, css[`badge-${tone}`], className)}>{children}</span>
}
