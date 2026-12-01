import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import type { KnowledgeSkillInstallPreview, KnowledgeSkillView, KnowledgeSkillsView } from '../../../src/knowledge-skills-contract.js'
import type { McuDesktopApi } from '../api'
import css from './WorkspacePanels.module.css'

export type KnowledgeSkillsApi = Pick<McuDesktopApi['mcu'], 'knowledgeSkills'>
type KnowledgeSkillOperation = 'install' | 'pin' | 'unpin' | 'remove' | 'forget-project'

export type KnowledgeSkillsState =
  | { phase: 'loading' }
  | { phase: 'error'; message: string }
  | {
    phase: 'ready'
    view: KnowledgeSkillsView
    busy?: KnowledgeSkillOperation
    error?: string
    notice?: string
    install?: KnowledgeSkillInstallPreview
    removing?: KnowledgeSkillView
  }

function errorMessage(prefix: string, cause: unknown): string {
  return cause instanceof Error && cause.message !== '' ? `${prefix}。${cause.message}` : `${prefix}。`
}

function hasPin(view: KnowledgeSkillsView, skill: Pick<KnowledgeSkillView, 'skillId' | 'version' | 'contentFingerprint'>): boolean {
  return view.project.some(pin => pin.skillId === skill.skillId && pin.version === skill.version
    && pin.contentFingerprint === skill.contentFingerprint)
}

export function createKnowledgeSkillsActions(
  projectRoot: string,
  api: Partial<KnowledgeSkillsApi>,
  signal: AbortSignal,
  render: (state: KnowledgeSkillsState) => void,
  initialView?: KnowledgeSkillsView,
) {
  // A shared project view already contains the list. Seed the controller with it so the
  // first pin/unpin/remove does not depend on a later manual reload.
  let state: KnowledgeSkillsState | undefined = initialView === undefined ? undefined : { phase: 'ready', view: initialView }
  function update(next: KnowledgeSkillsState): void {
    if (signal.aborted) return
    state = next
    render(next)
  }

  function currentView(): KnowledgeSkillsView | undefined {
    return state !== undefined && state.phase === 'ready' ? state.view : undefined
  }

  function unavailable(): boolean {
    if (signal.aborted) return true
    if (api.knowledgeSkills === undefined) {
      update({ phase: 'error', message: '当前桌面版本未提供项目知识库 Skill 管理接口。' })
      return true
    }
    return false
  }

  async function prepareInstall(source: KnowledgeSkillInstallPreview['source']): Promise<void> {
    if (state === undefined || state.phase !== 'ready' || state.busy !== undefined || state.install !== undefined
      || state.removing !== undefined || signal.aborted || unavailable()) return
    const view = state.view
    update({ phase: 'ready', view, busy: 'install' })
    try {
      const preview = source === 'zip' || source === '7z'
        ? await api.knowledgeSkills!.installZip()
        : await api.knowledgeSkills!.installDirectory()
      if (signal.aborted) return
      // The shared project view can change while the picker is open. Never publish
      // the view captured before the await over a newer lock.
      const latest = currentView() ?? view
      update(preview === null ? { phase: 'ready', view: latest } : { phase: 'ready', view: latest, install: preview })
    } catch (cause) {
      if (signal.aborted) return
      update({ phase: 'ready', view: currentView() ?? view, error: errorMessage('读取安装内容失败', cause) })
    }
  }

  async function mutate(
    operation: KnowledgeSkillOperation,
    action: (client: NonNullable<Partial<KnowledgeSkillsApi>['knowledgeSkills']>) => Promise<KnowledgeSkillsView>,
  ): Promise<boolean> {
    if (state === undefined || state.phase !== 'ready' || state.busy !== undefined || signal.aborted || unavailable()) return false
    const view = state.view
    update({ phase: 'ready', view, busy: operation })
    try {
      const result = await action(api.knowledgeSkills!)
      if (signal.aborted) return false
      update({ phase: 'ready', view: result })
      return true
    } catch (cause) {
      if (signal.aborted) return false
      update({ phase: 'ready', view: currentView() ?? view, error: errorMessage('操作失败', cause) })
      return false
    }
  }

  return {
    /** Keep the controller's operation state on the same view another panel just published. */
    syncView(view: KnowledgeSkillsView): void {
      if (signal.aborted) return
      state = state?.phase === 'ready' ? { ...state, view } : { phase: 'ready', view }
    },

    async load(): Promise<void> {
      if (signal.aborted || state?.phase === 'loading' || (state?.phase === 'ready' && state.busy !== undefined)) return
      if (unavailable()) return
      update({ phase: 'loading' })
      try {
        const view = await api.knowledgeSkills!.list()
        if (!signal.aborted) update({ phase: 'ready', view })
      } catch (cause) {
        if (!signal.aborted) update({ phase: 'error', message: errorMessage('读取项目知识库 Skill 失败', cause) })
      }
    },

    async installZip(): Promise<void> {
      await prepareInstall('zip')
    },

    async installDirectory(): Promise<void> {
      await prepareInstall('directory')
    },

    async confirmInstall(): Promise<void> {
      if (state === undefined || state.phase !== 'ready' || state.busy !== undefined || state.install === undefined) return
      const view = state.view
      const install = state.install
      update({ phase: 'ready', view, busy: 'install', install })
      try {
        const result = await api.knowledgeSkills!.confirmInstall(install.token)
        if (signal.aborted) return
        update({ phase: 'ready', view: result, notice: `已安装 ${install.title}。` })
      } catch (cause) {
        if (signal.aborted) return
        update({ phase: 'ready', view: currentView() ?? view, install, error: errorMessage('安装失败', cause) })
      }
    },

    async cancelInstall(): Promise<void> {
      if (state === undefined || state.phase !== 'ready' || state.install === undefined) return
      const install = state.install
      update({ phase: 'ready', view: currentView() ?? state.view })
      try {
        await api.knowledgeSkills!.cancelInstall(install.token)
      } catch { /* The pending install expires on its own. */ }
    },

    async pin(skill: KnowledgeSkillView): Promise<void> {
      const before = currentView()
      if (before === undefined || hasPin(before, skill)) return
      const ok = await mutate('pin', client => client.pin({
        projectRoot,
        skillId: skill.skillId,
        version: skill.version,
        contentFingerprint: skill.contentFingerprint,
      }))
      if (!ok) return
      const after = currentView()
      if (after !== undefined) {
        update({ phase: 'ready', view: after, notice: hasPin(after, skill) ? '已锁定到当前工程。' : '锁定回执未确认，请重新读取。' })
      }
    },

    async unpin(skill: KnowledgeSkillView): Promise<void> {
      const before = currentView()
      if (before === undefined || !hasPin(before, skill)) return
      const ok = await mutate('unpin', client => client.unpin({ projectRoot, skillId: skill.skillId }))
      if (!ok) return
      const after = currentView()
      if (after !== undefined) {
        update({ phase: 'ready', view: after, notice: hasPin(after, skill) ? '解锁回执未确认，请重新读取。' : '已解除当前工程锁定。' })
      }
    },

    async remove(skill: KnowledgeSkillView): Promise<void> {
      const view = currentView()
      if (view === undefined || state?.phase !== 'ready' || state.busy !== undefined
        || state.install !== undefined || state.removing !== undefined) return
      if (hasPin(view, skill)) {
        update({ phase: 'ready', view, error: '请先解除当前工程的版本锁定，再移除本机内容。' })
        return
      }
      update({ phase: 'ready', view, removing: skill })
    },

    async confirmRemove(): Promise<void> {
      if (state === undefined || state.phase !== 'ready' || state.busy !== undefined || state.removing === undefined) return
      const view = state.view
      const skill = state.removing
      update({ phase: 'ready', view, busy: 'remove', removing: skill })
      try {
        const result = await api.knowledgeSkills!.remove({ projectRoot, skillId: skill.skillId, version: skill.version })
        if (signal.aborted) return
        update({
          phase: 'ready', view: result,
          notice: result.installed.some(row => row.skillId === skill.skillId && row.version === skill.version)
            ? '移除回执未确认，请重新读取。' : '已从本机内容库移除。',
        })
      } catch (cause) {
        if (signal.aborted) return
        update({ phase: 'ready', view: currentView() ?? view, removing: skill, error: errorMessage('移除失败', cause) })
      }
    },

    async cancelRemove(): Promise<void> {
      if (state === undefined || state.phase !== 'ready' || state.removing === undefined) return
      update({ phase: 'ready', view: state.view })
    },

    async forgetOfflineProject(opId: string): Promise<void> {
      const view = currentView()
      if (view === undefined || view.offlineProjects?.some(project => project.opId === opId) !== true) return
      await mutate('forget-project', async client => (await client.forgetOfflineProject({ projectRoot, opId })) ?? view)
    },
  }
}

function targetText(skill: KnowledgeSkillView): string | undefined {
  const target = skill.target
  if (target === undefined) return undefined
  const kind = typeof target['kind'] === 'string' ? target['kind'] : undefined
  const series = typeof target['series'] === 'string' ? target['series'] : undefined
  const part = typeof target['part'] === 'string' ? target['part'] : undefined
  const parts = Array.isArray(target['parts'])
    ? target['parts'].filter((value): value is string => typeof value === 'string')
    : []
  return [kind, series ?? part, ...parts].filter(value => value !== undefined && value !== '').join(' · ')
}

function capabilityText(skill: KnowledgeSkillView): string | undefined {
  return skill.capabilities === undefined || skill.capabilities.length === 0 ? undefined : skill.capabilities.join(', ')
}

export function KnowledgeInstallDialog({ preview, busy, error, onCancel, onConfirm }: {
  preview: KnowledgeSkillInstallPreview
  busy: boolean
  error: string | undefined
  onCancel: () => void
  onConfirm: () => void
}) {
  const titleId = useId()
  const target = [preview.target, preview.parts?.join(', ')].filter(value => value !== undefined && value !== '').join(' · ')
  return createPortal(
    <div className={`${css.modalBackdrop} mcu-overlay`}
      onMouseDown={event => { if (event.target === event.currentTarget && !busy) onCancel() }}
      onKeyDown={event => { if (event.key === 'Escape' && !busy) onCancel() }}>
      <section className={css.modal} role="dialog" aria-modal="true" aria-labelledby={titleId}>
        <p className={css.modalEyebrow}>知识库 Skill</p>
        <h3 id={titleId}>安装 {preview.title}</h3>
        <p className={css.modalLead}>安装到本机用户目录，当前工程不会自动锁定。</p>
        <dl className={css.modalMeta}>
          <dt>Skill</dt><dd><code>{preview.skillId}@{preview.version}</code></dd>
          {preview.packageId === undefined ? null : <><dt>知识包</dt><dd><code>{preview.packageId}</code></dd></>}
          {target === '' ? null : <><dt>目标</dt><dd>{target}</dd></>}
          {preview.capabilities.length === 0 ? null : <><dt>覆盖能力</dt><dd>{preview.capabilities.join(' · ')}</dd></>}
          {preview.contentFingerprint === undefined ? null : <><dt>内容指纹</dt><dd><code>{preview.contentFingerprint}</code></dd></>}
          <dt>来源</dt><dd>{preview.source === 'download' ? '在线目录' : preview.source === 'zip' || preview.source === '7z' ? '归档文件' : '本地目录'}</dd>
        </dl>
        <p className={css.modalStatus}><span className={css.modalCheck} aria-hidden="true">✓</span> 内容校验通过</p>
        {error === undefined ? null : <p className={css.detailsError} role="alert">{error}</p>}
        <div className={css.modalActions}>
          <button type="button" disabled={busy} onClick={onCancel} autoFocus>取消</button>
          <button type="button" className={css.primary} disabled={busy} onClick={onConfirm}>
            {busy ? '安装中…' : '安装'}
          </button>
        </div>
      </section>
    </div>,
    document.body,
  )
}

function KnowledgeRemoveDialog({ skill, busy, error, onCancel, onConfirm }: {
  skill: KnowledgeSkillView
  busy: boolean
  error: string | undefined
  onCancel: () => void
  onConfirm: () => void
}) {
  const titleId = useId()
  return createPortal(
    <div className={`${css.modalBackdrop} mcu-overlay`}
      onMouseDown={event => { if (event.target === event.currentTarget && !busy) onCancel() }}
      onKeyDown={event => { if (event.key === 'Escape' && !busy) onCancel() }}>
      <section className={css.modal} role="dialog" aria-modal="true" aria-labelledby={titleId}>
        <p className={css.modalEyebrow}>本机内容库</p>
        <h3 id={titleId}>移除 {skill.title ?? skill.skillId}？</h3>
        <p className={css.modalLead}>从本机用户目录删除这个版本，不会修改工程文件。工程或会话仍在引用时，Host 会拒绝移除。</p>
        <dl className={css.modalMeta}>
          <dt>Skill</dt><dd><code>{skill.skillId}@{skill.version}</code></dd>
        </dl>
        {error === undefined ? null : <p className={css.detailsError} role="alert">{error}</p>}
        <div className={css.modalActions}>
          <button type="button" disabled={busy} onClick={onCancel} autoFocus>取消</button>
          <button type="button" className={css.danger} disabled={busy} onClick={onConfirm}>
            {busy ? '移除中…' : '移除'}
          </button>
        </div>
      </section>
    </div>,
    document.body,
  )
}

function SkillRow({ skill, view, busy, actions }: {
  skill: KnowledgeSkillView
  view: KnowledgeSkillsView
  busy: KnowledgeSkillOperation | undefined
  actions: ReturnType<typeof createKnowledgeSkillsActions>
}) {
  const pinned = hasPin(view, skill)
  const working = busy !== undefined
  return (
    <article className={css.skillRow}>
      <div className={css.skillTitle}>
        <h3>{skill.title ?? skill.skillId}</h3>
        {pinned ? (
          <span className={css.skillBadges}>
            <span className={`${css.badge} ${css.badgeOk}`}>工程已锁定</span>
          </span>
        ) : null}
      </div>
      <dl className={css.definition}>
        <dt>Skill</dt><dd><code>{skill.skillId}@{skill.version}</code></dd>
        {skill.packageId === undefined ? null : <><dt>知识包</dt><dd><code>{skill.packageId}</code></dd></>}
        {targetText(skill) === undefined ? null : <><dt>目标</dt><dd>{targetText(skill)}</dd></>}
        {capabilityText(skill) === undefined ? null : <><dt>覆盖能力</dt><dd>{capabilityText(skill)}</dd></>}
        <dt>安装时间</dt><dd>{new Date(skill.installedAt).toLocaleString()}</dd>
      </dl>
      {skill.problem === undefined ? null : <p className={css.detailsError}>安装内容校验失败：{skill.problem}</p>}
      <div className={css.skillActions}>
        {pinned ? (
          <button type="button" disabled={working} onClick={() => void actions.unpin(skill)}>解除工程锁定</button>
        ) : (
          <button type="button" disabled={working || skill.problem !== undefined} onClick={() => void actions.pin(skill)}>锁定到当前工程</button>
        )}
        <button type="button" disabled={working || pinned} onClick={() => void actions.remove(skill)}>从本机移除</button>
      </div>
    </article>
  )
}

export function ProjectKnowledgeSkillsCard({ projectRoot, view: sharedView, onViewChange }: {
  projectRoot: string | undefined
  view?: KnowledgeSkillsView | undefined
  onViewChange?: ((view: KnowledgeSkillsView) => void) | undefined
}) {
  const [state, setState] = useState<KnowledgeSkillsState>(() => sharedView === undefined
    ? { phase: 'loading' } : { phase: 'ready', view: sharedView })
  const [actions, setActions] = useState<ReturnType<typeof createKnowledgeSkillsActions>>()
  const headingId = useId()
  const onViewChangeRef = useRef(onViewChange)
  onViewChangeRef.current = onViewChange

  useLayoutEffect(() => {
    if (projectRoot === undefined) return
    const abort = new AbortController()
    const controller = createKnowledgeSkillsActions(projectRoot, window.mcuDesktop?.mcu ?? {}, abort.signal, next => {
      setState(next)
      if (next.phase === 'ready' && next.busy === undefined && next.install === undefined && next.removing === undefined) {
        onViewChangeRef.current?.(next.view)
      }
    }, sharedView)
    setActions(controller)
    if (sharedView === undefined) void controller.load()
    return () => { abort.abort() }
  }, [projectRoot])

  useEffect(() => {
    if (sharedView === undefined) return
    actions?.syncView(sharedView)
    setState(current => current.phase === 'ready'
      ? { ...current, view: sharedView }
      : { phase: 'ready', view: sharedView })
  }, [actions, sharedView])

  const view = state.phase === 'ready' ? state.view : undefined
  const busy = state.phase === 'ready' ? state.busy : undefined
  const install = state.phase === 'ready' ? state.install : undefined
  const removing = state.phase === 'ready' ? state.removing : undefined
  const working = busy !== undefined

  return (
    <section className={css.card} aria-labelledby={headingId}>
      <div className={css.cardHeader}>
        <h2 id={headingId}>项目知识库 Skill</h2>
        {projectRoot === undefined ? null : (
          <div className={css.cardHeaderActions}>
            <button type="button" disabled={actions === undefined || working || state.phase === 'loading'}
              onClick={() => void actions?.installDirectory()}>安装目录</button>
            <button type="button" disabled={actions === undefined || working || state.phase === 'loading'}
              onClick={() => void actions?.installZip()}>安装归档</button>
            <button type="button" disabled={actions === undefined || working || state.phase === 'loading'}
              onClick={() => void actions?.load()}>重新读取</button>
          </div>
        )}
      </div>
      {projectRoot === undefined ? <p className={css.subtle} role="status">等待当前工程就绪。</p>
        : state.phase === 'loading' ? <p className={css.subtle} role="status">正在读取本机知识库 Skill…</p>
          : state.phase === 'error' ? <p className={css.detailsError} role="alert">{state.message}</p>
            : null}
      {state.phase === 'ready' && state.error !== undefined && install === undefined && removing === undefined
        ? <p className={css.detailsError} role="alert">{state.error}</p> : null}
      {state.phase === 'ready' && state.notice !== undefined ? <p className={css.subtle} role="status">{state.notice}</p> : null}
      {view?.lockProblem === undefined ? null : (
        <p className={css.detailsError}>工程知识锁不可用：{view.lockProblem}</p>
      )}
      {view?.recoveryProblem === undefined ? null : (
        <p className={css.detailsError} role="alert">知识库恢复尚未完成。{view.recoveryProblem}</p>
      )}
      {view === undefined || actions === undefined ? null : (
        <>
          <p className={css.subtle}>
            内容安装在本机用户目录；工程只在 <code>mcustudio.json</code> 保存版本锁定。安装后需单独锁定到当前工程，新会话才会使用该版本。
            {view.targets.length === 0 ? '' : ` 当前工程声明了 ${view.targets.length} 个知识目标。`}
          </p>
          {view.installed.length === 0 ? <p className={css.subtle}>本机尚未安装知识库 Skill。可以选择包含 <code>manifest.json</code> 的目录、7z 或 ZIP 安装。</p> : (
            <div className={css.skillList}>
              {view.installed.map(skill => (
                <SkillRow key={`${skill.skillId}@${skill.version}`} skill={skill} view={view} busy={busy}
                  actions={actions} />
              ))}
            </div>
          )}
          {view.offlineProjects === undefined || view.offlineProjects.length === 0 ? null : (
            <div className={css.skillList}>
              <h3>离线工程登记</h3>
              {view.offlineProjects.map(project => (
                <article key={project.opId} className={css.skillRow}>
                  <p><code>{project.projectRoot}</code></p>
                  <p>{project.pins.map(pin => `${pin.skillId}@${pin.version}`).join('、')}</p>
                  <div className={css.skillActions}>
                    <button type="button" disabled={working} onClick={() => void actions.forgetOfflineProject(project.opId)}>
                      解除离线工程登记
                    </button>
                  </div>
                </article>
              ))}
            </div>
          )}
          <p className={css.subtle}>
            卸载只在本机内容库执行；工程锁定、会话快照或在途查询仍引用该版本时应先解除引用。
          </p>
        </>
      )}
      {install === undefined ? null : (
        <KnowledgeInstallDialog
          preview={install}
          busy={busy === 'install'}
          error={state.phase === 'ready' ? state.error : undefined}
          onCancel={() => void actions?.cancelInstall()}
          onConfirm={() => void actions?.confirmInstall()}
        />
      )}
      {removing === undefined ? null : (
        <KnowledgeRemoveDialog
          skill={removing}
          busy={busy === 'remove'}
          error={state.phase === 'ready' ? state.error : undefined}
          onCancel={() => void actions?.cancelRemove()}
          onConfirm={() => void actions?.confirmRemove()}
        />
      )}
    </section>
  )
}
