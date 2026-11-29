import { useId, useLayoutEffect, useRef, useState } from 'react'
import type { CodingKnowledgeAction, CodingKnowledgeResult } from '@agent-desktop/desktop-protocol'
import type { KnowledgeSkillView, KnowledgeSkillsView } from '../../../src/knowledge-skills-contract.js'
import type { McuDesktopApi } from '../api'
import { KnowledgeQueryPreview } from './KnowledgeQueryPreview'
import css from './WorkspacePanels.module.css'

export type KnowledgeSkillsApi = Pick<McuDesktopApi['mcu'], 'knowledgeSkills'>
type KnowledgeSkillOperation = 'install' | 'pin' | 'unpin' | 'authorize' | 'remove' | 'forget-project'

export type KnowledgeSkillsState =
  | { phase: 'loading' }
  | { phase: 'error'; message: string }
  | {
    phase: 'ready'
    view: KnowledgeSkillsView
    busy?: KnowledgeSkillOperation
    error?: string
    notice?: string
  }

function errorMessage(prefix: string, cause: unknown): string {
  return cause instanceof Error && cause.message !== '' ? `${prefix}。${cause.message}` : `${prefix}。`
}

function hasPin(view: KnowledgeSkillsView, skill: Pick<KnowledgeSkillView, 'skillId' | 'version' | 'contentFingerprint'>): boolean {
  return view.project.some(pin => pin.skillId === skill.skillId && pin.version === skill.version
    && pin.contentFingerprint === skill.contentFingerprint)
}

function installed(view: KnowledgeSkillsView, skill: Pick<KnowledgeSkillView, 'skillId' | 'version'>): KnowledgeSkillView | undefined {
  return view.installed.find(row => row.skillId === skill.skillId && row.version === skill.version)
}

export function createKnowledgeSkillsActions(
  projectRoot: string,
  api: Partial<KnowledgeSkillsApi>,
  signal: AbortSignal,
  render: (state: KnowledgeSkillsState) => void,
  confirm: (message: string) => boolean = message => typeof window !== 'undefined' && window.confirm(message),
) {
  let state: KnowledgeSkillsState | undefined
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

  async function mutate(
    operation: KnowledgeSkillOperation,
    action: (client: NonNullable<Partial<KnowledgeSkillsApi>['knowledgeSkills']>) => Promise<KnowledgeSkillsView>,
    confirmMessage?: string,
  ): Promise<boolean> {
    if (state === undefined || state.phase !== 'ready' || state.busy !== undefined || signal.aborted || unavailable()) return false
    const view = state.view
    if (confirmMessage !== undefined && !confirm(confirmMessage)) return false
    update({ phase: 'ready', view, busy: operation })
    try {
      const result = await action(api.knowledgeSkills!)
      if (signal.aborted) return false
      update({ phase: 'ready', view: result })
      return true
    } catch (cause) {
      if (signal.aborted) return false
      update({ phase: 'ready', view, error: errorMessage('操作失败', cause) })
      return false
    }
  }

  return {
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
      const view = currentView()
      if (view === undefined) return
      await mutate('install', async client => (await client.installZip()) ?? view)
    },

    async installDirectory(): Promise<void> {
      const view = currentView()
      if (view === undefined) return
      await mutate('install', async client => (await client.installDirectory()) ?? view)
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

    async authorize(skill: KnowledgeSkillView, execute: boolean): Promise<void> {
      if (execute && !skill.reviewed) {
        const view = currentView()
        if (view === undefined) return
        update({ phase: 'ready', view, error: '该版本没有受信审阅记录，只能读取文档，不能执行查询。' })
        return
      }
      const ok = await mutate('authorize', client => client.authorize({
        projectRoot, skillId: skill.skillId, version: skill.version, contentFingerprint: skill.contentFingerprint, execute,
      }), execute
        ? `确认允许 ${skill.skillId}@${skill.version} 执行 query.cjs？查询以当前用户权限运行，请先核对版本、指纹和许可。`
        : `撤销 ${skill.skillId}@${skill.version} 的执行授权？新查询会立即被拒绝。`)
      if (!ok) return
      const after = currentView()
      if (after === undefined) return
      const row = installed(after, skill)
      if (row !== undefined) {
        update({
          phase: 'ready', view: after,
          notice: row.executeAuthorized === execute
            ? (execute ? '已授权执行；新会话查询前仍会核对受信审阅记录。' : '已撤销执行授权。')
            : '执行授权回执未确认，请重新读取。',
        })
      }
    },

    async authorizeDocuments(skill: KnowledgeSkillView, documents: boolean): Promise<void> {
      await mutate('authorize', client => client.authorize({
        projectRoot, skillId: skill.skillId, version: skill.version, contentFingerprint: skill.contentFingerprint, documents,
      }), documents ? `允许读取 ${skill.skillId}@${skill.version} 的文档？`
        : `撤销 ${skill.skillId}@${skill.version} 的文档读取授权？后续文档和证据读取会被拒绝。`)
    },

    async remove(skill: KnowledgeSkillView): Promise<void> {
      const view = currentView()
      if (view === undefined) return
      if (hasPin(view, skill)) {
        update({ phase: 'ready', view, error: '请先解除当前工程的版本锁定，再移除本机内容。' })
        return
      }
      const ok = await mutate('remove', client => client.remove({
        projectRoot, skillId: skill.skillId, version: skill.version,
      }), `从本机内容库移除 ${skill.skillId}@${skill.version}？会话快照仍引用时不应卸载。`)
      if (!ok) return
      const after = currentView()
      if (after !== undefined && state?.phase === 'ready' && state.error === undefined) {
        update({
          phase: 'ready', view: after,
          notice: installed(after, skill) === undefined ? '已从本机内容库移除。' : '移除回执未确认，请重新读取。',
        })
      }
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

type Preview = (action: CodingKnowledgeAction) => Promise<CodingKnowledgeResult>

function SkillRow({ skill, view, busy, actions, preview }: {
  skill: KnowledgeSkillView
  view: KnowledgeSkillsView
  busy: KnowledgeSkillOperation | undefined
  actions: ReturnType<typeof createKnowledgeSkillsActions>
  preview: Preview | undefined
}) {
  const pinned = hasPin(view, skill)
  const working = busy !== undefined
  return (
    <article className={css.skillRow}>
      <div className={css.skillTitle}>
        <h3>{skill.title ?? skill.skillId}</h3>
        <span className={css.skillBadges}>
          {pinned ? <span className={`${css.badge} ${css.badgeOk}`}>工程已锁定</span> : null}
          <span className={css.badge}>{skill.documentsAuthorized ? '已授权读取文档' : '文档读取已撤权'}</span>
          {skill.executeAuthorized
            ? <span className={`${css.badge} ${css.badgeOk}`}>已授权执行</span>
            : <span className={`${css.badge} ${css.badgeWarn}`}>未授权执行</span>}
          {skill.reviewed
            ? <span className={`${css.badge} ${css.badgeOk}`}>受信审阅已命中</span>
            : <span className={`${css.badge} ${css.badgeWarn}`}>无受信审阅</span>}
          {skill.integrity === 'docs-only' ? <span className={css.badge}>目录未加写保护</span> : null}
        </span>
      </div>
      <dl className={css.definition}>
        <dt>Skill</dt><dd><code>{skill.skillId}@{skill.version}</code></dd>
        {skill.packageId === undefined ? null : <><dt>知识包</dt><dd><code>{skill.packageId}</code></dd></>}
        <dt>内容指纹</dt><dd><code>{skill.contentFingerprint}</code></dd>
        {targetText(skill) === undefined ? null : <><dt>目标</dt><dd>{targetText(skill)}</dd></>}
        {capabilityText(skill) === undefined ? null : <><dt>覆盖能力</dt><dd>{capabilityText(skill)}</dd></>}
        {skill.license === undefined ? null : <><dt>许可</dt><dd>{skill.license}</dd></>}
        {skill.review === undefined ? null : (
          <><dt>受信审阅</dt><dd>{skill.review.reviewer} · {new Date(skill.review.reviewedAt).toLocaleString()}</dd></>
        )}
        <dt>分发</dt><dd>{skill.distribution === 'local_only' ? '仅限本机使用' : '可分发'}</dd>
        <dt>安装时间</dt><dd>{new Date(skill.installedAt).toLocaleString()}</dd>
      </dl>
      {skill.problem === undefined ? null : <p className={css.detailsError}>安装内容校验失败：{skill.problem}</p>}
      <div className={css.skillActions}>
        <button type="button" disabled={working || skill.problem !== undefined && !skill.documentsAuthorized}
          onClick={() => void actions.authorizeDocuments(skill, !skill.documentsAuthorized)}>
          {skill.documentsAuthorized ? '撤销文档授权' : '授权读取文档'}
        </button>
        {pinned ? (
          <button type="button" disabled={working} onClick={() => void actions.unpin(skill)}>解除工程锁定</button>
        ) : (
          <button type="button" disabled={working || skill.problem !== undefined} onClick={() => void actions.pin(skill)}>锁定到当前工程</button>
        )}
        {skill.executeAuthorized ? (
          <button type="button" disabled={working} onClick={() => void actions.authorize(skill, false)}>撤销执行授权</button>
        ) : (
          <button type="button" disabled={working || !skill.reviewed || skill.problem !== undefined}
            onClick={() => void actions.authorize(skill, true)}>
            授权执行查询
          </button>
        )}
        <button type="button" disabled={working || pinned} onClick={() => void actions.remove(skill)}>从本机移除</button>
      </div>
      {pinned && skill.executeAuthorized && skill.reviewed && skill.problem === undefined && preview !== undefined
        ? <KnowledgeQueryPreview pin={{ skillId: skill.skillId, version: skill.version, contentFingerprint: skill.contentFingerprint }} run={preview} />
        : null}
    </article>
  )
}

export function ProjectKnowledgeSkillsCard({ projectRoot, preview }: { projectRoot: string | undefined; preview?: Preview | undefined }) {
  const [state, setState] = useState<KnowledgeSkillsState>({ phase: 'loading' })
  const actions = useRef<ReturnType<typeof createKnowledgeSkillsActions>>()
  const headingId = useId()

  useLayoutEffect(() => {
    if (projectRoot === undefined) return
    const abort = new AbortController()
    const controller = createKnowledgeSkillsActions(projectRoot, window.mcuDesktop?.mcu ?? {}, abort.signal, setState,
      message => window.confirm(message))
    actions.current = controller
    void controller.load()
    return () => {
      abort.abort()
      actions.current = undefined
    }
  }, [projectRoot])

  const view = state.phase === 'ready' ? state.view : undefined
  const busy = state.phase === 'ready' ? state.busy : undefined
  const working = busy !== undefined

  return (
    <section className={css.card} aria-labelledby={headingId}>
      <div className={css.cardHeader}>
        <h2 id={headingId}>项目知识库 Skill</h2>
        {projectRoot === undefined ? null : (
          <div className={css.cardHeaderActions}>
            <button type="button" disabled={working || state.phase === 'loading'}
              onClick={() => void actions.current?.installDirectory()}>安装目录</button>
            <button type="button" disabled={working || state.phase === 'loading'}
              onClick={() => void actions.current?.installZip()}>安装 ZIP</button>
            <button type="button" disabled={working || state.phase === 'loading'}
              onClick={() => void actions.current?.load()}>重新读取</button>
          </div>
        )}
      </div>
      {projectRoot === undefined ? <p className={css.subtle} role="status">等待当前工程就绪。</p>
        : state.phase === 'loading' ? <p className={css.subtle} role="status">正在读取本机知识库 Skill…</p>
          : state.phase === 'error' ? <p className={css.detailsError} role="alert">{state.message}</p>
            : null}
      {state.phase === 'ready' && state.error !== undefined ? <p className={css.detailsError} role="alert">{state.error}</p> : null}
      {state.phase === 'ready' && state.notice !== undefined ? <p className={css.subtle} role="status">{state.notice}</p> : null}
      {view?.reviewProblem === undefined ? null : (
        <p className={css.detailsError}>受信审阅记录不可用：{view.reviewProblem} 所有版本只能读取文档，不能执行查询。</p>
      )}
      {view?.lockProblem === undefined ? null : (
        <p className={css.detailsError}>工程知识锁不可用：{view.lockProblem}</p>
      )}
      {view?.recoveryProblem === undefined ? null : (
        <p className={css.detailsError} role="alert">知识库恢复尚未完成。{view.recoveryProblem}</p>
      )}
      {view === undefined ? null : (
        <>
          <p className={css.subtle}>
            内容安装在本机用户目录；工程只在 <code>mcustudio.json</code> 保存版本锁定。安装后需单独锁定到当前工程，新会话才会使用该版本。
            {view.targets.length === 0 ? '' : ` 当前工程声明了 ${view.targets.length} 个知识目标。`}
          </p>
          {view.installed.length === 0 ? <p className={css.subtle}>本机尚未安装知识库 Skill。可以选择包含 <code>manifest.json</code> 的目录或 ZIP 安装。</p> : (
            <div className={css.skillList}>
              {view.installed.map(skill => (
                <SkillRow key={`${skill.skillId}@${skill.version}`} skill={skill} view={view} busy={busy}
                  actions={actions.current!} preview={preview} />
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
                    <button type="button" disabled={working} onClick={() => void actions.current?.forgetOfflineProject(project.opId)}>
                      解除离线工程登记
                    </button>
                  </div>
                </article>
              ))}
            </div>
          )}
          <p className={css.subtle}>
            卸载只在本机内容库执行；工程锁定、会话快照或在途查询仍引用该版本时应先解除引用。仅文档授权不代表允许执行 <code>query.cjs</code>。
          </p>
        </>
      )}
    </section>
  )
}
