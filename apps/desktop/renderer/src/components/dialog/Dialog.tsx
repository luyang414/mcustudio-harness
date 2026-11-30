/**
 * 通用应用内弹窗：替代 renderer 里的浏览器原生 confirm/prompt。
 * API 对齐原项目的 modal 封装（confirm / prompt / alert 返回 Promise）。
 */

import { useEffect, useId, useRef, useState, useSyncExternalStore } from 'react'
import type { FormEvent, MouseEvent, ReactNode } from 'react'
import { createPortal } from 'react-dom'
import css from './Dialog.module.css'

export type DialogTone = 'default' | 'warning' | 'danger'

export interface DialogOptions {
  title: string
  message: string
  detail?: string
  tone?: DialogTone
  confirmText?: string
  cancelText?: string
  placeholder?: string
}

export interface ConfirmOptions extends DialogOptions {}

export interface PromptOptions extends DialogOptions {
  defaultValue?: string
}

export interface AlertOptions extends DialogOptions {}

type Request =
  | { id: number; kind: 'confirm'; options: ConfirmOptions; resolve: (value: boolean) => void }
  | { id: number; kind: 'prompt'; options: PromptOptions; resolve: (value: string | null) => void }
  | { id: number; kind: 'alert'; options: AlertOptions; resolve: (value: void) => void }

let sequence = 0
const queue: Request[] = []
let current: Request | undefined
const listeners = new Set<() => void>()

function emit(): void {
  for (const listener of listeners) listener()
}

function enqueue(request: Request): void {
  queue.push(request)
  if (current === undefined) {
    current = queue.shift()
    emit()
  }
}

function settle<T>(value: T): void {
  const done = current
  current = undefined
  if (done !== undefined) (done.resolve as (value: T) => void)(value)
  const next = queue.shift()
  if (next !== undefined) {
    current = next
    emit()
  }
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

function getSnapshot(): Request | undefined {
  return current
}

export const dialog = {
  confirm(options: ConfirmOptions): Promise<boolean> {
    return new Promise(resolve => enqueue({ id: ++sequence, kind: 'confirm', options, resolve }))
  },
  prompt(options: PromptOptions): Promise<string | null> {
    return new Promise(resolve => enqueue({ id: ++sequence, kind: 'prompt', options, resolve }))
  },
  alert(options: AlertOptions): Promise<void> {
    return new Promise(resolve => enqueue({ id: ++sequence, kind: 'alert', options, resolve }))
  },
}

export interface DialogSurfaceProps {
  kind: Request['kind']
  options: DialogOptions
  value?: string
  onValueChange?: (value: string) => void
  onConfirm: () => void
  onCancel: () => void
}

const focusable = 'button:not(:disabled), input:not(:disabled), textarea:not(:disabled), select:not(:disabled), a[href], [tabindex="0"]'

/** 弹窗内容本体。导出以便用 renderToStaticMarkup 做静态标记测试。 */
export function DialogSurface({ kind, options, value, onValueChange, onConfirm, onCancel }: DialogSurfaceProps) {
  const card = useRef<HTMLFormElement>(null)
  const cancel = useRef(onCancel)
  cancel.current = onCancel
  const titleId = useId()
  const tone = options.tone ?? 'default'
  const confirmText = options.confirmText ?? (kind === 'prompt' ? '确定' : kind === 'alert' ? '知道了' : '确定')
  const cancelText = options.cancelText ?? '取消'

  useEffect(() => {
    const element = card.current
    if (element === null) return
    const previous = document.activeElement
    const initial = element.querySelector<HTMLElement>('[data-dialog-autofocus]')
      ?? element.querySelector<HTMLElement>(focusable)
      ?? element
    initial.focus()
    const onKeyDown = (event: globalThis.KeyboardEvent): void => {
      if (event.defaultPrevented) return
      if (event.key === 'Escape' && !event.shiftKey) {
        event.preventDefault()
        if (!event.repeat) cancel.current()
        return
      }
      if (event.key !== 'Tab') return
      const items = [...element.querySelectorAll<HTMLElement>(focusable)]
      const first = items[0] ?? element
      const last = items.at(-1) ?? element
      const atEdge = event.shiftKey ? document.activeElement === first : document.activeElement === last
      if (document.activeElement === element || !element.contains(document.activeElement) || atEdge) {
        event.preventDefault()
        ;(event.shiftKey ? last : first).focus()
      }
    }
    document.addEventListener('keydown', onKeyDown, true)
    return () => {
      document.removeEventListener('keydown', onKeyDown, true)
      if (previous instanceof HTMLElement && previous.isConnected) previous.focus({ preventScroll: true })
    }
  }, [])

  const onBackdropMouseDown = (event: MouseEvent<HTMLDivElement>): void => {
    if (event.target === event.currentTarget) onCancel()
  }

  const submit = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault()
    onConfirm()
  }

  const confirmClass = tone === 'danger' ? css.danger : tone === 'warning' ? css.warning : css.primary

  const content: ReactNode = (
    <>
      <p className={css.eyebrow}>{tone === 'danger' ? '危险操作' : tone === 'warning' ? '请确认' : 'McuStudio Harness'}</p>
      <h2 className={css.title} id={titleId}>{options.title}</h2>
      <p className={css.description}>{options.message}</p>
      {options.detail === undefined ? null : <pre className={css.detail}>{options.detail}</pre>}
      {kind === 'prompt' ? (
        <input
          className={css.input}
          data-dialog-autofocus
          value={value ?? ''}
          placeholder={options.placeholder}
          onChange={event => onValueChange?.(event.currentTarget.value)}
          aria-label={options.message}
        />
      ) : null}
      <div className={css.actions}>
        {kind === 'alert' ? null : (
          <button type="button" onClick={onCancel}>{cancelText}</button>
        )}
        <button type="submit" className={confirmClass}>{confirmText}</button>
      </div>
    </>
  )

  return (
    <div className={css.backdrop} onMouseDown={onBackdropMouseDown}>
      <form
        ref={card}
        className={`${css.card} ${tone === 'warning' ? css.warning : ''} ${tone === 'danger' ? css.danger : ''}`}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        onSubmit={submit}
      >
        {content}
      </form>
    </div>
  )
}

/** 挂在应用根部一次，承载命令式弹窗队列。 */
export function DialogHost() {
  const request = useSyncExternalStore(subscribe, getSnapshot, getSnapshot)
  if (request === undefined || typeof document === 'undefined') return null

  const options: DialogOptions = request.options
  if (request.kind === 'prompt') {
    return createPortal((
      <PromptSurface
        key={request.id}
        options={request.options}
      />
    ), document.body)
  }
  return createPortal((
    <DialogSurface
      key={request.id}
      kind={request.kind}
      options={options}
      onConfirm={() => settle(request.kind === 'alert' ? undefined : true)}
      onCancel={() => settle(request.kind === 'alert' ? undefined : false)}
    />
  ), document.body)
}

function PromptSurface({ options }: { options: PromptOptions }) {
  const [value, setValue] = useState(options.defaultValue ?? '')
  return (
    <DialogSurface
      kind="prompt"
      options={options}
      value={value}
      onValueChange={setValue}
      onConfirm={() => settle(value)}
      onCancel={() => settle(null)}
    />
  )
}
