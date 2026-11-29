import type { HardwareClockModel, HardwareClockPathModel } from './model/hardware-page-model'
import styles from './ClockView.module.css'

export function formatFrequency(value: number | null): string {
  if (value === null || !Number.isFinite(value)) return '未知'
  const absolute = Math.abs(value)
  if (absolute >= 1_000_000) return `${(value / 1_000_000).toFixed(2)} MHz`
  if (absolute >= 1_000) return `${(value / 1_000).toFixed(2)} kHz`
  return `${String(value)} Hz`
}

export function clockPathText(path: HardwareClockPathModel): string {
  return path.consumerPath.join(' → ')
}

export function isActivePathComplete(path: HardwareClockPathModel): boolean {
  return path.activePath !== null && path.activePath.length > 0
}

function ClockPathCard({
  path,
  formulas,
}: {
  readonly path: HardwareClockPathModel
  readonly formulas: Readonly<Record<string, string>>
}) {
  const active = isActivePathComplete(path)
  const activeNodes = new Set(path.activePath ?? [])
  return (
    <article className={styles.card} aria-label={`${path.instance} 时钟路径`} data-instance={path.instance}>
      <header className={styles.cardHeader}>
        <div>
          <h2>{path.instance}</h2>
          <p>{clockPathText(path)}</p>
        </div>
        <span className={`${styles.status} ${active ? styles.statusActive : styles.statusUnknown}`}>
          {active ? '活动路径已确认' : '上游未确定'}
        </span>
      </header>

      <ol className={styles.chain} aria-label={`${path.instance} consumerPath`}>
        {path.consumerPath.map(node => (
          <li key={node} className={`${styles.node} ${activeNodes.has(node) ? styles.nodeActive : ''}`}>
            <span className={styles.nodeName}>{node}</span>
            {formulas[node] === undefined ? null : <small>{formulas[node]}</small>}
          </li>
        ))}
      </ol>

      <dl className={styles.values}>
        {Object.entries(path.values).map(([name, value]) => (
          <div key={name} className={styles.valueRow}>
            <dt>{name}</dt>
            <dd>{formatFrequency(value)}</dd>
          </div>
        ))}
      </dl>
    </article>
  )
}

export function ClockView({ model }: { readonly model: HardwareClockModel }) {
  return (
    <section className={styles.page} aria-label="时钟视图">
      <header className={styles.header}>
        <div>
          <h1>时钟</h1>
          <p className={styles.subtitle}>{model.device.part} · {model.device.package} · {model.pack.skillId}@{model.pack.version}</p>
        </div>
        <span className={styles.count}>{model.paths.length} 条 consumerPath</span>
      </header>

      {model.paths.length === 0 ? (
        <p className={styles.empty} role="status">知识包没有返回可展示的时钟 consumerPath。</p>
      ) : (
        <div className={styles.cards}>
          {model.paths.map(path => <ClockPathCard key={path.instance} path={path} formulas={model.formulas} />)}
        </div>
      )}
    </section>
  )
}
