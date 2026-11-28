import { observationsAt, type CodingQueryResult, type CodingRecordContentRef, type Observation } from '@agent-desktop/desktop-protocol'

type Page = Extract<CodingQueryResult, { kind: 'recordContent' }>
export const recordContentRangeLabel = (page: Page) => `字符 ${page.totalChars === 0 ? 0 : page.offset + 1}–${page.offset + page.text.length} / 共 ${page.totalChars} 字符`
type Read = (ref: CodingRecordContentRef, offset: number, revision?: string) => Promise<Page>
interface State { open: boolean; loading: boolean; page?: Page; error?: string | undefined }

const OMISSION_NOTICE = '已省略中间部分；以下为首尾预览'

const observationTitles: Record<Observation['subject'], string> = {
  'build.errors': 'Keil 构建',
  'flash.image': 'pyOCD 镜像',
  'flash.image_binding': '构建产物身份',
  'debug.breakpoint': 'GDB 断点',
  'debug.led_reg_read': 'GPIO ODR',
  'debug.led_function': 'LED 函数路径',
  'serial.echo': '串口回显',
  'serial.current_build': '回显对应的固件身份',
  'led.physical': 'LED 物理状态',
}
const stageTitles = { build: '构建', flash: '烧录', debug: '调试', function: '功能验证' }
const statusTitles = { verified: '已验证', failed: '失败', unverified: '未验证', 'not-run': '未执行', 'insufficient-evidence': '证据不足' }

function observationValue(observation: Observation): string | undefined {
  switch (observation.subject) {
    case 'build.errors': return observation.status === 'verified' ? '构建通过' : undefined
    case 'flash.image': return observation.value === undefined ? undefined
      : observation.value.programmed === 0 ? 'pyOCD 报告设备与给定 HEX 一致，写入 0 字节'
        : `pyOCD 报告写入 ${observation.value.programmed} 字节`
    case 'debug.breakpoint': return observation.value === 'HAL_UART_Receive_IT' ? '命中 HAL_UART_Receive_IT' : undefined
    case 'debug.led_reg_read': return observation.status === 'failed' ? '寄存器读取失败' : undefined
    case 'serial.echo': return observation.value === 'pass' ? '观察到预期回显' : undefined
    case 'serial.current_build': return observation.status === 'unverified' ? '固件身份待核对' : undefined
    default: return undefined
  }
}

type Translate = (key: string, values?: Record<string, string | number>) => string

const localizedTitles: Record<Observation['subject'], string> = {
  'build.errors': 'mcuEvidence.subject.buildErrors',
  'flash.image': 'mcuEvidence.subject.flashImage',
  'flash.image_binding': 'mcuEvidence.subject.imageBinding',
  'debug.breakpoint': 'mcuEvidence.subject.breakpoint',
  'debug.led_reg_read': 'mcuEvidence.subject.gpioRegister',
  'debug.led_function': 'mcuEvidence.subject.ledFunction',
  'serial.echo': 'mcuEvidence.subject.serialEcho',
  'serial.current_build': 'mcuEvidence.subject.currentBuild',
  'led.physical': 'mcuEvidence.subject.ledPhysical',
}
const localizedStages: Record<Observation['stage'], string> = {
  build: 'mcuEvidence.stage.build',
  flash: 'mcuEvidence.stage.flash',
  debug: 'mcuEvidence.stage.debug',
  function: 'mcuEvidence.stage.function',
}
const localizedStatuses: Record<Observation['status'], string> = {
  verified: 'mcuEvidence.status.verified',
  failed: 'mcuEvidence.status.failed',
  unverified: 'mcuEvidence.status.unverified',
  'not-run': 'mcuEvidence.status.notRun',
  'insufficient-evidence': 'mcuEvidence.status.insufficientEvidence',
}
const localizedReasons: Record<string, string> = {
  'gdb-memory-read-failed': 'mcuEvidence.reason.gdbMemoryReadFailed',
  'gdb-memory-read': 'mcuEvidence.reason.gdbMemoryRead',
  'physical-observation': 'mcuEvidence.reason.unavailable',
}

function localizedValue(observation: Observation, translate: Translate): string | undefined {
  switch (observation.subject) {
    case 'build.errors':
      return observation.status === 'verified' ? translate('mcuEvidence.value.buildPassed') : undefined
    case 'flash.image': {
      if (observation.value === undefined) return undefined
      return observation.value.programmed === 0
        ? translate('mcuEvidence.value.flashIdentical', { bytes: observation.value.identical })
        : translate('mcuEvidence.value.flashProgrammed', { bytes: observation.value.programmed })
    }
    case 'flash.image_binding':
      return observation.value === 'matched' ? translate('mcuEvidence.value.imageMatched') : undefined
    case 'debug.breakpoint':
      return observation.value === undefined ? undefined : translate('mcuEvidence.value.breakpointHit', { symbol: observation.value })
    case 'debug.led_reg_read':
      if (observation.status === 'failed') return translate('mcuEvidence.value.registerReadFailed')
      return typeof observation.value === 'number'
        ? translate('mcuEvidence.value.registerRead', { value: `0x${observation.value.toString(16)}` })
        : undefined
    case 'debug.led_function':
      return observation.value === 'executed' ? translate('mcuEvidence.value.ledFunctionExecuted') : undefined
    case 'serial.echo':
      return observation.value === 'pass' ? translate('mcuEvidence.value.serialEcho')
        : observation.value === 'mismatch' ? translate('mcuEvidence.value.serialMismatch') : undefined
    case 'serial.current_build':
      return observation.value === 'pass'
        ? translate('mcuEvidence.value.currentBuildMatched')
        : translate('mcuEvidence.value.currentBuildUnverified')
    case 'led.physical':
      return observation.value === 'on' ? translate('mcuEvidence.value.ledOn')
        : observation.value === 'off' ? translate('mcuEvidence.value.ledOff') : undefined
    default:
      return undefined
  }
}

function localizedReason(reason: string): string {
  return localizedReasons[reason] ?? `mcuEvidence.reason.${reason.replace(/-([a-z])/gu, (_, letter: string) => letter.toUpperCase())}`
}

export function presentMcuEvidence(input: unknown, sessionId: string, translate?: Translate) {
  if (!Array.isArray(input) || input.length > 16) return []
  return input.flatMap(row => {
    if (typeof row !== 'object' || row === null) return []
    try {
      const [obs] = observationsAt([row.observation], 'mcuEvidence')
      if (obs === undefined || obs.parserVersion !== 1 || obs.evidence.some(ref => ref.kind !== 'receipt' || ref.sessionId !== sessionId || ref.branchId !== sessionId)) return []
      const details: CodingRecordContentRef[] = Array.isArray(row.details) && row.details.length <= obs.evidence.length
        ? row.details.flatMap((item: unknown) => {
          const ref = recordContentRef({ localContent: item })
          return ref !== undefined && ref.seq >= 0 && ref.recordId.length <= 4096 ? [ref] : []
        }) : []
      if (translate === undefined) {
        return [{ id: obs.id, stage: stageTitles[obs.stage], title: observationTitles[obs.subject],
          status: statusTitles[obs.status], value: observationValue(obs), details }]
      }
      return [{ id: obs.id, stage: translate(localizedStages[obs.stage]), title: translate(localizedTitles[obs.subject]),
        status: translate(localizedStatuses[obs.status]), value: localizedValue(obs, translate),
        reason: translate(localizedReason(obs.reason)), details }]
    } catch {
      return []
    }
  })
}

/** The reader is an escape hatch for bounded previews, not a second copy of every short row. */
export function recordContentOmitted(value: unknown): boolean {
  const seen = new Set<object>()
  const visit = (node: unknown, depth: number): boolean => {
    if (typeof node === 'string') return node.includes(OMISSION_NOTICE)
    if (node === null || typeof node !== 'object' || depth > 10 || seen.has(node)) return false
    seen.add(node)
    if (!Array.isArray(node) && (node as Record<string, unknown>)['omitted'] === true) return true
    return Array.isArray(node)
      ? node.some(item => visit(item, depth + 1))
      : Object.values(node).some(item => visit(item, depth + 1))
  }
  return visit(value, 0)
}

/** Only inspect the metadata paths owned by the local journal projection. */
export function recordContentRef(value: unknown, depth = 0): CodingRecordContentRef | undefined {
  if (value === null || typeof value !== 'object' || depth > 4) return undefined
  const item = value as Record<string, unknown>
  const ref = item.localContent as Partial<CodingRecordContentRef> | undefined
  if (ref && Number.isSafeInteger(ref.seq) && typeof ref.recordId === 'string') return ref as CodingRecordContentRef
  for (const key of ['data', 'source', 'message', 'meta', 'messageSource', 'root', 'finalNode']) {
    const found = recordContentRef(item[key], depth + 1)
    if (found) return found
  }
  return undefined
}

/** The clipped task has its own locator; a settled card also has a report locator. */
export function subagentTaskContent(rawArguments: unknown): { omitted: true; localContent: CodingRecordContentRef } | undefined {
  if (typeof rawArguments !== 'string') return undefined
  try {
    const args = JSON.parse(rawArguments) as Record<string, unknown> | null
    if (args?.['omitted'] !== true || typeof args['localSubagentRole'] !== 'string') return undefined
    const localContent = recordContentRef(args)
    return localContent === undefined ? undefined : { omitted: true, localContent }
  } catch { return undefined }
}

export function createRecordContentController(read: Read) {
  let state: State = { open: false, loading: false }
  let context: string | undefined
  let generation = 0
  let ref: CodingRecordContentRef | undefined
  let previousOffsets: number[] = []
  const listeners = new Set<() => void>()
  const publish = (next: State) => { state = next; for (const listener of listeners) listener() }
  const close = () => { generation++; ref = undefined; previousOffsets = []; publish({ open: false, loading: false }) }
  const load = async (offset: number, revision?: string) => {
    if (!ref || !context) return false
    const order = ++generation
    publish({ ...state, open: true, loading: true, error: undefined })
    try {
      const page = await read(ref, offset, revision)
      if (order !== generation) return false
      publish({ open: true, loading: false, page })
      return true
    } catch (error) {
      if (order === generation) publish({ ...state, loading: false, error: error instanceof Error ? error.message : '读取失败，请重试。' })
      return false
    }
  }
  return {
    getSnapshot: () => state,
    canRetry: () => ref !== undefined,
    subscribe(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener) } },
    setContext(next: string | undefined) { if (context !== next) { context = next; close() } },
    close,
    async open(next: CodingRecordContentRef) { close(); ref = next; await load(0) },
    async next() {
      const page = state.page
      if (state.loading || !page?.hasMore || page.nextOffset === undefined) return
      const offset = page.offset
      if (await load(page.nextOffset, page.revision)) previousOffsets.push(offset)
    },
    async previous() {
      if (state.loading || previousOffsets.length === 0) return
      const offset = previousOffsets.at(-1)!
      if (await load(offset, state.page?.revision)) previousOffsets.pop()
    },
    async retry() { const next = ref; if (next) { close(); ref = next; await load(0) } },
    fail(error: unknown) { close(); publish({ open: true, loading: false, error: error instanceof Error ? error.message : '完整内容暂不可用。' }) },
  }
}

const READER_STYLE = `
dialog[data-local-record-content-reader] {
  width: min(960px, 90vw);
  max-height: 85vh;
  padding: 20px 24px;
  border: 0;
  border-radius: var(--dsw-radius-panel, 28px);
  background: var(--dsw-alias-bg-layer-2, #fff);
  color: var(--dsw-alias-label-primary, #0f1115);
  box-shadow: var(--dsw-elevation-prominent, 0 20px 60px rgba(0, 0, 0, .24));
  font: 14px/22px var(--dsw-font-family, system-ui, sans-serif);
}
dialog[data-local-record-content-reader]::backdrop {
  background: var(--dsw-alias-bg-mask-1, rgba(0, 0, 0, .32));
}
dialog[data-local-record-content-reader] h2 {
  margin: 0 0 8px;
  font-size: 16px;
  line-height: 24px;
  font-weight: 500;
}
dialog[data-local-record-content-reader] p {
  margin: 0 0 12px;
  color: var(--dsw-alias-label-tertiary);
  font-size: var(--dsh-content-font-size-secondary, 13px);
}
dialog[data-local-record-content-reader] pre {
  margin: 0 0 16px;
  padding: 12px 14px;
  max-height: 56vh;
  overflow: auto;
  border: 0.5px solid var(--dsw-alias-border-l2, rgba(0, 0, 0, .1));
  border-radius: var(--dsw-radius-md, 12px);
  background: var(--dsw-alias-markdown-code-block, rgba(0, 0, 0, .03));
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  user-select: text;
  font: var(--dsw-font-markdown-code-block-small, 12px/18px ui-monospace, monospace);
}
dialog[data-local-record-content-reader] [data-local-record-content-actions] {
  display: flex;
  gap: 8px;
  align-items: center;
  flex-wrap: wrap;
}
dialog[data-local-record-content-reader] button {
  height: 28px;
  padding: 0 10px;
  border: 0;
  border-radius: var(--dsw-radius-sm, 8px);
  background: transparent;
  color: var(--dsw-alias-label-primary);
  font: inherit;
  font-size: 12px;
  cursor: pointer;
}
dialog[data-local-record-content-reader] button:hover:not(:disabled) {
  background: var(--dsw-alias-interactive-bg-hover);
}
dialog[data-local-record-content-reader] button:disabled {
  cursor: not-allowed;
  opacity: .4;
}
dialog[data-local-record-content-reader] button:focus-visible {
  outline: 1.5px solid var(--dsw-focus-ring-color, var(--dsw-alias-state-business-primary));
  outline-offset: 2px;
}
`

/** A single bounded page is retained; content is always inserted as plain text. */
export function mountRecordContentReader(controller: ReturnType<typeof createRecordContentController>, copy: (text: string) => Promise<unknown>) {
  let element: HTMLDialogElement | undefined
  let returnFocus: HTMLElement | null = null
  const style = document.createElement('style')
  style.dataset.localRecordContentReader = ''
  style.textContent = READER_STYLE
  document.head.append(style)
  const render = () => {
    const state = controller.getSnapshot()
    if (!state.open) { element?.remove(); element = undefined; returnFocus?.focus(); returnFocus = null; return }
    if (!element) {
      returnFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null
      element = document.createElement('dialog')
      element.setAttribute('aria-label', '完整内容')
      element.dataset.localRecordContentReader = ''
      element.addEventListener('cancel', event => { event.preventDefault(); controller.close() })
      document.body.append(element)
      element.showModal()
    }
    element.replaceChildren()
    const title = document.createElement('h2')
    title.textContent = '完整内容'
    const status = document.createElement('p')
    status.setAttribute('role', 'status')
    const page = state.page
    status.textContent = state.loading ? '正在读取…' : state.error ?? (page ? recordContentRangeLabel(page) : '')
    const content = document.createElement('pre')
    content.textContent = page?.text ?? ''
    const actions = document.createElement('div')
    actions.dataset.localRecordContentActions = ''
    const button = (label: string, run: () => unknown, disabled = false) => {
      const node = document.createElement('button'); node.type = 'button'; node.textContent = label; node.disabled = disabled
      node.addEventListener('click', () => { void run() }); actions.append(node)
    }
    button('上一页', controller.previous, state.loading || !page || page.offset === 0)
    button('下一页', controller.next, state.loading || !page?.hasMore)
    button('复制当前页', async () => { try { await copy(page?.text ?? ''); status.textContent = '已复制当前页' } catch { status.textContent = '复制失败，请选择文本复制。' } }, state.loading || !page)
    if (state.error && controller.canRetry()) button('重新读取', controller.retry, state.loading)
    button('收起 / 关闭', controller.close)
    element.append(title, status, content, actions)
  }
  const unsubscribe = controller.subscribe(render)
  return () => { unsubscribe(); element?.remove(); style.remove() }
}
