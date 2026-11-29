import { useMemo, useState } from 'react'
import type {
  HardwareParameterModel,
  HardwarePeripheralInstanceModel,
  HardwarePeripheralModel,
} from './model/hardware-page-model'
import styles from './PeripheralView.module.css'

const SOURCE_LABELS: Record<HardwareParameterModel['valueSource'], string> = {
  template: '模板初值',
  override: '实例覆盖',
  project: '工程值',
  unknown: '未知',
}

export function parameterSourceLabel(source: HardwareParameterModel['valueSource']): string {
  return SOURCE_LABELS[source]
}

export function parameterValueText(parameter: HardwareParameterModel): string {
  const value = parameter.effectiveValue
  if (value === null || value === undefined) return '—'
  if (typeof value === 'boolean') return value ? '是' : '否'
  if (typeof value === 'string') {
    if (value === '') return '（空）'
    const option = parameter.options?.find(item => item.value === value)
    return option?.label ?? value
  }
  if (typeof value === 'number') return parameter.unit === undefined ? String(value) : `${String(value)} ${parameter.unit}`
  if (Array.isArray(value)) return value.map(item => String(item)).join('、')
  if (typeof value === 'object') return JSON.stringify(value)
  return String(value)
}

export function visibleParameters(module: HardwarePeripheralInstanceModel['modules'][number]): readonly HardwareParameterModel[] {
  return module.parameters.filter(parameter => parameter.removed !== true)
}

export function groupInstances(instances: readonly HardwarePeripheralInstanceModel[]): readonly {
  readonly ipType: string
  readonly items: readonly HardwarePeripheralInstanceModel[]
}[] {
  const groups = new Map<string, HardwarePeripheralInstanceModel[]>()
  for (const instance of instances) {
    const group = groups.get(instance.ipType)
    if (group === undefined) groups.set(instance.ipType, [instance])
    else group.push(instance)
  }
  return [...groups.entries()].map(([ipType, items]) => ({ ipType, items }))
}

export function PeripheralView({
  model,
  initialInstance,
}: {
  readonly model: HardwarePeripheralModel
  readonly initialInstance?: string
}) {
  const groups = useMemo(() => groupInstances(model.instances), [model.instances])
  const [selectedName, setSelectedName] = useState<string | undefined>(
    () => initialInstance ?? model.instances[0]?.name,
  )
  const selected = model.instances.find(instance => instance.name === selectedName) ?? model.instances[0]

  if (selected === undefined) {
    return (
      <section className={styles.page} aria-label="外设视图">
        <header className={styles.header}>
          <div>
            <h1>外设</h1>
            <p className={styles.subtitle}>{model.device.part} · {model.device.package}</p>
          </div>
        </header>
        <p className={styles.empty} role="status">知识包没有返回可展示的外设实例。</p>
      </section>
    )
  }

  return (
    <section className={styles.page} aria-label="外设视图">
      <header className={styles.header}>
        <div>
          <h1>外设</h1>
          <p className={styles.subtitle}>{model.device.part} · {model.device.package} · {model.pack.skillId}@{model.pack.version}</p>
        </div>
        <span className={styles.count}>{model.instances.length} 个实例</span>
      </header>

      <div className={styles.layout}>
        <aside className={styles.list} aria-label="外设实例">
          {groups.map(group => (
            <section key={group.ipType} className={styles.group}>
              <h2 className={styles.groupTitle}>{group.ipType}</h2>
              {group.items.map(instance => (
                <button
                  key={instance.name}
                  type="button"
                  className={`${styles.instance} ${instance.name === selected.name ? styles.instanceActive : ''}`}
                  aria-pressed={instance.name === selected.name}
                  onClick={() => setSelectedName(instance.name)}
                >
                  <span>{instance.name}</span>
                  <small>{instance.profile}</small>
                </button>
              ))}
            </section>
          ))}
        </aside>

        <article className={styles.detail} aria-label={`${selected.name} 参数`}>
          <header className={styles.detailHeader}>
            <div>
              <h2>{selected.name}</h2>
              <p>{selected.ipType} · {selected.profile}</p>
            </div>
            <span className={styles.chip}>RCC · {selected.rccSource}</span>
          </header>

          {selected.modules.map(module => {
            const parameters = visibleParameters(module)
            return (
              <section key={module.key} className={styles.module}>
                <h3>{module.label}</h3>
                {parameters.length === 0 ? (
                  <p className={styles.empty}>无可见参数</p>
                ) : (
                  <table className={styles.parameterTable}>
                    <thead>
                      <tr>
                        <th scope="col">参数</th>
                        <th scope="col">生效值</th>
                        <th scope="col">来源</th>
                      </tr>
                    </thead>
                    <tbody>
                      {parameters.map(parameter => (
                        <tr key={parameter.key}>
                          <th scope="row">
                            <span>{parameter.label}</span>
                            <small>{parameter.key}</small>
                          </th>
                          <td>{parameterValueText(parameter)}</td>
                          <td>
                            <span className={styles.source} data-source={parameter.valueSource}>
                              {parameterSourceLabel(parameter.valueSource)}
                            </span>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}
              </section>
            )
          })}
        </article>
      </div>
    </section>
  )
}
