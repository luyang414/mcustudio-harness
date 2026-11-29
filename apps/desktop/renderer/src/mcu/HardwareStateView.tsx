import styles from './HardwareStateView.module.css'

export type HardwareStateKind = 'loading' | 'error' | 'empty' | 'stale' | 'health'

const DEFAULT_MESSAGE: Record<HardwareStateKind, string> = {
  loading: '正在读取知识包…',
  error: '读取硬件视图失败。',
  empty: '知识包没有返回可展示的数据。',
  stale: '知识绑定或 Host 已变化，请重新读取。',
  health: '知识包体检失败，已阻止渲染。',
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
      <header className={styles.header}>
        <h1>硬件</h1>
        {onRetry === undefined ? null : <button type="button" onClick={onRetry}>重新读取</button>}
      </header>
      <p className={styles[`state_${state}`]} role={state === 'error' || state === 'health' ? 'alert' : 'status'}>
        {text}
      </p>
      {gaps.length === 0 ? null : (
        <ul className={styles.gaps}>
          {gaps.map(gap => <li key={gap}>{gap}</li>)}
        </ul>
      )}
    </section>
  )
}
