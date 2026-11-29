import { useEffect, useMemo, useRef, useState } from 'react'
import type { PointerEvent as ReactPointerEvent } from 'react'
import type { DesktopView } from '@agent-desktop/desktop-protocol'
import type { HardwarePin, HardwarePinView } from '../../../src/hardware-views-contract.js'
import styles from './HardwareView.module.css'

type LoadState =
  | { phase: 'loading' }
  | { phase: 'error'; message: string }
  | { phase: 'ready'; view: HardwarePinView }

function errorMessage(error: unknown, fallback: string): string {
  return error instanceof Error && error.message !== '' ? error.message : fallback
}

export function pinMatches(pin: HardwarePin, rawQuery: string): boolean {
  const query = rawQuery.trim().toLowerCase()
  if (query === '') return true
  return String(pin.number).includes(query)
    || pin.pad.toLowerCase().includes(query)
    || (pin.port ?? '').toLowerCase().includes(query)
    || pin.functions.some(item => item.signal.toLowerCase().includes(query) || item.value.toLowerCase().includes(query))
}

export function pinMatchesFilter(pin: HardwarePin, rawQuery: string, signal: string): boolean {
  return pinMatches(pin, rawQuery) && (signal === '' || pin.functions.some(item => item.signal === signal))
}

export function pinFunctionOptions(pins: readonly HardwarePin[]): readonly string[] {
  return [...new Set(pins.flatMap(pin => pin.functions.map(item => item.signal)))].sort((left, right) => left.localeCompare(right))
}

export function defaultPinFor(pins: readonly HardwarePin[]): HardwarePin | undefined {
  return pins.find(pin => pin.number === 42 && pin.pad === 'PA9')
    ?? pins.find(pin => pin.number === 43 && pin.pad === 'PA10')
}

export function pinsBySide(pins: readonly HardwarePin[]): Record<HardwarePin['side'], HardwarePin[]> {
  const grouped: Record<HardwarePin['side'], HardwarePin[]> = { left: [], right: [], top: [], bottom: [] }
  for (const pin of pins) grouped[pin.side].push(pin)
  for (const side of Object.keys(grouped) as HardwarePin['side'][]) {
    grouped[side].sort((left, right) => left.number - right.number)
  }
  // 顶视图顺时针：右边从上到下 48→33，顶边从左到右 64→49，拐角 32/33、48/49、64/1 相邻。
  grouped.right.reverse()
  grouped.top.reverse()
  return grouped
}

function pinFunctionText(pin: HardwarePin): string {
  const functions = pin.functions.filter(item => item.signal !== 'GPIO_Input' && item.signal !== 'GPIO_Output')
  return (functions.length > 0 ? functions : pin.functions).slice(0, 2).map(item => item.signal).join(' / ')
}

export function isSampleHighlight(pin: HardwarePin): boolean {
  return (pin.number === 42 && pin.pad === 'PA9') || (pin.number === 43 && pin.pad === 'PA10')
}

function PinButton(props: {
  pin: HardwarePin
  selected: boolean
  highlighted: boolean
  dimmed: boolean
  onSelect: (pin: HardwarePin) => void
}) {
  const { pin } = props
  const functionText = pinFunctionText(pin)
  return (
    <button
      type="button"
      className={[styles.pin, styles[`pin_${pin.kind}`], props.selected ? styles.pinSelected : '', props.highlighted ? styles.pinHighlighted : '', props.dimmed ? styles.pinDimmed : ''].join(' ')}
      aria-current={props.highlighted ? 'true' : undefined}
      aria-pressed={props.selected}
      title={`${pin.number} · ${pin.pad}${pin.port === undefined ? '' : ` · ${pin.port}`}${functionText === '' ? '' : ` · ${functionText}`}`}
      onClick={() => props.onSelect(pin)}
    >
      <span className={styles.pinNumber}>{pin.number}</span>
      <span className={styles.pinPad}>{pin.pad}</span>
      {functionText === '' ? null : <span className={styles.pinFunction}>{functionText}</span>}
    </button>
  )
}

function PinSide(props: {
  side: HardwarePin['side']
  pins: readonly HardwarePin[]
  selected: HardwarePin | undefined
  query: string
  signal: string
  onSelect: (pin: HardwarePin) => void
}) {
  return (
    <div className={`${styles.side} ${styles[`side_${props.side}`]}`}>
      {props.pins.map(pin => (
        <PinButton
          key={pin.number}
          pin={pin}
          selected={props.selected?.number === pin.number}
          highlighted={isSampleHighlight(pin)}
          dimmed={!pinMatchesFilter(pin, props.query, props.signal)}
          onSelect={props.onSelect}
        />
      ))}
    </div>
  )
}

export function PinDiagram(props: {
  pins: readonly HardwarePin[]
  selected: HardwarePin | undefined
  query: string
  signal?: string
  zoom: number
  onSelect: (pin: HardwarePin) => void
}) {
  const sides = useMemo(() => pinsBySide(props.pins), [props.pins])
  const viewport = useRef<HTMLDivElement>(null)
  const drag = useRef<{ x: number; y: number; left: number; top: number } | null>(null)
  const signal = props.signal ?? ''
  const startDrag = (event: ReactPointerEvent<HTMLDivElement>): void => {
    if (event.button !== 0 || viewport.current === null) return
    drag.current = {
      x: event.clientX,
      y: event.clientY,
      left: viewport.current.scrollLeft,
      top: viewport.current.scrollTop,
    }
    event.currentTarget.setPointerCapture(event.pointerId)
  }
  const moveDrag = (event: ReactPointerEvent<HTMLDivElement>): void => {
    if (drag.current === null || viewport.current === null) return
    viewport.current.scrollLeft = drag.current.left - (event.clientX - drag.current.x)
    viewport.current.scrollTop = drag.current.top - (event.clientY - drag.current.y)
  }
  const endDrag = (): void => { drag.current = null }
  return (
    <div
      ref={viewport}
      className={styles.diagramViewport}
      onPointerDown={startDrag}
      onPointerMove={moveDrag}
      onPointerUp={endDrag}
      onPointerCancel={endDrag}
    >
      <div className={styles.diagram} style={{ transform: `scale(${props.zoom})` }}>
        <PinSide side="top" pins={sides.top} selected={props.selected} query={props.query} signal={signal} onSelect={props.onSelect} />
        <PinSide side="left" pins={sides.left} selected={props.selected} query={props.query} signal={signal} onSelect={props.onSelect} />
        <div className={styles.packageCenter}>
          <strong>MCU</strong>
          <span>{props.pins.length} pins</span>
        </div>
        <PinSide side="right" pins={sides.right} selected={props.selected} query={props.query} signal={signal} onSelect={props.onSelect} />
        <PinSide side="bottom" pins={sides.bottom} selected={props.selected} query={props.query} signal={signal} onSelect={props.onSelect} />
      </div>
    </div>
  )
}

function PinDetail({ pin }: { pin: HardwarePin | undefined }) {
  if (pin === undefined) {
    return <aside className={styles.detail} aria-label="引脚详情"><p className={styles.muted}>选择一个引脚查看复用功能。</p></aside>
  }
  return (
    <aside className={styles.detail} aria-label="引脚详情">
      <header className={styles.detailHeader}>
        <div>
          <h2>{pin.pad}</h2>
          <p>{pin.number} 号脚 · {pin.kind === 'gpio' ? 'GPIO' : pin.kind === 'power' ? '电源' : pin.kind === 'ground' ? '地' : pin.kind}</p>
        </div>
      </header>
      <dl className={styles.fields}>
        <dt>焊盘</dt><dd>{pin.pad}</dd>
        <dt>端口</dt><dd>{pin.port ?? '—'}</dd>
        <dt>引脚类型</dt><dd>{pin.kind}</dd>
        <dt>方向</dt><dd>{pin.side}</dd>
      </dl>
      <h3>复用功能</h3>
      {pin.functions.length === 0 ? <p className={styles.muted}>未收录复用功能；电源、地或保留脚属于正常情况。</p> : (
        <ul className={styles.functions}>
          {pin.functions.map(item => (
            <li key={`${item.signal}-${item.value}`}>
              <span>{item.signal}</span>
              <small>{item.value}{item.af === undefined ? '' : ` · AF${item.af}`}{item.shareGroup === undefined ? '' : ` · ${item.shareGroup}`}</small>
            </li>
          ))}
        </ul>
      )}
    </aside>
  )
}

function HealthBanner({ view }: { view: HardwarePinView }) {
  const label = view.health.status === 'ok' ? '数据体检通过' : view.health.status === 'warning' ? '数据体检有缺口' : '数据体检失败'
  return (
    <div className={`${styles.health} ${styles[`health_${view.health.status}`]}`} role={view.health.status === 'error' ? 'alert' : 'status'}>
      <strong>{label}</strong>
      <span>{view.health.counts.pins} 脚 · {view.health.counts.gpioPins} GPIO · {view.health.counts.instances} 外设</span>
      {view.health.gaps.length === 0 ? null : <span className={styles.healthGaps}>{view.health.gaps.join('；')}</span>}
    </div>
  )
}

export function HardwareView({ sessionId }: { sessionId: string }) {
  const [state, setState] = useState<LoadState>({ phase: 'loading' })
  const [query, setQuery] = useState('')
  const [signal, setSignal] = useState('')
  const [zoom, setZoom] = useState(1)
  const [selected, setSelected] = useState<HardwarePin>()
  const [reload, setReload] = useState(0)
  const bindingKeyRef = useRef('')

  useEffect(() => {
    let active = true
    bindingKeyRef.current = ''
    const host = (window as unknown as {
      localDshHost?: {
        getView?: () => Promise<DesktopView>
        onView?: (listener: (view: DesktopView) => void) => () => void
      }
    }).localDshHost
    const accept = (view: DesktopView): void => {
      if (!active) return
      const coding = view.snapshot?.coding
      if (coding === undefined || `${coding.workspaceId}:${coding.sessionId}` !== sessionId) return
      const key = `${view.hostInstanceId ?? ''}:${JSON.stringify(coding.knowledgeBinding ?? null)}`
      if (bindingKeyRef.current === '') {
        bindingKeyRef.current = key
        return
      }
      if (bindingKeyRef.current === key) return
      bindingKeyRef.current = key
      setReload(value => value + 1)
    }
    void host?.getView?.().then(accept).catch(() => undefined)
    const off = host?.onView?.(accept)
    return () => { active = false; off?.() }
  }, [sessionId])

  useEffect(() => {
    let cancelled = false
    setState({ phase: 'loading' })
    setSelected(undefined)
    setSignal('')
    const api = window.mcuDesktop?.mcu?.hardware
    if (api === undefined) {
      setState({ phase: 'error', message: '当前桌面版本未提供硬件视图接口。' })
      return () => { cancelled = true }
    }
    void api.pin(sessionId).then(view => {
      if (cancelled) return
      if (view.sessionId !== sessionId) {
        setState({ phase: 'error', message: '硬件视图回执不属于当前会话，已丢弃。' })
        return
      }
      setState({ phase: 'ready', view })
    }).catch(error => {
      if (!cancelled) setState({ phase: 'error', message: errorMessage(error, '读取硬件视图失败。') })
    })
    return () => { cancelled = true }
  }, [sessionId, reload])

  if (state.phase === 'loading') return <section className={styles.page}><p role="status">正在读取知识包…</p></section>
  if (state.phase === 'error') {
    return (
      <section className={styles.page}>
        <header className={styles.header}><h1>硬件</h1><button type="button" onClick={() => setReload(value => value + 1)}>重新读取</button></header>
        <p className={styles.error} role="alert">{state.message}</p>
      </section>
    )
  }

  const { view } = state
  if (view.health.status === 'error') {
    return (
      <section className={styles.page}>
        <header className={styles.header}><h1>硬件</h1><button type="button" onClick={() => setReload(value => value + 1)}>重新读取</button></header>
        <p className={styles.error} role="alert">知识包体检失败，已阻止渲染。</p>
        <ul className={styles.functions}>{view.health.gaps.map(gap => <li key={gap}>{gap}</li>)}</ul>
      </section>
    )
  }
  if (view.pins.length === 0) {
    return (
      <section className={styles.page}>
        <header className={styles.header}><h1>硬件</h1><button type="button" onClick={() => setReload(value => value + 1)}>重新读取</button></header>
        <p className={styles.error} role="alert">知识包没有返回引脚数据。</p>
      </section>
    )
  }
  const matchCount = view.pins.filter(pin => pinMatchesFilter(pin, query, signal)).length
  const displayedPin = selected ?? defaultPinFor(view.pins)
  return (
    <section className={styles.page} aria-label="硬件">
      <header className={styles.header}>
        <div>
          <h1>硬件</h1>
          <p className={styles.subtitle}>{view.device.part} · {view.device.package} · {view.pack.skillId}@{view.pack.version}</p>
        </div>
        <div className={styles.headerActions}>
          <span className={styles.source}>{view.source === 'session' ? '会话快照' : '工程锁预览'}</span>
          <button type="button" onClick={() => setReload(value => value + 1)}>重新读取</button>
        </div>
      </header>
      <HealthBanner view={view} />
      <div className={styles.toolbar}>
        <label>
          搜索引脚/功能
          <input type="search" value={query} placeholder="例如 PA9、USART1_TX" onChange={event => setQuery(event.target.value)} />
        </label>
        <label>
          按功能过滤
          <select value={signal} onChange={event => setSignal(event.target.value)}>
            <option value="">全部功能</option>
            {pinFunctionOptions(view.pins).map(option => <option key={option} value={option}>{option}</option>)}
          </select>
        </label>
        <span className={styles.muted}>{matchCount} / {view.pins.length} 个引脚</span>
        <div className={styles.zoom}>
          <button type="button" aria-label="缩小" onClick={() => setZoom(value => Math.max(0.7, Number((value - 0.1).toFixed(2))))}>−</button>
          <span>{Math.round(zoom * 100)}%</span>
          <button type="button" aria-label="放大" onClick={() => setZoom(value => Math.min(1.5, Number((value + 0.1).toFixed(2))))}>+</button>
          <button type="button" onClick={() => setZoom(1)}>复位</button>
        </div>
      </div>
      <div className={styles.workspace}>
        <PinDiagram pins={view.pins} selected={displayedPin} query={query} signal={signal} zoom={zoom} onSelect={setSelected} />
        <PinDetail pin={displayedPin} />
      </div>
    </section>
  )
}
