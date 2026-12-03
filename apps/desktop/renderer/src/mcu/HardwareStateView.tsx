import { StatusPage, type StatusKind } from '../ui'
import styles from './HardwareStateView.module.css'

export type HardwareStateKind = 'loading' | 'error' | 'empty' | 'stale' | 'health'

const DEFAULT_MESSAGE: Record<HardwareStateKind, string> = {
  loading: '正在读取知识包…',
  error: '读取硬件视图失败。',
  empty: '知识包没有返回可展示的数据。',
  stale: '知识绑定或 Host 已变化，请重新读取。',
  health: '知识包体检失败，已阻止渲染。',
}

const STATE_TITLE: Record<HardwareStateKind, string> = {
  loading: '正在读取',
  error: '读取失败',
  empty: '没有可展示的数据',
  stale: '资料已过期',
  health: '知识包不可用',
}

/** Map hardware states onto the shared status-page kinds. */
const STATUS_KIND: Record<HardwareStateKind, StatusKind> = {
  loading: 'loading',
  error: 'error',
  empty: 'empty',
  stale: 'blocked',
  health: 'error',
}

export function HardwareStateView({
  state,
  message,
  gaps = [],
  onRetry,
}: {
  readonly state: HardwareStateKind
  readonly message?: string
  readonly gaps?: readonly string[]
  readonly onRetry?: () => void
}) {
  const text = message === undefined || message === '' ? DEFAULT_MESSAGE[state] : message
  return (
    <section className={styles.page} aria-label="硬件状态">
      <StatusPage
        kind={STATUS_KIND[state]}
        title={STATE_TITLE[state]}
        description={text}
        {...(onRetry === undefined ? {} : { action: { label: '重新读取', onClick: onRetry } })}
      >
        {gaps.length === 0 ? null : (
          <ul className={styles.gaps}>
            {gaps.map(gap => <li key={gap}>{gap}</li>)}
          </ul>
        )}
      </StatusPage>
    </section>
  )
}
