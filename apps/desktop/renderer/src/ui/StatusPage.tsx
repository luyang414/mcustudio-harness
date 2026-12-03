import type { ReactNode } from 'react'
import css from './primitives.module.css'
import { cx } from './cx'
import { Button } from './Button'

/** The four first-party status states share one layout. */
export type StatusKind = 'loading' | 'error' | 'empty' | 'blocked'

export interface StatusAction {
  label: string
  onClick: () => void
  disabled?: boolean
}

export interface StatusPageProps {
  kind: StatusKind
  title: ReactNode
  description?: ReactNode
  action?: StatusAction
  secondaryAction?: StatusAction
  className?: string | undefined
  /** Extra detail shown under the description, e.g. a list of gaps. */
  children?: ReactNode
}

/** Consistent loading / error / empty / blocked page with next-step actions. */
export function StatusPage({ kind, title, description, action, secondaryAction, className, children }: StatusPageProps) {
  return (
    <section className={cx(css.statusPage, className)} data-status={kind} aria-live={kind === 'loading' ? 'polite' : undefined}>
      <p className={css.statusTitle}>{title}</p>
      {description === undefined ? null : (
        <p className={css.statusDesc} role={kind === 'error' ? 'alert' : kind === 'loading' ? 'status' : undefined}>{description}</p>
      )}
      {children}
      {action === undefined && secondaryAction === undefined ? null : (
        <div className={css.statusActions}>
          {action === undefined ? null : (
            <Button variant={kind === 'error' ? 'default' : 'primary'} disabled={action.disabled ?? false} onClick={action.onClick}>{action.label}</Button>
          )}
          {secondaryAction === undefined ? null : (
            <Button variant="ghost" disabled={secondaryAction.disabled ?? false} onClick={secondaryAction.onClick}>{secondaryAction.label}</Button>
          )}
        </div>
      )}
    </section>
  )
}

export interface EmptyStateProps {
  title: ReactNode
  description?: ReactNode
  action?: StatusAction
  className?: string | undefined
}

/** Empty-state shortcut over {@link StatusPage}. */
export function EmptyState({ title, description, action, className }: EmptyStateProps) {
  return (
    <StatusPage
      kind="empty"
      title={title}
      {...(description === undefined ? {} : { description })}
      {...(action === undefined ? {} : { action })}
      {...(className === undefined ? {} : { className })}
    />
  )
}
