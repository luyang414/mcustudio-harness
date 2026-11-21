import { useId, useLayoutEffect, useRef, useState } from 'react'
import type { ProjectKnowledgeChoice, ProjectKnowledgeView } from '@agent-desktop/desktop-protocol'
import type { McuDesktopApi } from '../api'
import css from './WorkspacePanels.module.css'

type ProjectKnowledgeApi = Pick<McuDesktopApi['mcu'], 'projectKnowledge' | 'setProjectKnowledge'>

export type ProjectKnowledgeState =
  | { phase: 'loading' }
  | { phase: 'error'; message: string }
  | { phase: 'ready'; view: ProjectKnowledgeView; catalogKey: string; message?: string }
  | { phase: 'confirming' | 'saving'; view: ProjectKnowledgeView; next: ProjectKnowledgeChoice }

const statusLabel = {
  unbound: '尚未绑定',
  bound: '已绑定',
  invalid: '绑定无效',
  unavailable: '不可用',
}

function availableChoices(view: ProjectKnowledgeView): readonly ProjectKnowledgeChoice[] {
  if (view.status !== 'unbound' && (view.status !== 'bound' || view.binding === undefined)) return []
  const currentKey = view.binding?.catalogKey
  return view.choices.filter(choice => choice.catalogKey !== currentKey)
}

function errorMessage(prefix: string, cause: unknown): string {
  return cause instanceof Error && cause.message !== '' ? `${prefix}。${cause.message}` : `${prefix}。`
}

export function createProjectKnowledgeActions(
  projectRoot: string,
  api: Partial<ProjectKnowledgeApi>,
  signal: AbortSignal,
  render: (state: ProjectKnowledgeState) => void,
) {
  let state: ProjectKnowledgeState | undefined
  function update(next: ProjectKnowledgeState): void {
    if (signal.aborted) return
    state = next
    render(next)
  }

  return {
    async load(): Promise<void> {
      if (signal.aborted || state?.phase === 'loading' || state?.phase === 'saving') return
      if (typeof api.projectKnowledge !== 'function' || typeof api.setProjectKnowledge !== 'function') {
        update({
          phase: 'ready', catalogKey: '',
          view: { status: 'unavailable', revision: null, choices: [], problem: '当前桌面版本未提供工程知识版本接口。' },
        })
        return
      }
      update({ phase: 'loading' })
      try {
        const view = await api.projectKnowledge()
        update({ phase: 'ready', view, catalogKey: '' })
      } catch (cause) {
        update({ phase: 'error', message: errorMessage('读取工程知识版本失败', cause) })
      }
    },
    select(catalogKey: string): void {
      if (state?.phase === 'ready') update({ ...state, catalogKey })
    },
    review(): void {
      if (state?.phase !== 'ready' || state.catalogKey === '') return
      const { view, catalogKey } = state
      const next = availableChoices(view).find(choice => choice.catalogKey === catalogKey)
      if (next !== undefined) update({ phase: 'confirming', view, next })
    },
    cancel(): void {
      if (state?.phase === 'confirming') {
        update({ phase: 'ready', view: state.view, catalogKey: state.next.catalogKey })
      }
    },
    async save(): Promise<void> {
      if (signal.aborted || state?.phase !== 'confirming' || api.setProjectKnowledge === undefined) return
      const { view, next } = state
      update({ phase: 'saving', view, next })
      try {
        const result = await api.setProjectKnowledge({
          projectRoot, expectedRevision: view.revision, catalogKey: next.catalogKey,
        })
        const binding = result.binding
        const confirmed = result.status === 'bound' && binding?.catalogKey === next.catalogKey
          && binding.id === next.id && binding.version === next.version && binding.contentFingerprint === next.contentFingerprint
          && binding.part === next.part && binding.packageDefinitionId === next.packageDefinitionId && binding.instance === next.instance
        const message = confirmed ? {} : { message: '保存回执未确认所选版本。请核对当前绑定。' }
        update({ phase: 'ready', view: result, catalogKey: '', ...message })
      } catch (cause) {
        update({ phase: 'error', message: errorMessage('无法确认保存结果，请重新读取', cause) })
      }
    },
  }
}

function KnowledgeIdentity({ choice }: { choice: ProjectKnowledgeChoice }) {
  return (
    <dl className={css.definition}>
      <dt>知识包 ID</dt><dd><code>{choice.id}</code></dd>
      <dt>版本</dt><dd><code>{choice.version}</code></dd>
      <dt>内容指纹</dt><dd><code>{choice.contentFingerprint}</code></dd>
      <dt>完整料号</dt><dd><code>{choice.part}</code></dd>
      <dt>封装定义</dt><dd><code>{choice.packageDefinitionId}</code></dd>
      <dt>实例</dt><dd><code>{choice.instance}</code></dd>
      <dt>目录条目</dt><dd><code>{choice.catalogKey}</code></dd>
    </dl>
  )
}

export function ProjectKnowledgeCard({ projectRoot }: { projectRoot: string | undefined }) {
  const [state, setState] = useState<ProjectKnowledgeState>({ phase: 'loading' })
  const actions = useRef<ReturnType<typeof createProjectKnowledgeActions>>()
  const headingId = useId()
  const reviewHeading = useRef<HTMLHeadingElement>(null)
  const reviewButton = useRef<HTMLButtonElement>(null)
  const refreshButton = useRef<HTMLButtonElement>(null)
  const previousPhase = useRef(state.phase)

  useLayoutEffect(() => {
    if (projectRoot === undefined) return
    const abort = new AbortController()
    const controller = createProjectKnowledgeActions(projectRoot, window.mcuDesktop?.mcu ?? {}, abort.signal, setState)
    actions.current = controller
    void controller.load()
    return () => {
      abort.abort()
      actions.current = undefined
    }
  }, [projectRoot])

  useLayoutEffect(() => {
    if (state.phase === 'confirming') reviewHeading.current?.focus()
    if (previousPhase.current === 'confirming' && state.phase === 'ready') reviewButton.current?.focus()
    if (previousPhase.current === 'saving' && state.phase !== 'saving') refreshButton.current?.focus()
    previousPhase.current = state.phase
  }, [state.phase])

  const view = 'view' in state ? state.view : undefined
  const reviewing = state.phase === 'confirming' || state.phase === 'saving'
  const choices = state.phase === 'ready' ? availableChoices(state.view) : []
  const switchingVersion = view?.status === 'bound'
  const currentLabel = switchingVersion && view.binding === undefined ? '绑定身份未取得'
    : view === undefined ? undefined : statusLabel[view.status]
  const badge = switchingVersion && view.binding !== undefined ? css.badgeOk
    : view?.status === 'unbound' ? css.badgeWarn : css.badgeBad
  const emptyChoices = state.phase === 'ready' && view?.problem === undefined
    && (view?.status === 'unbound' || (switchingVersion && view.binding !== undefined))

  return (
    <section className={css.card} aria-labelledby={headingId}>
      <div className={css.cardHeader}>
        <h2 id={headingId}>工程知识版本</h2>
        {projectRoot === undefined ? null : (
          <div className={css.cardHeaderActions}>
            {currentLabel === undefined ? null : <span className={`${css.badge} ${badge}`} role="status">{currentLabel}</span>}
            <button type="button" ref={refreshButton} disabled={state.phase === 'loading' || reviewing}
              onClick={() => void actions.current?.load()}>重新读取</button>
          </div>
        )}
      </div>
      {projectRoot === undefined ? <p className={css.subtle} role="status">等待当前工程就绪。</p>
        : state.phase === 'loading' ? <p className={css.subtle} role="status">正在读取工程知识版本…</p>
          : state.phase === 'error' ? <p className={css.detailsError} role="alert">{state.message}</p>
            : null}
      {view?.problem === undefined ? null : <p className={css.detailsError}>{view.problem}</p>}
      {state.phase === 'ready' && state.message !== undefined ? <p className={css.detailsError} role="alert">{state.message}</p> : null}
      {view?.binding === undefined || reviewing ? null : <KnowledgeIdentity choice={view.binding} />}
      {state.phase === 'ready' && choices.length > 0 ? (
        <>
          <label className={css.field}>
            选择固定知识版本
            <select value={state.catalogKey} onChange={event => actions.current?.select(event.currentTarget.value)}>
              <option value="">请选择版本</option>
              {choices.map(choice => (
                <option key={choice.catalogKey} value={choice.catalogKey}>
                  {choice.version} · {choice.part} · {choice.packageDefinitionId} · {choice.instance} · {choice.id} · {choice.catalogKey}
                </option>
              ))}
            </select>
          </label>
          <div className={css.actions}>
            <button type="button" ref={reviewButton} disabled={state.catalogKey === ''}
              onClick={() => actions.current?.review()}>{switchingVersion ? '核对切换' : '核对绑定'}</button>
          </div>
        </>
      ) : emptyChoices ? (
        <p className={css.subtle}>{switchingVersion ? '没有可切换的版本。' : '没有可绑定的版本。'}</p>
      ) : null}
      {reviewing ? (
        <div className={css.knowledgeReview} aria-busy={state.phase === 'saving'}>
          <h3 ref={reviewHeading} tabIndex={-1}>{switchingVersion ? '切换工程知识版本' : '绑定工程知识版本'}</h3>
          <p className={css.subtle}>工程 <code>{projectRoot}</code></p>
          <div className={css.knowledgeComparison}>
            <div>
              <h4>当前绑定</h4>
              {view?.binding === undefined ? <p className={css.subtle}>尚未绑定</p> : <KnowledgeIdentity choice={view.binding} />}
            </div>
            <div>
              <h4>所选版本</h4>
              <KnowledgeIdentity choice={state.next} />
            </div>
          </div>
          <div className={css.actions}>
            <button type="button" disabled={state.phase === 'saving'} onClick={() => actions.current?.cancel()}>取消</button>
            <button type="button" className={css.primary} disabled={state.phase === 'saving'}
              onClick={() => void actions.current?.save()}>
              {state.phase === 'saving' ? '正在保存…' : switchingVersion ? '确认切换' : '确认绑定'}
            </button>
          </div>
        </div>
      ) : null}
    </section>
  )
}
