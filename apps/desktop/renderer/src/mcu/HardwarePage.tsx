import { useState, type ReactNode } from 'react'
import type { HardwarePageTab } from './model/hardware-page-model'
import { TabBar } from '../ui'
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
  initialTab = 'pins',
  onTabChange,
}: {
  readonly pin: ReactNode
  readonly peripheral: ReactNode
  readonly clock: ReactNode
  readonly initialTab?: HardwarePageTab
  readonly onTabChange?: (tab: HardwarePageTab) => void
}) {
  const [active, setActive] = useState<HardwarePageTab>(initialTab)
  const content = active === 'pins' ? pin : active === 'peripherals' ? peripheral : clock
  return (
    <section className={styles.page} aria-label="硬件页面">
      <TabBar
        className={styles.tabBar}
        ariaLabel="硬件视图"
        value={active}
        onChange={id => {
          const tab = id as HardwarePageTab
          setActive(tab)
          onTabChange?.(tab)
        }}
        items={TABS}
        tabIdPrefix="hardware-tab-"
        panelIdPrefix="hardware-panel-"
      />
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
