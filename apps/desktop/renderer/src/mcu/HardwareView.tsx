import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { CSSProperties, PointerEvent as ReactPointerEvent } from 'react'
import { createPortal } from 'react-dom'
import type { DesktopView } from '@agent-desktop/desktop-protocol'
import type { HardwarePin, HardwareViews } from '../../../src/hardware-views-contract.js'
import styles from './HardwareView.module.css'
import { ClockView } from './ClockView'
import type { HardwarePageTab } from './model/hardware-page-model'
import { HardwarePage } from './HardwarePage'
import { HardwareStateView } from './HardwareStateView'
import { PeripheralView } from './PeripheralView'
import { clockModelFromView, peripheralModelFromView } from './model/hardware-view-adapter'

type LoadState =
  | { phase: 'loading' }
  | { phase: 'error'; message: string }
  | { phase: 'ready'; view: HardwareViews }

export function hardwareErrorMessage(error: unknown, fallback: string): string {
  const message = error instanceof Error && error.message !== '' ? error.message : fallback
  return message.replace(/^Error invoking remote method '[^']+': (?:Error: )?/u, '')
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
  const alternate = pin.functions.filter(item => item.af !== undefined)
  const fallback = pin.functions.filter(item => item.signal !== 'GPIO_Input' && item.signal !== 'GPIO_Output'
    && item.signal !== 'GPIO_Analog' && item.signal !== 'Reset_State')
  return (alternate.length > 0 ? alternate : fallback).slice(0, 2).map(item => item.signal).join(' / ')
}

export function pinKindLabel(kind: HardwarePin['kind']): string {
  switch (kind) {
    case 'power': return '电源'
    case 'ground': return '接地'
    case 'nc': return '未连接'
    case 'reserved': return '保留'
    case 'gpio': return 'GPIO'
  }
}

function pinKindBadge(kind: HardwarePin['kind']): string | undefined {
  switch (kind) {
    case 'power': return '电源'
    case 'ground': return '地'
    case 'nc': return 'NC'
    case 'reserved': return '保留'
    case 'gpio': return undefined
  }
}

export function pinKindDescription(kind: HardwarePin['kind']): string {
  switch (kind) {
    case 'power': return '电源引脚，无复用功能'
    case 'ground': return '接地引脚，无复用功能'
    case 'nc': return '未连接引脚，无复用功能'
    case 'reserved': return '保留引脚，无复用功能'
    case 'gpio': return '未收录复用功能'
  }
}

export function isSampleHighlight(pin: HardwarePin): boolean {
  return (pin.number === 42 && pin.pad === 'PA9') || (pin.number === 43 && pin.pad === 'PA10')
}

/** 已分配功能：首版只读视图用 PA9/PA10 的样例路由，把外部标签和绿色脚位画出来。 */
export function pinAssignmentLabel(pin: HardwarePin): string | undefined {
  if (!isSampleHighlight(pin)) return undefined
  const preferred = pin.pad === 'PA9' ? 'USART1_TX' : pin.pad === 'PA10' ? 'USART1_RX' : undefined
  return pin.functions.find(item => item.af !== undefined && item.signal === preferred)?.signal
}

export function formatPinNumber(pin: Pick<HardwarePin, 'number'>, total: number): string {
  return String(pin.number).padStart(String(total).length, '0')
}

// 参照旧版 mcustudio-v2m `Chip/QFP.vue`：30px 脚条、8px 间距、四边等距铺开，
// 中心封装尺寸由每边脚数决定；左侧/顶部脚条反向排列，保持顺时针脚号。
const PIN_THICKNESS = 30
const PIN_GAP = 8
const PIN_LENGTH = 96
const LABEL_LENGTH = 120
const RAIL_GAP = 12
const LABEL_GAP = 8
const STACK_GAP = 6

export interface PinDiagramLayout {
  readonly width: number
  readonly height: number
  readonly packageSize: number
  readonly leftRail: number
  readonly rightRail: number
  readonly topRail: number
  readonly bottomRail: number
}

/** QFP 引脚图布局尺寸：四边脚位按 30px 一条等距铺开，中心封装保持正方形。 */
export function pinDiagramLayout(pins: readonly HardwarePin[]): PinDiagramLayout {
  const sides = pinsBySide(pins)
  const maxPerSide = Math.max(1, sides.left.length, sides.right.length, sides.top.length, sides.bottom.length)
  const packageSize = Math.max(320, maxPerSide * (PIN_THICKNESS + PIN_GAP) - PIN_GAP)
  const leftRail = PIN_LENGTH + (sides.left.some(isSampleHighlight) ? LABEL_LENGTH + LABEL_GAP : 0)
  const rightRail = PIN_LENGTH + (sides.right.some(isSampleHighlight) ? LABEL_LENGTH + LABEL_GAP : 0)
  const topRail = PIN_LENGTH + (sides.top.some(isSampleHighlight) ? LABEL_LENGTH + STACK_GAP : 0)
  const bottomRail = PIN_LENGTH + (sides.bottom.some(isSampleHighlight) ? LABEL_LENGTH + STACK_GAP : 0)
  return {
    packageSize,
    leftRail,
    rightRail,
    topRail,
    bottomRail,
    width: leftRail + packageSize + rightRail + RAIL_GAP * 2,
    height: topRail + packageSize + bottomRail + RAIL_GAP * 2,
  }
}

function McuStudioMark() {
  return (
    <svg className={styles.brandMark} viewBox="0 0 573.18 227.4" role="img" aria-label="McuStudio">
      <text
        x="1"
        y="194.71"
        transform="scale(.56 1)"
        fill="currentColor"
        stroke="currentColor"
        strokeWidth="2"
        fontFamily="SimSun, SimSun, serif"
        fontSize="225.41"
      >
        McuStudio
      </text>
    </svg>
  )
}

function PinStar() {
  return (
    <svg className={styles.pinStar} viewBox="0 0 16 16" aria-hidden="true">
      <path d="M8 1.1 10.1 5.3 14.9 6 11.4 9.3 12.3 14 8 11.7 3.7 14l.9-4.7L1.1 6l4.8-.7Z" fill="currentColor" />
    </svg>
  )
}

export interface PinAnchor {
  readonly top: number
  readonly left: number
  readonly right: number
  readonly bottom: number
}

function PinButton(props: {
  pin: HardwarePin
  side: HardwarePin['side']
  numberLabel: string
  selected: boolean
  highlighted: boolean
  dimmed: boolean
  onSelect: (pin: HardwarePin, anchor: PinAnchor) => void
}) {
  const { pin, side } = props
  const functionText = pinFunctionText(pin)
  const kindText = pin.kind === 'gpio' ? functionText : pinKindLabel(pin.kind)
  const badge = pinKindBadge(pin.kind)
  const star = props.highlighted ? <PinStar /> : null
  const pad = <span className={styles.pinPad}>{pin.pad}</span>
  const number = <span className={styles.pinNumber}>{props.numberLabel}</span>
  const kind = badge === undefined ? null : <span className={styles.pinKindBadge}>{badge}</span>
  const starBefore = side === 'right' || side === 'bottom'
  const padBefore = side === 'left' || side === 'top'
  return (
    <button
      type="button"
      data-pin-button=""
      data-pin-kind={pin.kind}
      className={[
        styles.pin,
        styles[`pin_${side}`],
        styles[`pin_${pin.kind}`],
        props.selected ? styles.pinSelected : '',
        props.highlighted ? styles.pinHighlighted : '',
        props.dimmed ? styles.pinDimmed : '',
      ].join(' ')}
      aria-current={props.highlighted ? 'true' : undefined}
      aria-pressed={props.selected}
      title={`${props.numberLabel} · ${pin.pad}${pin.port === undefined ? '' : ` · ${pin.port}`}${kindText === '' ? '' : ` · ${kindText}`}`}
      onClick={event => {
        const rect = event.currentTarget.getBoundingClientRect()
        props.onSelect(pin, { top: rect.top, left: rect.left, right: rect.right, bottom: rect.bottom })
      }}
    >
      {starBefore ? star : null}
      {padBefore ? pad : null}
      {number}
      {kind}
      {padBefore ? null : pad}
      {starBefore ? null : star}
    </button>
  )
}

function PinRecord(props: {
  pin: HardwarePin
  side: HardwarePin['side']
  totalPins: number
  selected: HardwarePin | undefined
  query: string
  signal: string
  onSelect: (pin: HardwarePin, anchor: PinAnchor) => void
}) {
  const label = pinAssignmentLabel(props.pin)
  const matched = pinMatchesFilter(props.pin, props.query, props.signal)
  const labelNode = label === undefined ? null : (
    <span className={`${styles.pinLabel} ${matched ? '' : styles.pinLabelDimmed}`}>{label}</span>
  )
  return (
    <div className={`${styles.pinRecord} ${styles[`record_${props.side}`]}`}>
      {props.side === 'left' || props.side === 'top' ? labelNode : null}
      <PinButton
        pin={props.pin}
        side={props.side}
        numberLabel={formatPinNumber(props.pin, props.totalPins)}
        selected={props.selected?.number === props.pin.number}
        highlighted={isSampleHighlight(props.pin)}
        dimmed={!matched}
        onSelect={props.onSelect}
      />
      {props.side === 'right' || props.side === 'bottom' ? labelNode : null}
    </div>
  )
}

function PinRail(props: {
  side: HardwarePin['side']
  pins: readonly HardwarePin[]
  totalPins: number
  selected: HardwarePin | undefined
  query: string
  signal: string
  onSelect: (pin: HardwarePin, anchor: PinAnchor) => void
}) {
  return (
    <div className={`${styles.rail} ${styles[`rail_${props.side}`]}`} data-pin-side={props.side}>
      {props.pins.map(pin => (
        <PinRecord
          key={pin.number}
          pin={pin}
          side={props.side}
          totalPins={props.totalPins}
          selected={props.selected}
          query={props.query}
          signal={props.signal}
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
  device: { readonly part: string; readonly package: string }
  onSelect: (pin: HardwarePin, anchor: PinAnchor) => void
}) {
  const sides = useMemo(() => pinsBySide(props.pins), [props.pins])
  const layout = useMemo(() => pinDiagramLayout(props.pins), [props.pins])
  const viewport = useRef<HTMLDivElement>(null)
  const drag = useRef<{ x: number; y: number; left: number; top: number } | null>(null)
  const [fitScale, setFitScale] = useState(1)
  const [userZoom, setUserZoom] = useState<number | null>(null)
  const signal = props.signal ?? ''

  useEffect(() => {
    const element = viewport.current
    if (element === null || typeof ResizeObserver === 'undefined') return
    const measure = (): void => {
      const width = element.clientWidth - 48
      const height = element.clientHeight - 48
      if (width <= 0 || height <= 0) return
      const widthScale = width / layout.width
      const heightScale = height / layout.height
      const comfortableHeight = Math.max(heightScale, 0.58)
      setFitScale(Math.max(0.2, Math.min(1, widthScale, comfortableHeight)))
    }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(element)
    return () => observer.disconnect()
  }, [layout.width, layout.height])

  const scale = userZoom ?? fitScale
  const zoomBy = (delta: number): void => {
    setUserZoom(() => Math.max(0.15, Math.min(2.5, Number((scale + delta).toFixed(2)))))
  }
  const startDrag = (event: ReactPointerEvent<HTMLDivElement>): void => {
    if (event.button !== 0 || viewport.current === null) return
    if ((event.target as HTMLElement).closest('button') !== null) return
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

  const diagramStyle = {
    '--package-size': `${layout.packageSize}px`,
    '--left-rail': `${layout.leftRail}px`,
    '--right-rail': `${layout.rightRail}px`,
    '--top-rail': `${layout.topRail}px`,
    '--bottom-rail': `${layout.bottomRail}px`,
    width: `${layout.width}px`,
    height: `${layout.height}px`,
    transform: `scale(${scale})`,
  } as CSSProperties
  const stageStyle = {
    width: `${layout.width * scale + 48}px`,
    height: `${layout.height * scale + 48}px`,
  }

  return (
    <div className={styles.diagramShell}>
      <div
        ref={viewport}
        className={styles.diagramViewport}
        aria-label="引脚图"
        onPointerDown={startDrag}
        onPointerMove={moveDrag}
        onPointerUp={endDrag}
        onPointerCancel={endDrag}
      >
        <div className={styles.diagramStage} style={stageStyle}>
          <div className={styles.diagram} style={diagramStyle}>
            <PinRail side="top" pins={sides.top} totalPins={props.pins.length} selected={props.selected} query={props.query} signal={signal} onSelect={props.onSelect} />
            <PinRail side="left" pins={sides.left} totalPins={props.pins.length} selected={props.selected} query={props.query} signal={signal} onSelect={props.onSelect} />
            <div className={styles.package}>
              <span className={styles.pinOne} aria-hidden="true" />
              <div className={styles.packageSilk}>
                <McuStudioMark />
                <span className={styles.partNumber}>{props.device.part}</span>
                <span className={styles.packageName}>{props.device.package.replace(/^([A-Za-z]+)(\d+)$/u, '$1 $2')}</span>
              </div>
            </div>
            <PinRail side="right" pins={sides.right} totalPins={props.pins.length} selected={props.selected} query={props.query} signal={signal} onSelect={props.onSelect} />
            <PinRail side="bottom" pins={sides.bottom} totalPins={props.pins.length} selected={props.selected} query={props.query} signal={signal} onSelect={props.onSelect} />
          </div>
        </div>
      </div>
      <div className={styles.zoomControls} aria-label="引脚图缩放">
        <button type="button" aria-label="缩小" onClick={() => zoomBy(-0.1)}>−</button>
        <span>{Math.round(scale * 100)}%</span>
        <button type="button" aria-label="放大" onClick={() => zoomBy(0.1)}>+</button>
        <button type="button" onClick={() => setUserZoom(null)}>复位</button>
      </div>
    </div>
  )
}

export function PinDetailContent({ pin }: { readonly pin: HardwarePin }) {
  const currentSignal = pinAssignmentLabel(pin)
  if (pin.functions.length === 0) {
    return <p className={styles.pinPopoverEmpty}>{pinKindDescription(pin.kind)}</p>
  }
  return (
    <ul className={styles.pinPopoverList}>
      {pin.functions.map(item => (
        <li
          key={`${item.signal}-${item.value}`}
          className={`${styles.pinPopoverItem} ${item.signal === currentSignal ? styles.pinPopoverItemCurrent : ''}`}
        >
          {item.signal}
        </li>
      ))}
    </ul>
  )
}

function PinDetail({ pin, anchor, onClose }: { pin: HardwarePin; anchor: PinAnchor; onClose: () => void }) {
  const panel = useRef<HTMLDivElement>(null)
  const [position, setPosition] = useState({ left: anchor.right + 8, top: anchor.top })

  useLayoutEffect(() => {
    const element = panel.current
    if (element === null) return
    const margin = 12
    const gap = 8
    const rect = element.getBoundingClientRect()
    let left = anchor.right + gap
    if (left + rect.width > window.innerWidth - margin) left = anchor.left - gap - rect.width
    left = Math.max(margin, Math.min(left, window.innerWidth - margin - rect.width))
    let top = anchor.top
    if (top + rect.height > window.innerHeight - margin) top = window.innerHeight - margin - rect.height
    top = Math.max(margin, top)
    setPosition({ left, top })
  }, [anchor])

  useEffect(() => {
    const handlePointer = (event: PointerEvent): void => {
      const target = event.target
      if (!(target instanceof Element)) return
      if (panel.current?.contains(target) === true) return
      if (target.closest('[data-pin-button]') !== null) return
      onClose()
    }
    const handleKey = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') onClose()
    }
    document.addEventListener('pointerdown', handlePointer)
    document.addEventListener('keydown', handleKey)
    return () => {
      document.removeEventListener('pointerdown', handlePointer)
      document.removeEventListener('keydown', handleKey)
    }
  }, [onClose])

  return createPortal(
    <aside
      ref={panel}
      className={styles.pinPopover}
      style={{ left: `${position.left}px`, top: `${position.top}px` }}
      aria-label="引脚功能"
    >
      <div className={styles.pinPopoverTitle}>
        {pin.pad}
        {pin.kind === 'gpio' ? null : <span className={styles.pinKindTag}>{pinKindLabel(pin.kind)}</span>}
      </div>
      <PinDetailContent pin={pin} />
    </aside>,
    document.body,
  )
}

function PinPanel({ view }: { readonly view: HardwareViews }) {
  const [query, setQuery] = useState('')
  const [signal, setSignal] = useState('')
  const [selected, setSelected] = useState<{ pin: HardwarePin; anchor: PinAnchor }>()
  const matchCount = view.pins.filter(pin => pinMatchesFilter(pin, query, signal)).length
  return (
    <div className={styles.pinPanel}>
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
      </div>
      <div className={styles.workspace}>
        <PinDiagram
          pins={view.pins}
          selected={selected?.pin}
          query={query}
          signal={signal}
          device={view.device}
          onSelect={(pin, anchor) => setSelected(current => current?.pin.number === pin.number ? undefined : { pin, anchor })}
        />
        {selected === undefined ? null : <PinDetail pin={selected.pin} anchor={selected.anchor} onClose={() => setSelected(undefined)} />}
      </div>
    </div>
  )
}

export function packVersionLabel(view: Pick<HardwareViews, 'pack' | 'source' | 'projectPack'>): string {
  const session = `${view.pack.skillId}@${view.pack.version}`
  if (view.source !== 'session' || view.projectPack === undefined) return session
  const project = `${view.projectPack.skillId}@${view.projectPack.version}`
  const same = view.projectPack.skillId === view.pack.skillId
    && view.projectPack.version === view.pack.version
    && view.projectPack.fingerprint === view.pack.fingerprint
  return same ? session : `会话包版本 ${session} / 工程包版本 ${project}`
}

export function HardwarePageHeader({ view, onReload }: {
  readonly view: Pick<HardwareViews, 'device' | 'pack' | 'source' | 'projectPack'>
  readonly onReload: () => void
}) {
  return (
    <header className={styles.header}>
      <div>
        <h1>硬件</h1>
        <p className={styles.subtitle}>{view.device.part} · {view.device.package} · {packVersionLabel(view)}</p>
      </div>
      <div className={styles.headerActions}>
        <span className={styles.source}>{view.source === 'session' ? '会话快照' : '工程锁预览'}</span>
        <button type="button" onClick={onReload}>重新读取</button>
      </div>
    </header>
  )
}

export function HardwareView({ sessionId }: { sessionId: string }) {
  const [state, setState] = useState<LoadState>({ phase: 'loading' })
  const [reload, setReload] = useState(0)
  const bindingKeyRef = useRef('')
  const [activeTab, setActiveTab] = useState<HardwarePageTab>('pins')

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
    const api = window.mcuDesktop?.mcu?.hardware
    if (api?.onChanged === undefined) return undefined
    return api.onChanged(sessionId, () => setReload(value => value + 1))
  }, [sessionId])

  useEffect(() => {
    const refresh = (): void => setReload(value => value + 1)
    const onVisibility = (): void => {
      if (document.visibilityState === 'visible') refresh()
    }
    window.addEventListener('focus', refresh)
    document.addEventListener('visibilitychange', onVisibility)
    return () => {
      window.removeEventListener('focus', refresh)
      document.removeEventListener('visibilitychange', onVisibility)
    }
  }, [])

  useEffect(() => {
    let cancelled = false
    setState({ phase: 'loading' })
    const api = window.mcuDesktop?.mcu?.hardware
    if (api === undefined) {
      setState({ phase: 'error', message: '当前桌面版本未提供硬件视图接口。' })
      return () => { cancelled = true }
    }
    void api.views(sessionId).then(view => {
      if (cancelled) return
      if (view.sessionId !== sessionId) {
        setState({ phase: 'error', message: '硬件视图回执不属于当前会话，已丢弃。' })
        return
      }
      setState({ phase: 'ready', view })
    }).catch(error => {
      if (!cancelled) setState({ phase: 'error', message: hardwareErrorMessage(error, '读取硬件视图失败。') })
    })
    return () => { cancelled = true }
  }, [sessionId, reload])

  if (state.phase === 'loading' || (state.phase === 'ready' && state.view.sessionId !== sessionId)) {
    return <HardwareStateView state="loading" />
  }
  if (state.phase === 'error') {
    return <HardwareStateView state="error" message={state.message} onRetry={() => setReload(value => value + 1)} />
  }

  const { view } = state
  if (view.health.status === 'error') {
    return <HardwareStateView state="health" gaps={view.health.gaps} onRetry={() => setReload(value => value + 1)} />
  }
  if (view.pins.length === 0) {
    return <HardwareStateView state="empty" message="知识包没有返回引脚数据。" onRetry={() => setReload(value => value + 1)} />
  }
  return (
    <section className={styles.page} aria-label="硬件">
      <HardwarePageHeader view={view} onReload={() => setReload(value => value + 1)} />
      <HardwarePage
        initialTab={activeTab}
        onTabChange={setActiveTab}
        pin={<PinPanel view={view} />}
        peripheral={<PeripheralView model={peripheralModelFromView(view.peripheral, view.device)} />}
        clock={<ClockView model={clockModelFromView(view.clock, view.device)} />}
      />
    </section>
  )
}
