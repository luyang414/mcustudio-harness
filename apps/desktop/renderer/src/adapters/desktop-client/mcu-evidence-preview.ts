import type { CodingActionContext } from '@agent-desktop/desktop-protocol'
import type { LocalDshBridge } from './transport'

export function mountMcuEvidencePreview(request: NonNullable<LocalDshBridge['mcuEvidence']>, context: CodingActionContext,
  messageId: string, active: () => boolean): () => void {
  const dialog = document.createElement('dialog')
  dialog.setAttribute('aria-label', '证据包预览')
  dialog.style.cssText = 'max-width:min(760px,90vw);color:inherit;background:Canvas;border:1px solid GrayText;border-radius:8px;padding:16px'
  const title = document.createElement('h2')
  title.textContent = '证据包预览'
  const include = document.createElement('input')
  include.type = 'checkbox'
  include.checked = true
  const label = document.createElement('label')
  label.append(include, ' 包含上下文摘要')
  const status = document.createElement('p')
  status.setAttribute('role', 'status')
  const text = document.createElement('pre')
  text.style.cssText = 'overflow:auto;max-height:48vh;font:13px monospace;white-space:pre-wrap;overflow-wrap:anywhere'
  const save = document.createElement('button')
  save.textContent = '保存到本地'
  const cancel = document.createElement('button')
  cancel.textContent = '关闭'
  cancel.onclick = () => dialog.close()
  let id: string | undefined
  let generation = 0
  const discard = (ticket: string | undefined) => {
    if (ticket !== undefined && active()) void request({ kind: 'discard', id: ticket, context }).catch(() => undefined)
  }
  const dispose = () => {
    generation++
    discard(id)
    id = undefined
    dialog.remove()
  }
  async function preview() {
    const current = ++generation
    id = undefined
    save.disabled = true
    text.textContent = ''
    status.textContent = '正在读取脱敏证据…'
    try {
      const result = await request({ kind: 'preview', context, messageId, includeContext: include.checked })
      if (!active() || current !== generation) { discard(result.id); return }
      if (result.id === undefined || result.text === undefined) throw new Error()
      id = result.id
      text.textContent = result.text
      status.textContent = ''
      save.disabled = false
    } catch {
      if (current === generation) status.textContent = '本条消息的证据无法读取。'
    }
  }
  include.onchange = () => { void preview() }
  save.onclick = async () => {
    if (id === undefined || !active()) return
    save.disabled = include.disabled = true
    try {
      const result = await request({ kind: 'save', context, id })
      if (result.cancelled === false) { id = undefined; dialog.close(); return }
      save.disabled = false
    } catch {
      status.textContent = '保存失败。切换上下文选项可重新生成预览。'
    } finally {
      include.disabled = false
    }
  }
  dialog.addEventListener('close', dispose, { once: true })
  dialog.append(title, label, status, text, save, ' ', cancel)
  document.body.append(dialog)
  dialog.showModal()
  void preview()
  return dispose
}
