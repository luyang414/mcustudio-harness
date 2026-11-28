import type { CodingActionContext } from '@agent-desktop/desktop-protocol'
import type { LocalDshBridge } from './transport'
import type { McuEvidenceTranslate } from './record-content'

export function mountMcuEvidencePreview(request: NonNullable<LocalDshBridge['mcuEvidence']>, context: CodingActionContext,
  messageId: string, active: () => boolean, translate: McuEvidenceTranslate): () => void {
  const dialog = document.createElement('dialog')
  dialog.setAttribute('aria-label', translate('mcuEvidence.previewTitle'))
  dialog.style.cssText = 'max-width:min(760px,90vw);color:inherit;background:Canvas;border:1px solid GrayText;border-radius:8px;padding:16px'
  const title = document.createElement('h2')
  title.textContent = translate('mcuEvidence.previewTitle')
  const include = document.createElement('input')
  include.type = 'checkbox'
  include.checked = true
  const label = document.createElement('label')
  label.append(include, ` ${translate('mcuEvidence.includeContext')}`)
  const status = document.createElement('p')
  status.setAttribute('role', 'status')
  const text = document.createElement('pre')
  text.style.cssText = 'overflow:auto;max-height:48vh;font:13px monospace;white-space:pre-wrap;overflow-wrap:anywhere'
  const save = document.createElement('button')
  save.textContent = translate('mcuEvidence.save')
  const cancel = document.createElement('button')
  cancel.textContent = translate('mcuEvidence.close')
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
    status.textContent = translate('mcuEvidence.loading')
    try {
      const result = await request({ kind: 'preview', context, messageId, includeContext: include.checked })
      if (!active() || current !== generation) { discard(result.id); return }
      if (result.id === undefined || result.text === undefined) throw new Error()
      id = result.id
      text.textContent = result.text
      status.textContent = ''
      save.disabled = false
    } catch {
      if (current === generation) status.textContent = translate('mcuEvidence.loadFailed')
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
      status.textContent = translate('mcuEvidence.saveFailed')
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
