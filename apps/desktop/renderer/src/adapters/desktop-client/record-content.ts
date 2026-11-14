import type { CodingQueryResult, CodingRecordContentRef } from '@agent-desktop/desktop-protocol'

type Page = Extract<CodingQueryResult, { kind: 'recordContent' }>
export const recordContentRangeLabel = (page: Page) => `字符 ${page.totalChars === 0 ? 0 : page.offset + 1}–${page.offset + page.text.length} / 共 ${page.totalChars} 字符`
type Read = (ref: CodingRecordContentRef, offset: number, revision?: string) => Promise<Page>
interface State { open: boolean; loading: boolean; page?: Page; error?: string | undefined }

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

/** A single bounded page is retained; content is always inserted as plain text. */
export function mountRecordContentReader(controller: ReturnType<typeof createRecordContentController>, copy: (text: string) => Promise<unknown>) {
  let element: HTMLDialogElement | undefined
  let returnFocus: HTMLElement | null = null
  const render = () => {
    const state = controller.getSnapshot()
    if (!state.open) { element?.remove(); element = undefined; returnFocus?.focus(); returnFocus = null; return }
    if (!element) {
      returnFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null
      element = document.createElement('dialog')
      element.setAttribute('aria-label', '完整内容')
      element.style.cssText = 'width:min(960px,90vw);max-height:85vh;background:var(--background,#fff);color:var(--foreground,#222);border:1px solid #888;border-radius:8px;padding:20px'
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
    content.style.cssText = 'white-space:pre-wrap;overflow-wrap:anywhere;overflow:auto;max-height:56vh;user-select:text'
    content.textContent = page?.text ?? ''
    const actions = document.createElement('div')
    actions.style.cssText = 'display:flex;gap:12px;align-items:center'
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
  return () => { unsubscribe(); element?.remove() }
}
