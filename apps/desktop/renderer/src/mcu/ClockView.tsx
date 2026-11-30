import { Fragment } from 'react'
import type { HardwareClockModel, HardwareClockNodeModel } from './model/hardware-page-model'
import styles from './ClockView.module.css'

export function formatFrequency(value: number | null): string {
  if (value === null || !Number.isFinite(value)) return '未知'
  const absolute = Math.abs(value)
  if (absolute >= 1_000_000) return `${(value / 1_000_000).toFixed(2)} MHz`
  if (absolute >= 1_000) return `${(value / 1_000).toFixed(2)} kHz`
  return `${String(value)} Hz`
}

export function clockPathText(path: HardwareClockModel['paths'][number]): string {
  return path.consumerPath.join(' → ')
}

export function isActivePathComplete(path: HardwareClockModel['paths'][number]): boolean {
  return path.activePath !== null && path.activePath.length > 0
}

type ClockNodes = ReadonlyMap<string, HardwareClockNodeModel>

function traceInputs(byId: ClockNodes, id: string, stop?: string): HardwareClockNodeModel[] {
  const path: HardwareClockNodeModel[] = []
  const seen = new Set<string>()
  let node = byId.get(id)
  while (node !== undefined && node.id !== stop && !seen.has(node.id)) {
    seen.add(node.id)
    path.push(node)
    node = node.inid === undefined ? undefined : byId.get(node.inid)
  }
  return path.reverse()
}

function inferTrunkId(byId: ClockNodes, paths: HardwareClockModel['paths']): string | undefined {
  const consumers = new Set<string>()
  for (const path of paths) {
    const id = path.consumerPath.at(-1)
    if (id !== undefined && byId.has(id)) consumers.add(id)
  }
  const inputs = new Set([...byId.values()].map(node => node.inid))
  const endpoints = consumers.size > 0
    ? consumers
    : [...byId.values()].filter(node => node.kind === 'output' && !inputs.has(node.id)).map(node => node.id)
  const candidates = new Map<string, { depth: number; count: number }>()
  for (const id of endpoints) {
    const chain = traceInputs(byId, id)
    if (consumers.has(id) && chain.length > 1) chain.pop()
    for (const [depth, node] of chain.entries()) {
      const previous = candidates.get(node.id)
      candidates.set(node.id, { depth, count: (previous?.count ?? 0) + 1 })
    }
  }
  return [...candidates].sort(([, a], [, b]) => b.count - a.count || b.depth - a.depth)[0]?.[0]
}

function localBranches(nodes: readonly HardwareClockNodeModel[]) {
  const pending = new Set(nodes.map(node => node.id))
  const children = new Map<string, HardwareClockNodeModel[]>()
  for (const node of nodes) {
    if (node.inid === undefined || !pending.has(node.inid)) continue
    const siblings = children.get(node.inid)
    if (siblings === undefined) children.set(node.inid, [node])
    else siblings.push(node)
  }

  const groups = new Map<string, HardwareClockNodeModel[]>()
  const chains: HardwareClockNodeModel[][] = []
  const roots = nodes.filter(node => node.inid === undefined || children.get(node.inid)?.length !== 1)
  // Include the remaining nodes as well, so incomplete or cyclic topology still stays visible.
  for (const root of [...roots, ...nodes]) {
    const chain: HardwareClockNodeModel[] = []
    let node: HardwareClockNodeModel | undefined = root
    while (node !== undefined && pending.delete(node.id)) {
      chain.push(node)
      const next: HardwareClockNodeModel[] | undefined = children.get(node.id)
      node = next?.length === 1 ? next[0] : undefined
    }

    if (chain.length === 0) continue
    if (chain.length === 1 && root.kind === 'output' && root.inid !== undefined) {
      const outputs = groups.get(root.inid)
      if (outputs === undefined) groups.set(root.inid, [root])
      else outputs.push(root)
    } else {
      chains.push(chain)
    }
  }
  return { chains, groups }
}

function nodeLabel(node: HardwareClockNodeModel): string {
  return node.label ?? node.id
}

function nodeFrequency(model: HardwareClockModel, id: string): string {
  return formatFrequency(model.values?.[id] ?? null)
}

function clockFactor(model: HardwareClockModel, node: HardwareClockNodeModel): string | undefined {
  const input = model.inputs?.[node.id]
  const selected = node.options?.find(option => input !== undefined && String(option.value) === String(input))
  if (selected !== undefined) return selected.label
  if (node.fixedFactor !== undefined) return `${node.kind === 'multiplier' ? '×' : '/'}${node.fixedFactor}`
  if (node.mode === 'doubleUnlessDiv1' && node.inid !== undefined) {
    const upstream = model.values?.[node.inid]
    const current = model.values?.[node.id]
    if (typeof upstream === 'number' && upstream > 0 && typeof current === 'number') return `×${current / upstream}`
  }
  return undefined
}

function ClockNode({ model, node }: { model: HardwareClockModel; node: HardwareClockNodeModel }) {
  const frequency = nodeFrequency(model, node.id)
  const label = nodeLabel(node)
  const invalid = model.valid?.[node.id] === false
  const sourceConflict = model.sourceConflicts?.[node.id]
  const warning = invalid ? '频率未通过校验' : sourceConflict === undefined ? undefined : '时钟配置来源冲突'
  const isFactor = node.kind === 'divider' || node.kind === 'multiplier'
  const selection = model.inputs?.[node.id]
  const title = [node.id, node.field, frequency].filter(Boolean).join(' · ')

  return (
    <div className={styles.node} data-node-id={node.id} data-node-kind={node.kind} title={title}>
      <span className={styles.nodeLabel}>{label}</span>
      {node.kind === 'mux' ? (
        <div className={styles.mux}>
          <svg className={styles.muxShape} viewBox="0 0 30 100" preserveAspectRatio="none" aria-hidden="true">
            <polygon points="1,1 29,12 29,88 1,99" vectorEffect="non-scaling-stroke" />
          </svg>
          <ul className={styles.muxOptions} aria-label={`${label} 候选来源`}>
            {(node.options ?? []).map(option => {
              const active = selection !== undefined && String(selection) === String(option.value)
              const inputMux = model.nodes.find(input => input.id === option.source && input.kind === 'mux')
              const inputLabel = inputMux === undefined ? undefined : nodeLabel(inputMux)
              return (
                <li
                  key={option.value}
                  className={active ? styles.selectedOption : undefined}
                  data-source-id={option.source}
                  title={option.source}
                  aria-current={active ? 'true' : undefined}
                >
                  <span className={styles.optionLabel}>
                    {option.label}
                    {inputLabel === undefined || inputLabel === option.label ? null : <small>{inputLabel}</small>}
                    {option.bit === undefined ? null : <small>bit {option.bit}</small>}
                  </span>
                  <span className={styles.port} aria-hidden="true" />
                </li>
              )
            })}
          </ul>
        </div>
      ) : (
        <span className={isFactor ? styles.factor : styles.frequency}>
          {isFactor ? (clockFactor(model, node) ?? '—') : frequency}
        </span>
      )}
      {warning === undefined ? null : (
        <span className={styles.warning} role="img" aria-label={warning} title={sourceConflict === undefined ? warning : `${warning} · ${sourceConflict}`}>⚠</span>
      )}
    </div>
  )
}

function ClockChain({ model, nodes, incoming }: {
  model: HardwareClockModel
  nodes: readonly HardwareClockNodeModel[]
  incoming?: string
}) {
  return (
    <div className={styles.chain}>
      {nodes.map((node, index) => {
        const from = nodes[index - 1]?.id ?? incoming
        return (
          <Fragment key={node.id}>
            {from !== undefined && from === node.inid
              ? <span className={styles.wire} data-clock-wire={`${from}:${node.id}`} aria-hidden="true" />
              : null}
            <ClockNode model={model} node={node} />
          </Fragment>
        )
      })}
    </div>
  )
}

function sourceLabel(byId: ClockNodes, id: string): string {
  const source = byId.get(id)
  return source === undefined ? id : nodeLabel(source)
}

export function ClockView({ model }: { readonly model: HardwareClockModel }) {
  if (model.nodes.length === 0) {
    return <section className={styles.page} aria-label="时钟视图"><p className={styles.empty} role="status">没有返回可展示的时钟节点。</p></section>
  }

  const byId = new Map(model.nodes.map(node => [node.id, node]))
  const trunkId = [model.layout?.trunk, 'HCLK_CLK', 'SYSCLK_CLK', 'SYSCLK_SEL']
    .find(id => id !== undefined && byId.has(id)) ?? inferTrunkId(byId, model.paths)
  const trunk = trunkId === undefined ? [] : traceInputs(byId, trunkId)
  const trunkIds = new Set(trunk.map(node => node.id))
  const sources = model.nodes.filter(node => node.kind === 'source' && !trunkIds.has(node.id))
  const pll = trunk.flatMap(node => node.kind === 'mux' ? (node.options ?? []) : [])
    .map(option => option.source === undefined ? [] : traceInputs(byId, option.source))
    .find(path => path.some(node => node.kind === 'multiplier'))
    ?.filter(node => node.kind !== 'source' && !trunkIds.has(node.id)) ?? []
  const pllNodeIds = new Set(pll.map(node => node.id))
  const pllInputIds = new Set(pll.flatMap(node => node.options?.map(option => option.source) ?? []))
  const pllInputs = model.nodes.filter(node => node.kind === 'mux' && pllInputIds.has(node.id)
    && !pllNodeIds.has(node.id) && !trunkIds.has(node.id))
  const busIds = model.layout?.buses ?? model.nodes.filter(node => /^PCLK\d*_CLK$/u.test(node.id)).map(node => node.id)
  const buses: HardwareClockNodeModel[][] = []
  for (const id of busIds) {
    if (trunkId === undefined || trunkIds.has(id)) continue
    const path = traceInputs(byId, id, trunkId)
    const first = path[0]
    if (first?.inid === trunkId && !buses.some(bus => bus[0]?.id === first.id)) buses.push(path)
  }

  const inOverview = new Set([...sources, ...trunk, ...pllInputs, ...pll, ...buses.flat()].map(node => node.id))
  const { chains, groups } = localBranches(model.nodes.filter(node => !inOverview.has(node.id)))
  const system = buses.length === 1 ? [...trunk, ...buses[0]!] : trunk
  const showSystem = sources.length > 0 || pll.length > 0 || system.length > 0
  const showBranches = chains.length > 0 || groups.size > 0
  const configured = Object.keys(model.inputs ?? {}).length > 0

  return (
    <section className={styles.page} aria-label="时钟视图">
      <header className={styles.header}>
        <div>
          <h1>时钟树</h1>
          <p>{model.device.part} · {model.device.package} · {model.pack.skillId}@{model.pack.version}</p>
        </div>
        {!configured ? <p className={styles.status}>工程时钟未配置</p> : null}
      </header>
      <div className={styles.canvas} role="region" aria-label="只读时钟树整图" tabIndex={0}>
        {showSystem ? (
          <section className={styles.overview}>
            <h2>系统时钟</h2>
            <div className={styles.overviewScroll}>
              <div className={styles.schematic}>
                {sources.length > 0 ? (
                  <div className={styles.sources} aria-label="时钟源">
                    {sources.map(node => <ClockNode key={node.id} model={model} node={node} />)}
                  </div>
                ) : null}
                {system.length > 0 || pll.length > 0 ? (
                  <div className={styles.system}>
                    {pll.length > 0 ? (
                      <div className={styles.pll}>
                        {pllInputs.map(node => <ClockNode key={node.id} model={model} node={node} />)}
                        <ClockChain model={model} nodes={pll} />
                      </div>
                    ) : null}
                    <div className={styles.systemLine}>
                      <ClockChain model={model} nodes={system} />
                      {buses.length > 1 ? (
                        <div className={styles.fork} data-clock-fork={trunkId}>
                          {buses.map(path => (
                            <div key={path.at(-1)?.id} className={styles.forkBranch}>
                              <ClockChain model={model} nodes={path} {...(trunkId === undefined ? {} : { incoming: trunkId })} />
                            </div>
                          ))}
                        </div>
                      ) : null}
                    </div>
                  </div>
                ) : null}
              </div>
            </div>
          </section>
        ) : null}
        {showBranches ? (
          <section className={styles.branches}>
            <h2>外设与输出时钟</h2>
            <div className={styles.branchGrid}>
              {chains.map(nodes => {
                const first = nodes[0]!
                const upstream = first.inid
                return (
                  <div key={first.id} className={styles.branch}>
                    {upstream === undefined ? null : (
                      <span className={styles.upstream} data-clock-source={upstream} title={upstream}>
                        {sourceLabel(byId, upstream)}
                      </span>
                    )}
                    <ClockChain model={model} nodes={nodes} {...(upstream === undefined ? {} : { incoming: upstream })} />
                  </div>
                )
              })}
            </div>
            {groups.size > 0 ? (
              <div className={styles.consumerGrid}>
                {[...groups].map(([id, outputs]) => (
                  <section key={id} className={styles.consumers} data-clock-source={id}>
                    <h3 title={id}>{sourceLabel(byId, id)}</h3>
                    <ul>{outputs.map(node => <li key={node.id}><ClockNode model={model} node={node} /></li>)}</ul>
                  </section>
                ))}
              </div>
            ) : null}
          </section>
        ) : null}
      </div>
    </section>
  )
}
