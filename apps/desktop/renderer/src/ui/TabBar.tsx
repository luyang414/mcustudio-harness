import type { ReactNode } from 'react'
import css from './primitives.module.css'
import { cx } from './cx'

export interface TabItem {
  id: string
  label: ReactNode
  icon?: ReactNode
}

export interface TabBarProps {
  items: readonly TabItem[]
  value: string
  onChange: (id: string) => void
  ariaLabel: string
  className?: string | undefined
  /** When set, tab buttons get `id={`${tabIdPrefix}${item.id}`}` for `aria-labelledby` wiring. */
  tabIdPrefix?: string
  /** When set, tabs get `aria-controls={`${panelIdPrefix}${item.id}`}` for the tabpanel. */
  panelIdPrefix?: string
}

/** Controlled tab strip with a hairline-underline selected state. */
export function TabBar({ items, value, onChange, ariaLabel, className, tabIdPrefix, panelIdPrefix }: TabBarProps) {
  return (
    <div role="tablist" aria-label={ariaLabel} className={cx(css.tabBar, className)}>
      {items.map(item => (
        <button
          key={item.id}
          type="button"
          role="tab"
          {...(tabIdPrefix === undefined ? {} : { id: `${tabIdPrefix}${item.id}` })}
          {...(panelIdPrefix === undefined ? {} : { 'aria-controls': `${panelIdPrefix}${item.id}` })}
          aria-selected={item.id === value}
          className={css.tab}
          onClick={() => onChange(item.id)}
        >
          {item.icon === undefined ? null : <span className={css.tabIcon} aria-hidden="true">{item.icon}</span>}
          {item.label}
        </button>
      ))}
    </div>
  )
}
