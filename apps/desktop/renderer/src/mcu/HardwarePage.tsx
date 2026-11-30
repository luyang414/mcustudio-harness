import { useState, type ReactNode } from 'react'
import type { HardwarePageTab } from './model/hardware-page-model'
import styles from './HardwarePage.module.css'

const TABS: readonly { readonly id: HardwarePageTab; readonly label: string }[] = [
  { id: 'pins', label: '引脚' },
  { id: 'peripherals', label: '外设' },
  { id: 'clock', label: '时钟' },
]

export function HardwarePage({
  pin,
  peripheral,
  clock,
  actions,
  initialTab = 'pins',
  onTabChange,
}: {
  readonly pin: ReactNode
  readonly peripheral: ReactNode
  readonly clock: ReactNode
  readonly actions?: ReactNode
  readonly initialTab?: HardwarePageTab
  readonly onTabChange?: (tab: HardwarePageTab) => void
}) {
  const [active, setActive] = useState<HardwarePageTab>(initialTab)
  const content = active === 'pins' ? pin : active === 'peripherals' ? peripheral : clock
  return (
    <section className={styles.page} aria-label="硬件页面">
      <div className={styles.tabBar} role="tablist" aria-label="硬件视图">
        {TABS.map(tab => (
          <button
            key={tab.id}
            type="button"
            role="tab"
            id={`hardware-tab-${tab.id}`}
            aria-controls={`hardware-panel-${tab.id}`}
            aria-selected={tab.id === active}
            className={tab.id === active ? styles.tabActive : styles.tab}
            onClick={() => {
              setActive(tab.id)
              onTabChange?.(tab.id)
            }}
          >
            {tab.label}
          </button>
        ))}
        {actions === undefined ? null : <div className={styles.actions}>{actions}</div>}
      </div>
      <div
        className={styles.content}
        role="tabpanel"
        id={`hardware-panel-${active}`}
        aria-labelledby={`hardware-tab-${active}`}
      >
        {content}
      </div>
    </section>
  )
}
