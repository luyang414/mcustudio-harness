import { useEffect, useId, useLayoutEffect, useRef, useState, useSyncExternalStore, type FormEvent, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { Button, Field, Select, TextArea, TextInput } from '../ui'
import css from './PromptTemplateEditor.module.css'

type Scope = 'project' | 'global'
type Fields = { name: string; description: string; argumentHint: string; body: string }

export type PromptTemplateDraft = Fields & { scope: Scope } & ({ editing?: false } | { editing: true; revision: string })
export interface PromptTemplateStatus {
  workspaceId: string
  projectDir: string
  globalDir: string
  templates: readonly (Fields & { scope: Scope; path: string; revision: string })[]
  globalUnavailable?: string
  error?: string
}

const newFields: Fields = { name: '', description: '', argumentHint: '', body: '' }
const label = '保存为 Prompt 模板'
const changeEvent = 'mcu:prompt-templates-changed'

type PromptTemplateBridge = { studioDesktop?: boolean; promptTemplates?: (request: unknown) => Promise<unknown> }

function host(): PromptTemplateBridge | undefined {
  return (globalThis as typeof globalThis & { localDshHost?: PromptTemplateBridge }).localDshHost
}

export interface PromptTemplateMessageSource {
  subscribeContext(listener: () => void): () => void
  activeContext(sessionId: string): number | undefined
  visible(value: unknown): boolean
  userText(value: unknown, seq: number, sessionId: string, context: number): Promise<string>
}

const subscribeWithoutHost = () => () => {}

export function messageTextForPromptTemplate(content: readonly unknown[]): string {
  return content.flatMap(value => {
    const block = value as { type?: string; text?: string; localAttachmentPlaceholder?: boolean } | undefined
    return block?.type === 'text' && typeof block.text === 'string' && block.localAttachmentPlaceholder !== true ? [block.text] : []
  }).join('')
}

async function templateRequest(request: unknown): Promise<PromptTemplateStatus> {
  const bridge = host()
  if (bridge?.promptTemplates === undefined) throw new Error('本地 Prompt 模板存储不可用。')
  return await bridge.promptTemplates(request) as PromptTemplateStatus
}

export function promptTemplateDraft(scope: Scope, body = ''): PromptTemplateDraft {
  return { ...newFields, scope, body }
}

export function notifyPromptTemplatesChanged(): void {
  window.dispatchEvent(new Event(changeEvent))
}

export function promptTemplateDestination(target: PromptTemplateStatus, scope: Scope, name: string) {
  const directory = scope === 'project' ? target.projectDir : target.globalDir
  const separator = directory.includes('\\') ? '\\' : '/'
  const validName = /^[a-z\d][a-z\d_-]{0,63}$/iu.test(name.trim()) ? name.trim() : undefined
  return { directory, displayPath: validName === undefined ? directory : `${directory}${separator}${validName}.md` }
}

export function promptTemplateSaveRequest(target: PromptTemplateStatus, draft: PromptTemplateDraft) {
  const name = draft.name.trim()
  if (name === '') throw new Error('模板名不能为空。')
  if (draft.scope === 'global' && target.globalUnavailable !== undefined) throw new Error(target.globalUnavailable)
  return {
    op: 'save', scope: draft.scope, name, workspaceId: target.workspaceId,
    directory: promptTemplateDestination(target, draft.scope, name).directory,
    description: draft.description, argumentHint: draft.argumentHint, body: draft.body,
    replaceExisting: draft.editing === true,
    ...(draft.editing === true ? { revision: draft.revision } : {}),
  }
}

/** Shared form for templates opened from Settings or from a conversation. */
export function PromptTemplateEditor({ initial, target, chooseScope = false, onBusy, onSaved, onCancel }: {
  initial: PromptTemplateDraft
  target: PromptTemplateStatus
  chooseScope?: boolean
  onBusy?(busy: boolean): void
  onSaved(status: PromptTemplateStatus, name: string): void
  onCancel(): void
}) {
  const [draft, setDraft] = useState(initial)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string>()
  const running = useRef(false)
  const id = useId()
  const destination = promptTemplateDestination(target, draft.scope, draft.name)

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (running.current) return
    setError(undefined)
    running.current = true
    setBusy(true)
    onBusy?.(true)
    try {
      const request = promptTemplateSaveRequest(target, draft)
      const status = await templateRequest(request)
      notifyPromptTemplatesChanged()
      onSaved(status, request.name)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '无法保存 Prompt 模板。')
    } finally {
      running.current = false
      setBusy(false)
      onBusy?.(false)
    }
  }

  return (
    <form className={css.form} onSubmit={event => { void save(event) }}>
      {chooseScope && <Field label="作用域" htmlFor={`${id}-scope`} hint={target.globalUnavailable}>
        <Select id={`${id}-scope`} value={draft.scope} disabled={busy} onChange={event => {
          const scope = event.currentTarget.value === 'global' ? 'global' : 'project'
          setDraft({ ...draft, scope })
        }}>
          <option value="project">项目</option>
          <option value="global" disabled={target.globalUnavailable !== undefined}>全局</option>
        </Select>
      </Field>}
      <Field label="模板名" htmlFor={`${id}-name`}>
        <TextInput id={`${id}-name`} placeholder="例如 review" value={draft.name} disabled={busy || draft.editing === true}
          onChange={event => { setDraft({ ...draft, name: event.currentTarget.value }) }} autoFocus={chooseScope} />
      </Field>
      <Field label="描述" htmlFor={`${id}-description`}>
        <TextInput id={`${id}-description`} placeholder="可选" value={draft.description} disabled={busy}
          onChange={event => { setDraft({ ...draft, description: event.currentTarget.value }) }} />
      </Field>
      <Field label="参数提示" htmlFor={`${id}-arguments`}>
        <TextInput id={`${id}-arguments`} placeholder="例如 [path] [focus]" value={draft.argumentHint} disabled={busy}
          onChange={event => { setDraft({ ...draft, argumentHint: event.currentTarget.value }) }} />
      </Field>
      <Field label="模板正文" htmlFor={`${id}-body`}>
        <TextArea id={`${id}-body`} className={css.body} placeholder={'支持 $1 / ${1:-默认值} / $ARGUMENTS'} value={draft.body}
          disabled={busy} onChange={event => { setDraft({ ...draft, body: event.currentTarget.value }) }} />
      </Field>
      <div className={css.destination}>
        <span>目标位置</span>
        <output aria-label="目标位置">{destination.displayPath}</output>
      </div>
      {error === undefined ? null : <p className={css.error} role="alert">{error}</p>}
      <div className={css.actions}>
        <Button type="submit" variant="primary" disabled={busy}>保存</Button>
        <Button disabled={busy} onClick={onCancel}>取消</Button>
      </div>
    </form>
  )
}

function PromptTemplateDialog({ readBody, workspaceRoot, onClose, onSaved }: {
  readBody(): Promise<string>
  workspaceRoot: string
  onClose(): void
  onSaved(name: string): void
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  const [editor, setEditor] = useState<{ target: PromptTemplateStatus; body: string }>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string>()
  const title = useId()

  useLayoutEffect(() => {
    const element = dialog.current
    if (element === null) return
    element.showModal()
    return () => { element.close() }
  }, [])

  useEffect(() => {
    let current = true
    void Promise.all([templateRequest({ op: 'list', expectedRoot: workspaceRoot }), readBody()]).then(
      ([target, body]) => { if (current) setEditor({ target, body }) },
      (cause: unknown) => { if (current) setError(cause instanceof Error ? cause.message : '无法读取模板目标位置。') },
    )
    return () => { current = false }
  }, [workspaceRoot, readBody])

  return createPortal(
    <dialog ref={dialog} aria-labelledby={title} className={`mcu-overlay ${css.dialog}`} onCancel={event => {
      event.preventDefault()
      if (!busy) onClose()
    }}>
      <h2 id={title}>{label}</h2>
      {editor === undefined ? <>
        {error === undefined ? <p role="status">正在读取消息和模板目标位置…</p> : <p className={css.error} role="alert">{error}</p>}
        <Button onClick={onClose}>取消</Button>
      </> : <PromptTemplateEditor initial={promptTemplateDraft('project', editor.body)} target={editor.target} chooseScope onBusy={setBusy}
        onCancel={onClose} onSaved={(_status, name) => { onSaved(name) }} />}
    </dialog>,
    document.body,
  )
}

/** Registered only on durable user-message rows in the desktop Chat overlay. */
export function SaveMessagePromptTemplateAction({ body, sessionId, workspaceRoot, className, icon, record, seq }: {
  body: string
  sessionId: string
  workspaceRoot: string | undefined
  className?: string
  icon: ReactNode
  record?: unknown
  seq?: number
}) {
  const [draft, setDraft] = useState<{ readBody(): Promise<string>; workspaceRoot: string; context: number }>()
  const [saved, setSaved] = useState<string>()
  const reader = (globalThis as typeof globalThis & { __DSH_RECORD_CONTENT__?: PromptTemplateMessageSource }).__DSH_RECORD_CONTENT__
  const getContext = () => reader?.activeContext(sessionId)
  const context = useSyncExternalStore(reader?.subscribeContext ?? subscribeWithoutHost, getContext, getContext)
  if (host()?.studioDesktop !== true || reader === undefined || context === undefined
    || body.trim() === '' || workspaceRoot === undefined) return null
  const omitted = reader.visible(record) || body.includes('\n[… omitted …]\n')
  if (omitted && seq === undefined) return null
  return <>
    <button type="button" className={className} aria-label={label} title={label} onClick={() => {
      if (getContext() !== context) return
      setSaved(undefined)
      setDraft({ workspaceRoot, context, async readBody() {
        if (getContext() !== context) throw new Error('会话已切换。')
        return omitted ? reader.userText(record, seq!, sessionId, context) : body
      } })
    }}>{icon}</button>
    <span className={css.screenReader} role="status">{saved === undefined ? '' : `已保存模板 /${saved}`}</span>
    {draft?.context !== context ? null : <PromptTemplateDialog {...draft} onClose={() => { setDraft(undefined) }} onSaved={name => {
      setDraft(undefined)
      setSaved(name)
    }} />}
  </>
}
