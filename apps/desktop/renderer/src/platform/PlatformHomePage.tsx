/**
 * MCU Studio 平台入口与工程概览。
 *
 * 视觉按设计原型 V-01 实现；数据只读取主进程已登记的工程、构建配置、工具与
 * 操作记录。工程资料中的硬件目标和 SDK/Pack 声明来自用户登记。
 */
import { Fragment, useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type FormEvent, type ReactNode } from 'react'
import type { BuildSummaryView } from '@agent-desktop/desktop-protocol'
import {
  PROJECT_DETAIL_LONG_TEXT_LIMIT, PROJECT_DETAIL_TEXT_LIMIT,
  type DeclarationDraft, type HardwareDraft, type ProjectDetails, type ProjectDetailsPatch,
} from '../../../src/project-details'
import type { OverviewBuildConfig, OverviewInfo, PlatformProject } from '../api'
import { BuildPage } from '../build/BuildPage'
import type { PlatformQuitView } from '../../../src/platform-quit-review.js'
import { PlatformQuitReview } from './PlatformQuitReview'
import { PlatformKnowledgePage } from './PlatformKnowledgePage'
import { studioSessionList, studioWorkspace, type StudioSessionCatalog, type StudioWorkspace } from './studio-sessions'
import css from './PlatformHomePage.module.css'

type NavId = 'home' | 'overview' | 'project' | 'session' | 'knowledge' | 'execution'
type SectionId = Exclude<NavId, 'session'>

const EMPTY_HARDWARE: HardwareDraft = {
  part: '',
  packageName: '',
  board: '',
  note: '',
  wire: false,
  target: false,
}

const EMPTY_DECLARATION: DeclarationDraft = {
  sdk: '',
  hal: '',
  pack: '',
  macros: '',
  note: '',
}

interface DetailsEditor {
  project: string
  opener: HTMLButtonElement
  patch: ProjectDetailsPatch
}

function detailsProjectKey(overview: OverviewInfo | undefined): string | undefined {
  return overview === undefined ? undefined : JSON.stringify([overview.projectId, overview.root])
}

function declaredFact(value: string, fallback = '尚未提供') {
  return value === ''
    ? <span className={css.subtle}>{fallback}</span>
    : <>{value}<small>用户登记于 mcustudio.json</small></>
}

const NAV: ReadonlyArray<{ id: NavId; symbol: string; label: string }> = [
  { id: 'home', symbol: '⌂', label: '平台首页' },
  { id: 'overview', symbol: '▣', label: '工程概览' },
  { id: 'project', symbol: '▧', label: '工程资料' },
  { id: 'session', symbol: '◫', label: '开发会话' },
  { id: 'knowledge', symbol: '▤', label: '知识库' },
  { id: 'execution', symbol: '▷', label: '构建与设备' },
]

const overviewRoute = typeof window !== 'undefined' && window.location.hash.replace(/^#\/?/u, '') === 'overview'

function baseName(path: string): string {
  return path.split(/[\\/]/u).filter(Boolean).at(-1) ?? path
}

function configLabel(item: OverviewBuildConfig): string {
  return `${item.displayName}@${item.revision}`
}

function recentLabel(record: BuildSummaryView | undefined): string {
  if (record === undefined) return '无记录或未取得'
  return `${record.shortId} · ${record.lifecycleLabel}${record.outcomeLabel === undefined ? '' : ` · ${record.outcomeLabel}`}${record.hexAvailable ? ' · 可用 HEX' : ''}`
}

function badgeClass(kind: 'ok' | 'warn' | 'bad' | undefined): string {
  const base = css.badge ?? ''
  return kind === 'ok' ? `${base} ${css.badgeOk ?? ''}`
    : kind === 'warn' ? `${base} ${css.badgeWarn ?? ''}`
      : kind === 'bad' ? `${base} ${css.badgeBad ?? ''}`
        : base
}

function PlatformSectionPage(props: {
  page: SectionId
  projectName: string
  projectRoot: string
  externalRoots: readonly string[]
  overview?: OverviewInfo
  records: readonly BuildSummaryView[]
  recordsKnown: boolean
  declaration: DeclarationDraft
  canEditDetails: boolean
  projects: readonly PlatformProject[]
  activeRoot: string
  canSwitchProjects: boolean
  submitting: boolean
  switching: boolean
  onOpenDeclaration: (opener: HTMLButtonElement) => void
  onSubmitBuild: () => void
  onSelectProject: (root: string) => void
  onOpenSessionFor: (root: string) => void
  onRefresh: () => void
  onBack: () => void
  onOpenBuild: () => void
  onOpenDetail: (operationId: string) => void
  onOpenSession: () => void
}) {
  if (props.page === 'home') {
    return (
      <>
        <div className={css.pageHeading}>
          <div>
            <div className={css.eyebrow}>PLATFORM / 本机工程入口</div>
            <h1>平台首页</h1>
            <p>从已登记工程进入概览、资料、构建记录或开发会话。</p>
          </div>
          <div className={css.headingActions}>
            <button type="button" onClick={props.onRefresh}>刷新列表</button>
          </div>
        </div>
        <section className={css.card}>
          <div className={css.cardHeader}>
            <h2>已登记工程</h2>
            <span className={css.subtle}>{props.projects.length} 个</span>
          </div>
          <p className={css.subtle}>工程列表只来自主进程登记；不扫描任意目录。</p>
          {props.projects.length === 0 ? (
            <div className={css.empty}>
              <div className={css.emptySymbol} aria-hidden="true">⌂</div>
              <h2>还没有已登记工程</h2>
              <p>打开一个工程目录后，它会出现在这里。</p>
            </div>
          ) : (
            <div className={css.configGrid}>
              {props.projects.map(project => {
                const isActive = project.root.toLowerCase() === props.activeRoot.toLowerCase()
                return (
                  <article key={project.root} className={css.configCard} data-platform-project-card={project.root}>
                    <div className={css.cardHeader}>
                      <h3>{project.displayName}</h3>
                      <span className={badgeClass(isActive ? 'ok' : project.open ? 'ok' : undefined)}>
                        {isActive ? '当前工程' : project.open ? '窗口已打开' : '已登记'}
                      </span>
                    </div>
                    <dl className={css.definition}>
                      <dt>工程根</dt>
                      <dd><code>{project.root}</code></dd>
                      <dt>构建配置</dt>
                      <dd>
                        {project.configLabel === '' ? <span className={css.subtle}>没有可用的默认配置</span> : <code>{project.configLabel}</code>}
                        {project.configError === undefined ? null : <small>{project.configError}</small>}
                      </dd>
                      <dt>最近构建</dt>
                      <dd>{recentLabel(project.recent)}</dd>
                    </dl>
                    <div className={css.actions}>
                      <button type="button" onClick={() => props.onSelectProject(project.root)} disabled={props.switching || !props.canSwitchProjects}>
                        {props.switching ? '切换中…' : '切换为当前工程'}
                      </button>
                      <button type="button" onClick={() => props.onOpenSessionFor(project.root)} disabled={!isActive || props.switching}>
                        进入开发会话
                      </button>
                      {isActive && project.recent !== undefined ? (
                        <button type="button" onClick={() => props.onOpenDetail(project.recent?.operationId ?? '')}>最近构建详情</button>
                      ) : null}
                    </div>
                    {isActive ? null : <p className={css.sectionNote}>进入开发会话前先把该工程切换为当前工程；当前平台仍只保持一个活动工程。</p>}
                  </article>
                )
              })}
            </div>
          )}
          <p className={css.sectionNote}>当前平台只保持一个活动工程；切换工程后，开发会话和构建提交都归属新的当前工程。</p>
        </section>
        <div className={css.footnote}>平台首页只展示主进程已经登记的工程；切换为当前工程时才替换活动 Host。</div>
      </>
    )
  }
  if (props.page === 'project') {
    const declared = props.declaration
    const hasDeclaration = props.overview?.details?.declaration !== undefined
    return (
      <>
        <div className={css.pageHeading}>
          <div>
            <div className={css.eyebrow}>PROJECT DATA / 工程资料与依赖</div>
            <h1>工程资料</h1>
            <p>工程位置、构建配置、SDK/Pack 声明与本机工具分开记录。</p>
          </div>
          <div className={css.headingActions}>
            <button type="button" onClick={event => {
              event.currentTarget.closest('main')?.focus()
              props.onBack()
            }}>← 返回工程概览</button>
          </div>
        </div>
        <section className={css.card}>
          <h2>工程与构建配置</h2>
          <dl className={css.definition}>
            <dt>工程</dt>
            <dd>{props.projectName === '' ? '尚未登记' : props.projectName}</dd>
            <dt>工程根</dt>
            <dd><code>{props.projectRoot === '' ? '未取得' : props.projectRoot}</code></dd>
            <dt>工程身份</dt>
            <dd><code>{props.overview?.projectId ?? '未取得'}</code><small>用于隔离操作记录与构建配置</small></dd>
            <dt>构建配置</dt>
            <dd>
              {(props.overview?.configs ?? []).length === 0
                ? <span className={css.subtle}>未登记</span>
                : (props.overview?.configs ?? []).map(config => (
                  <div key={config.id} style={{ marginBottom: 8 }}>
                    <strong>{config.displayName}</strong>{config.default ? ' · 工程默认' : ''}
                    <small>{config.entryType} · {config.entryPath} · target {config.target} · {config.toolchain}</small>
                  </div>
                ))}
            </dd>
          </dl>
        </section>
        <section className={css.card}>
          <div className={css.cardHeader}>
            <h2>SDK / Pack 声明</h2>
            <div className={css.cardHeaderActions}>
              <span className={badgeClass(hasDeclaration ? 'ok' : 'warn')}>
                {hasDeclaration ? '已登记' : '尚未登记'}
              </span>
              <button
                type="button"
                disabled={!props.canEditDetails}
                onClick={event => props.onOpenDeclaration(event.currentTarget)}
              >登记声明</button>
            </div>
          </div>
          <dl className={css.definition}>
            <dt>SDK 发布版</dt>
            <dd>{declaredFact(declared.sdk)}</dd>
            <dt>HAL 组件版</dt>
            <dd>{declaredFact(declared.hal)}</dd>
            <dt>工程声明 Pack</dt>
            <dd>{declaredFact(declared.pack)}</dd>
            <dt>构建宏</dt>
            <dd>{declaredFact(declared.macros, '尚未登记')}</dd>
            <dt>实际编译依赖</dt>
            <dd><span className={css.subtle}>尚无本工程记录</span><small>不沿用其他工程的历史结果；声明不等于实际使用</small></dd>
          </dl>
          {declared.note === '' ? null : <p className={`${css.sectionNote} ${css.detailsNote}`}>声明依据：{declared.note}</p>}
          <p className={css.sectionNote}>实际使用的 SDK / Pack 与宏以构建输入和日志为准。</p>
        </section>
        <section className={css.card}>
          <h2>本机工具与监测范围</h2>
          <dl className={css.definition}>
            <dt>本机工具</dt>
            <dd>
              {props.overview?.tool === undefined
                ? <span className={css.subtle}>{props.overview?.toolError ?? '尚未读取到本机绑定'}</span>
                : <><code>{props.overview.tool.version}</code><small>{props.overview.tool.path}</small></>}
            </dd>
            <dt>工作目录</dt>
            <dd>
              {props.overview?.configs?.[0] === undefined
                ? <span className={css.subtle}>未登记</span>
                : <code>{props.overview.configs[0].workdir}</code>}
            </dd>
            <dt>外部监测根</dt>
            <dd>
              {props.externalRoots.length === 0
                ? <span className={css.subtle}>未登记</span>
                : props.externalRoots.map(root => <code key={root} style={{ display: 'block' }}>{root}</code>)}
            </dd>
          </dl>
        </section>
      </>
    )
  }
  if (props.page === 'knowledge') return <PlatformKnowledgePage onBack={props.onBack} />
  const defaultConfig = props.overview?.configs?.find(config => config.default)
    ?? props.overview?.configs?.find(config => config.id === props.overview?.defaultBuildConfigId)
    ?? props.overview?.configs?.[0]
  const recent = props.records[0]
  const tool = props.overview?.tool
  const activeRecord = props.records.find(record => (
    record.lifecycle === 'waiting'
    || record.lifecycle === 'awaiting_confirmation'
    || record.lifecycle === 'running'
    || record.lifecycle === 'stopping'
  ))
  return (
    <>
      <div className={css.pageHeading}>
        <div>
          <div className={css.eyebrow}>EXECUTION / 构建与板级反馈</div>
          <h1>构建与设备</h1>
          <p>原工具链与原工程，关联输入、产物、实际设备和运行观测。</p>
        </div>
        <div className={css.headingActions}>
          <button type="button" onClick={props.onOpenBuild} disabled={props.switching}>构建记录</button>
          <button type="button" className={css.primary} onClick={props.onOpenSession} disabled={props.switching}>进入开发会话</button>
          <button type="button" onClick={props.onBack}>← 返回工程概览</button>
        </div>
      </div>
      {activeRecord === undefined ? null : (
        <div className={`${css.alert} ${css.alertInfo}`} role="status">
          <strong>{activeRecord.shortId} · {activeRecord.lifecycleLabel}</strong>
          {activeRecord.outcomeLabel === undefined ? '' : ` · ${activeRecord.outcomeLabel}`}
          {' '}
          <button type="button" onClick={() => props.onOpenDetail(activeRecord.operationId)}>处理这条构建</button>
        </div>
      )}
      <div className={css.configGrid}>
        <section className={css.card}>
          <div className={css.cardHeader}>
            <h2>01 / 构建固件</h2>
            <span className={badgeClass(defaultConfig === undefined ? 'warn' : 'ok')}>
              {defaultConfig === undefined ? '缺少配置' : '已登记'}
            </span>
          </div>
          <dl className={css.definition}>
            <dt>当前配置</dt>
            <dd>
              {defaultConfig === undefined
                ? <span className={css.subtle}>尚未登记工程默认配置</span>
                : <><code>{configLabel(defaultConfig)}</code><small>{defaultConfig.displayName}</small></>}
            </dd>
            <dt>原生入口</dt>
            <dd>
              {defaultConfig === undefined
                ? <span className={css.subtle}>未取得</span>
                : <><code>{defaultConfig.entryPath}</code><small>{defaultConfig.entryType} · target {defaultConfig.target}</small></>}
            </dd>
            <dt>工作目录</dt>
            <dd>{defaultConfig === undefined ? <span className={css.subtle}>未取得</span> : <code>{defaultConfig.workdir}</code>}</dd>
            <dt>本机工具</dt>
            <dd>
              {tool === undefined
                ? <span className={css.subtle}>{props.overview?.toolError ?? '尚未读取到本机绑定'}</span>
                : <><code>{tool.version}</code><small>{tool.path}</small></>}
            </dd>
            <dt>最近构建</dt>
            <dd>
              {recent === undefined
                ? <span className={css.subtle}>还没有构建记录</span>
                : <>{recent.shortId} · {recent.lifecycleLabel}{recent.outcomeLabel === undefined ? '' : ` · ${recent.outcomeLabel}`}</>}
            </dd>
          </dl>
          <div className={css.actions}>
            <button type="button" className={css.primary} onClick={props.onSubmitBuild} disabled={props.submitting || props.switching || defaultConfig === undefined}>
              {props.submitting ? '正在提交…' : '发起构建'}
            </button>
            <button type="button" onClick={props.onOpenBuild} disabled={props.switching}>构建记录</button>
            <button type="button" onClick={props.onOpenSession} disabled={props.switching}>进入开发会话</button>
          </div>
          <p className={css.sectionNote}>发起后打开构建记录页，由用户在页面上核对实际命令与范围后再确认派发；本页不自行派发。</p>
        </section>
        <section className={css.card}>
          <div className={css.cardHeader}>
            <h2>02 / 指定设备烧录</h2>
            <span className={badgeClass('warn')}>待接入</span>
          </div>
          <dl className={css.definition}>
            <dt>产物身份</dt>
            <dd><span className={css.subtle}>没有当前可用产物</span><small>不把记录编号或 DEMO 标识当作实际文件 Hash</small></dd>
            <dt>目标板</dt>
            <dd><span className={css.subtle}>尚未提供</span><small>等待工程资料页登记硬件目标</small></dd>
            <dt>探针实例</dt>
            <dd><span className={css.subtle}>未枚举</span><small>页面不连接或检测设备</small></dd>
            <dt>烧录计划</dt>
            <dd><span className={css.subtle}>尚无记录</span><small>设备接入后再生成</small></dd>
          </dl>
          <div className={css.actions}>
            <button type="button" disabled>开始烧录</button>
            <button type="button" disabled>选择设备</button>
          </div>
          <p className={css.sectionNote}>设备枚举、烧录与运行观测尚未接入；页面不会把历史设备信息当作当前连接状态。</p>
        </section>
      </div>
      <section className={css.card}>
        <div className={css.cardHeader}>
          <h2>最近构建</h2>
          <span className={css.subtle}>{props.records.length} 条</span>
        </div>
        {props.records.length === 0 ? (
          <p className={css.recentEmpty}>
            {props.recordsKnown ? '还没有构建记录。从开发会话的构建入口发起后会出现在这里。' : '构建记录读取失败，不能视为没有记录。'}
          </p>
        ) : (
          <div className={css.recentList}>
            {props.records.map(record => (
              <div key={record.operationId} className={css.recentRow} data-platform-operation={record.operationId}>
                <code>{record.shortId}</code>
                <span className={css.subtle}>{record.configLabel}</span>
                <span>{record.lifecycleLabel}</span>
                {record.outcomeLabel === undefined ? null : <span>{record.outcomeLabel}</span>}
                {record.hexAvailable ? <span className={badgeClass('ok')}>可用 HEX</span> : null}
                <span className={css.recentSpacer} />
                <button type="button" onClick={() => props.onOpenDetail(record.operationId)}>查看详情</button>
              </div>
            ))}
          </div>
        )}
      </section>
      <section className={css.card}>
        <h2>工程资料与监测范围</h2>
        <dl className={css.definition}>
          <dt>工程</dt>
          <dd>{props.projectName === '' ? '尚未登记' : props.projectName}</dd>
          <dt>外部监测根</dt>
          <dd>
            {props.externalRoots.length === 0
              ? <span className={css.subtle}>未登记</span>
              : props.externalRoots.map(root => <code key={root} style={{ display: 'block' }}>{root}</code>)}
            <small>构建输入边界以操作 Host 的开始/结束快照为准</small>
          </dd>
          <dt>硬件目标与设备</dt>
          <dd><span className={css.subtle}>尚未接入</span><small>料号、封装、板卡、接线和探针不从构建配置推断</small></dd>
        </dl>
      </section>
      <div className={css.footnote}>本页的构建入口只负责导航；派发、产物确认和设备操作仍以操作 Host 与后续切片为准。</div>
    </>
  )
}

function ProjectDetailsDialog({ editor, onDismiss, onSaved }: {
  editor: DetailsEditor
  onDismiss: () => void
  onSaved: (details: ProjectDetails) => void
}) {
  const dialogRef = useRef<HTMLDialogElement>(null)
  const submitRef = useRef<HTMLButtonElement>(null)
  const errorRef = useRef<HTMLParagraphElement>(null)
  const savingRef = useRef(false)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string>()
  const { hardware, declaration } = editor.patch
  const titleId = hardware === undefined ? 'declaration-dialog-title' : 'hardware-dialog-title'

  useLayoutEffect(() => {
    const dialog = dialogRef.current
    if (dialog === null) return
    const main = editor.opener.closest('main')
    dialog.showModal()
    dialog.querySelector('input')?.focus()
    return () => {
      dialog.close()
      if (editor.opener.isConnected && !editor.opener.disabled) editor.opener.focus()
      else if (main?.isConnected) main.focus()
    }
  }, [editor.opener])

  useEffect(() => {
    if (error !== undefined) errorRef.current?.focus()
  }, [error])

  const submit = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault()
    if (savingRef.current) return
    const fields = new FormData(event.currentTarget)
    const field = (name: string): string => String(fields.get(name) ?? '')
    const patch: ProjectDetailsPatch = hardware === undefined
      ? { declaration: { sdk: field('sdk'), hal: field('hal'), pack: field('pack'), macros: field('macros'), note: field('note') } }
      : { hardware: {
          part: field('part'), packageName: field('packageName'), board: field('board'), note: field('note'),
          wire: fields.has('wire'), target: fields.has('target'),
        } }
    savingRef.current = true
    submitRef.current?.focus()
    setSaving(true)
    setError(undefined)
    try {
      const details = await window.mcuDesktop.mcu.saveProjectDetails(patch)
      if (dialogRef.current !== null) onSaved(details)
    } catch (saveError) {
      if (dialogRef.current !== null) {
        setError(saveError instanceof Error ? `保存失败：${saveError.message}` : '工程资料保存失败，请重试。')
      }
    } finally {
      savingRef.current = false
      if (dialogRef.current !== null) setSaving(false)
    }
  }

  return (
    <dialog
      ref={dialogRef}
      className={`${css.modal} ${css.detailsDialog}`}
      aria-labelledby={titleId}
      data-hardware-dialog={hardware === undefined ? undefined : ''}
      data-declaration-dialog={declaration === undefined ? undefined : ''}
      onCancel={event => {
        event.preventDefault()
        if (!savingRef.current) onDismiss()
      }}
    >
      <div className={css.modalHeader}>
        <h2 id={titleId}>{hardware === undefined ? '登记 SDK / Pack 声明' : '核对目标与 UART 接线'}</h2>
        <button type="button" className={css.textButton} disabled={saving} aria-label="关闭" onClick={onDismiss}>×</button>
      </div>
      <p className={css.subtle}>
        {hardware === undefined
          ? '声明保存到 mcustudio.json。实际使用以构建输入和日志为准。'
          : '已知项和勾选结果保存到 mcustudio.json。实际连接需独立检查。'}
      </p>
      <form onSubmit={event => { void submit(event) }}>
        <fieldset className={css.detailsFields} disabled={saving}>
          {hardware !== undefined ? (
            <>
              <div className={css.formGrid}>
                <label className={css.field}>
                  完整料号
                  <input name="part" defaultValue={hardware.part} maxLength={PROJECT_DETAIL_TEXT_LIMIT} placeholder="尚未提供" />
                  <small>以用户提供的料号为准</small>
                </label>
                <label className={css.field}>
                  封装
                  <input name="packageName" defaultValue={hardware.packageName} maxLength={PROJECT_DETAIL_TEXT_LIMIT} placeholder="待确认" />
                  <small>有独立封装证据时填写</small>
                </label>
                <label className={css.field}>
                  板卡版本
                  <input name="board" defaultValue={hardware.board} maxLength={PROJECT_DETAIL_TEXT_LIMIT} placeholder="尚未提供" />
                </label>
                <label className={css.field}>
                  更正依据
                  <input name="note" defaultValue={hardware.note} maxLength={PROJECT_DETAIL_LONG_TEXT_LIMIT} placeholder="可选，记录来源或更正依据" />
                </label>
              </div>
              <div className={css.evidenceBox}>
                <strong>UART 路径（历史示例）</strong>
                <p>USART2，CH340 / COM8，TXD → PA3，RXD → PA2。板载 VCP 的 PA9/PA10 是另一条候选路径。</p>
              </div>
              <label className={css.checkbox}>
                <input name="target" type="checkbox" defaultChecked={hardware.target} />
                <span>记录本轮硬件适用范围，未填封装仍保留「待确认」</span>
              </label>
              <label className={css.checkbox}>
                <input name="wire" type="checkbox" defaultChecked={hardware.wire} />
                <span>记录本轮使用上述 COM8 / PA2、PA3 路径，并核对共地、3.3V TTL</span>
              </label>
            </>
          ) : (
            <>
              <div className={css.formGrid}>
                <label className={css.field}>
                  SDK 发布版
                  <input name="sdk" defaultValue={declaration.sdk} maxLength={PROJECT_DETAIL_TEXT_LIMIT} placeholder="例如 Firmware V1.1.4" />
                </label>
                <label className={css.field}>
                  HAL 组件版
                  <input name="hal" defaultValue={declaration.hal} maxLength={PROJECT_DETAIL_TEXT_LIMIT} placeholder="例如 1.0.0" />
                </label>
                <label className={css.field}>
                  工程声明 Pack
                  <input name="pack" defaultValue={declaration.pack} maxLength={PROJECT_DETAIL_TEXT_LIMIT} placeholder="例如 Puya.PY32F0xx_DFP 1.2.6" />
                </label>
                <label className={css.field}>
                  构建宏
                  <input name="macros" defaultValue={declaration.macros} maxLength={PROJECT_DETAIL_LONG_TEXT_LIMIT} placeholder="例如 USE_HAL_DRIVER · PY32F072xB" />
                </label>
              </div>
              <label className={css.field}>
                声明依据
                <input name="note" defaultValue={declaration.note} maxLength={PROJECT_DETAIL_LONG_TEXT_LIMIT} placeholder="可选，记录来源或登记依据" />
              </label>
            </>
          )}
        </fieldset>
        {error === undefined ? null : <p ref={errorRef} className={css.detailsError} role="alert" tabIndex={-1}>{error}</p>}
        <div className={css.actions}>
          <button ref={submitRef} type="submit" className={css.primary} aria-disabled={saving}>{saving ? '正在保存…' : '保存到工程'}</button>
          <button type="button" disabled={saving} onClick={onDismiss}>取消</button>
        </div>
      </form>
    </dialog>
  )
}

interface StudioNavigation {
  workspaces: readonly StudioWorkspace[]
  archivedIds: readonly string[]
  catalog: StudioSessionCatalog
  loading: boolean
  unavailable: boolean
  panel?: ReactNode
  conversation: boolean
  showPlatform: () => void
  openSession: (root: string, sessionId: string) => void
  newSession: (root: string) => Promise<void>
}

export function PlatformHomePage({ studio }: { studio?: StudioNavigation } = {}) {
  const inStudioWindow = studio !== undefined
  const [projects, setProjects] = useState<readonly PlatformProject[]>([])
  const [overview, setOverview] = useState<OverviewInfo>()
  const [records, setRecords] = useState<readonly BuildSummaryView[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string>()
  const [notice, setNotice] = useState<string>()
  const [activeNav, setActiveNav] = useState<SectionId>('overview')
  const [sessionsExpanded, setSessionsExpanded] = useState(false)
  const [openingSession, setOpeningSession] = useState(false)
  const sessionsListId = useId()
  const [buildRecords, setBuildRecords] = useState<{ operationId?: string }>()
  const mainPanel = useRef<HTMLElement>(null)
  const [quitView, setQuitView] = useState<PlatformQuitView | null>(null)
  const exitButton = useRef<HTMLButtonElement | null>(null)
  const wasReviewingQuit = useRef(false)
  const [detailsEditor, setDetailsEditor] = useState<DetailsEditor>()
  const detailsVersion = useRef(0)
  const [submitting, setSubmitting] = useState(false)
  const [switching, setSwitching] = useState(false)
  const [recordsKnown, setRecordsKnown] = useState(true)
  const loadSeq = useRef(0)

  const load = useCallback(async (): Promise<void> => {
    const seq = (loadSeq.current += 1)
    setLoading(true)
    try {
      const api = window.mcuDesktop.mcu
      const listed = await api.platform.info()
      if (seq !== loadSeq.current) return
      setProjects(listed)
      const detailsReadVersion = detailsVersion.current
      const [infoResult, buildsResult] = await Promise.allSettled([
        api.overviewInfo(),
        api.listOperations({ limit: 8 }),
      ])
      if (seq !== loadSeq.current) return
      const failures: string[] = []
      if (infoResult.status === 'fulfilled') {
        const next = infoResult.value
        const staleDetails = detailsReadVersion !== detailsVersion.current
        setOverview(current => staleDetails && current?.details !== undefined && detailsProjectKey(current) === detailsProjectKey(next)
          ? { ...next, details: current.details }
          : next)
      } else failures.push(infoResult.reason instanceof Error ? infoResult.reason.message : '工程信息读取失败')
      if (buildsResult.status === 'fulfilled') {
        setRecords(buildsResult.value.records)
        setRecordsKnown(true)
      } else {
        setRecordsKnown(false)
        failures.push(buildsResult.reason instanceof Error ? buildsResult.reason.message : '构建记录读取失败')
      }
      setError(failures.length === 0 ? undefined : failures.join('；'))
    } catch (loadError) {
      if (seq !== loadSeq.current) return
      setError(loadError instanceof Error ? loadError.message : '读取平台工程失败')
    } finally {
      if (seq === loadSeq.current) setLoading(false)
    }
  }, [])

  useEffect(() => { void load() }, [load])

  useEffect(() => {
    if (overviewRoute) return
    const platform = window.mcuDesktop.mcu.platform
    let disposed = false
    let viewChanged = false
    const unbindProject = platform.onProjectChange(() => {
      setBuildRecords(undefined)
      setSessionsExpanded(false)
      setActiveNav('overview')
      setOverview(undefined)
      setRecords([])
      setRecordsKnown(false)
      void load()
    })
    const unbindQuit = platform.onQuitView(view => {
      viewChanged = true
      setQuitView(view)
      if (view?.phase === 'confirm') setActiveNav('home')
    })
    void platform.quitState().then(view => {
      if (!disposed && !viewChanged && view !== null) {
        setQuitView(view)
        setActiveNav('home')
      }
    }).catch(() => { /* A platform window can be closing before the initial state is read. */ })
    return () => {
      disposed = true
      unbindProject()
      unbindQuit()
    }
  }, [load])

  const reviewingQuit = quitView !== null
  useLayoutEffect(() => {
    if (!reviewingQuit && wasReviewingQuit.current) exitButton.current?.focus()
    wasReviewingQuit.current = reviewingQuit
  }, [reviewingQuit])

  useEffect(() => {
    const refreshOnFocus = (): void => { void load() }
    window.addEventListener('focus', refreshOnFocus)
    return () => window.removeEventListener('focus', refreshOnFocus)
  }, [load])

  useEffect(() => {
    if (inStudioWindow) return
    const previous = document.title
    document.title = 'MCU Studio'
    return () => { document.title = previous }
  }, [inStudioWindow])

  const detailsProject = detailsProjectKey(overview)
  const hardware = overview?.details?.hardware ?? EMPTY_HARDWARE
  const declaration = overview?.details?.declaration ?? EMPTY_DECLARATION
  const canEditDetails = detailsProject !== undefined && overview?.configError === undefined && !switching
  const detailsView = quitView === null && buildRecords === undefined ? activeNav : undefined

  useEffect(() => {
    setDetailsEditor(current => current !== undefined && current.project === detailsProject
      && detailsView === (current.patch.hardware === undefined ? 'project' : 'overview') ? current : undefined)
  }, [detailsProject, detailsView])

  const active = projects.find(project => project.root.toLowerCase() === overview?.root.toLowerCase())
    ?? (overview === undefined ? projects.find(project => project.open) ?? projects[0] : undefined)
  const sessionRoot = overview?.root
  const sessionWorkspace = studioWorkspace(studio?.workspaces ?? [], sessionRoot)
  const { rows: sessionRows, selectedId: selectedSessionId } = studioSessionList(
    sessionWorkspace, studio?.catalog ?? { byId: {} }, studio?.archivedIds ?? [],
  )
  const showStudioPanel = studio?.panel != null && !switching && quitView === null && buildRecords === undefined
    && (!studio.conversation || sessionWorkspace !== undefined)
  const showConversation = showStudioPanel && studio?.conversation === true
  const name = overview?.displayName ?? active?.displayName ?? (overview === undefined ? '' : baseName(overview.root))
  const defaultConfig = overview?.configs?.find(config => config.default)
    ?? overview?.configs?.find(config => config.id === overview.defaultBuildConfigId)
    ?? overview?.configs?.[0]
  const recent = records[0] ?? active?.recent
  const tool = overview?.tool
  const activeTitle = activeNav === 'home' ? '平台首页'
    : activeNav === 'project' ? '工程资料'
      : activeNav === 'knowledge' ? '知识库'
        : activeNav === 'execution' ? '构建与设备' : '工程概览'

  const run = async (action: () => Promise<unknown>, message: string): Promise<void> => {
    try {
      await action()
      setNotice(message)
      setError(undefined)
    } catch (actionError) {
      setNotice(undefined)
      setError(actionError instanceof Error ? actionError.message : message)
    }
  }

  const pickSession = (sessionId: string): void => {
    if (studio === undefined || sessionRoot === undefined || switching || openingSession) return
    try {
      studio.openSession(sessionRoot, sessionId)
      setBuildRecords(undefined)
      setError(undefined)
      setNotice(undefined)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '打开开发会话失败')
    }
  }

  const createSession = async (): Promise<void> => {
    if (studio === undefined || sessionRoot === undefined || switching || openingSession) return
    setOpeningSession(true)
    setError(undefined)
    try {
      await studio.newSession(sessionRoot)
      setBuildRecords(undefined)
      setNotice(undefined)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '新建开发会话失败')
    } finally {
      setOpeningSession(false)
    }
  }

  const openSession = (root: string | undefined): void => {
    if (root === undefined) return
    if (studio !== undefined) {
      setSessionsExpanded(true)
      if (sessionWorkspace === undefined || studioWorkspace([sessionWorkspace], root) === undefined) return
      const row = sessionRows.find(session => session.id === selectedSessionId) ?? sessionRows[0]
      if (row !== undefined) pickSession(row.id)
      return
    }
    void (async () => {
      try {
        const focused = await window.mcuDesktop.mcu.platform.focusProject(root)
        if (focused) {
          setNotice('已聚焦当前工程窗口。')
          setError(undefined)
          return
        }
        const opened = await window.mcuDesktop.mcu.platform.openSession(root)
        if (!opened) throw new Error('开发会话窗口未打开；请稍后重试。')
        setNotice('已打开该工程的开发会话。')
        setError(undefined)
        void load()
      } catch (actionError) {
        setError(actionError instanceof Error ? actionError.message : '打开开发会话失败')
      }
    })()
  }

  const openOverview = (root: string | undefined): void => {
    if (root === undefined) return
    if (inStudioWindow) {
      studio.showPlatform()
      setBuildRecords(undefined)
      setActiveNav('overview')
      return
    }
    void run(
      () => window.mcuDesktop.mcu.platform.openOverview(root),
      '已打开该工程的概览窗口。',
    )
  }

  const selectProject = (root: string): void => {
    if (switching || openingSession) return
    setSwitching(true)
    setError(undefined)
    void (async () => {
      try {
        const selected = await window.mcuDesktop.mcu.platform.selectProject(root)
        if (!selected) throw new Error('切换工程失败')
        await load()
        setActiveNav('overview')
        setNotice('已切换平台工程。')
      } catch (switchError) {
        setError(switchError instanceof Error ? switchError.message : '切换工程失败')
      } finally {
        setSwitching(false)
      }
    })()
  }

  const pickProject = async (kind: 'directory' | 'file'): Promise<void> => {
    if (switching || openingSession) return
    setSwitching(true)
    setError(undefined)
    setNotice(undefined)
    try {
      if (await window.mcuDesktop.mcu.platform.pickProject(kind)) {
        await load()
        setActiveNav('overview')
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '打开工程失败')
    } finally {
      setSwitching(false)
    }
  }

  const openDetail = (root: string | undefined, operationId: string): void => {
    if (root === undefined) return
    if (inStudioWindow) {
      setBuildRecords({ operationId })
      return
    }
    void run(
      () => window.mcuDesktop.mcu.platform.openBuild(root, operationId),
      '已打开构建详情。',
    )
  }

  const openBuildRecords = (): void => {
    if (inStudioWindow) setBuildRecords({})
    else void run(async () => {
      if (!await window.mcuDesktop.mcu.openBuildWindow()) throw new Error('构建记录未打开')
    }, '已打开构建记录。')
  }

  const openDetails = (opener: HTMLButtonElement, patch: ProjectDetailsPatch): void => {
    if (!canEditDetails || detailsProject === undefined) return
    setDetailsEditor({ project: detailsProject, opener, patch })
  }

  const submitBuild = async (): Promise<void> => {
    setSubmitting(true)
    setError(undefined)
    setNotice(undefined)
    try {
      const api = window.mcuDesktop.mcu
      const projectRoot = active?.root
      if (projectRoot === undefined) throw new Error('尚未登记工程')
      if (!inStudioWindow && active?.open !== true) {
        const opened = await api.platform.openSession(projectRoot)
        if (!opened) throw new Error('开发会话窗口未打开')
        setNotice('已打开开发会话；进入会话后可再次发起构建。')
        void load()
        return
      }
      const config = await api.configInfo()
      if (config.available !== true || config.configId === undefined || config.revision === undefined) {
        throw new Error(config.reason ?? '构建配置不可用')
      }
      const receipt = await api.submitBuild({
        configId: config.configId,
        revision: config.revision,
        requestId: `req-${crypto.randomUUID()}`,
      })
      if (inStudioWindow) setBuildRecords({ operationId: receipt.operationId })
      else if (!await api.openBuildWindow(receipt.operationId)) throw new Error('构建记录窗口未打开')
      setNotice(`已提交 ${receipt.operationId}；请在构建记录中核对计划后再确认派发。`)
      await load()
    } catch (submitError) {
      setNotice(undefined)
      setError(submitError instanceof Error ? submitError.message : '提交构建失败')
    } finally {
      setSubmitting(false)
    }
  }

  const chooseNav = (id: NavId): void => {
    if (id === 'session') {
      if (studio === undefined) openSession(active?.root)
      else setSessionsExpanded(expanded => !expanded)
      return
    }
    studio?.showPlatform()
    setBuildRecords(undefined)
    setActiveNav(id)
    setNotice(undefined)
  }

  const exitApp = (): void => {
    void window.mcuDesktop.mcu.platform.requestQuit().catch((cause: unknown) => {
      setError(cause instanceof Error ? cause.message : '退出应用失败')
    })
  }

  return (
    <div className={css.shell} data-platform-home="" data-project-overview="" data-platform-in-window={inStudioWindow || undefined}>
      <aside className={css.sidebar} aria-label="主导航" {...(quitView === null ? {} : { inert: '' })}>
        <div className={css.brand}>
          <span className={css.brandMark}>M</span>
          <div>
            MCU Studio
            <small>从工程，到实板</small>
          </div>
        </div>
        <div className={css.workspaceLabel}>工作区</div>
        <nav className={css.nav}>
          {NAV.filter(item => !overviewRoute || item.id !== 'knowledge').map(item => {
            const disclosure = item.id === 'session' && inStudioWindow
            const current = !showStudioPanel && activeNav === item.id
            return (
              <Fragment key={item.id}>
                <button
                  type="button"
                  className={`${css.navButton} ${current || (disclosure && showConversation) ? css.navButtonActive : ''}`}
                  aria-current={current ? 'page' : undefined}
                  aria-expanded={disclosure ? sessionsExpanded : undefined}
                  aria-controls={disclosure ? sessionsListId : undefined}
                  disabled={switching}
                  onClick={() => chooseNav(item.id)}
                >
                  <span className={css.navSymbol} aria-hidden="true">{item.symbol}</span>
                  {item.label}
                  {disclosure ? <span className={css.sessionChevron} aria-hidden="true">{sessionsExpanded ? '▾' : '▸'}</span> : null}
                </button>
                {disclosure ? (
                  <div id={sessionsListId} className={css.sessionList} hidden={!sessionsExpanded}
                    role="group" aria-label="当前工程会话">
                    {studio?.unavailable === true ? <span role="status">暂时无法读取会话</span>
                      : switching || studio?.loading === true || (loading && sessionRoot === undefined) ? <span role="status">正在读取会话…</span>
                        : sessionRows.length === 0 ? <span>{sessionRoot === undefined ? '请先打开工程' : '暂无会话'}</span>
                          : sessionRows.map(session => (
                            <button key={session.id} type="button" title={session.title} data-studio-session={session.id}
                              aria-current={showConversation && session.id === selectedSessionId ? 'page' : undefined}
                              disabled={openingSession}
                              onClick={() => pickSession(session.id)}>
                              {session.title}
                            </button>
                          ))}
                    {sessionWorkspace === undefined || switching ? null : (
                      <button type="button" disabled={openingSession || studio?.unavailable === true}
                        onClick={() => void createSession()}>{openingSession ? '正在打开会话…' : '+ 新建会话'}</button>
                    )}
                  </div>
                ) : null}
              </Fragment>
            )
          })}
        </nav>
        <div className={css.sidebarProject}>
          <span className={css.subtle}>当前工程</span>
          <strong>{name === '' ? '尚未登记工程' : name}</strong>
          <code>{overview === undefined && active === undefined ? '等待工程登记' : `工程 · ${baseName(overview?.root ?? active?.root ?? '')}`}</code>
          <div className={css.sidebarBadge}>
            <span className={badgeClass(active?.open === true ? 'ok' : undefined)}>
              {active?.open === true ? '工程窗口已打开' : '平台入口 · 单窗口'}
            </span>
          </div>
        </div>
        {projects.length > 1 ? (
          <div className={css.projectList}>
            <div className={css.projectListTitle}>已登记工程 · {projects.length}</div>
            {projects.map(project => (
              <button
                key={project.root}
                type="button"
                className={`${css.projectListRow} ${project.root === active?.root ? css.projectListRowCurrent : ''}`}
                title={project.root}
                disabled={switching || openingSession || overviewRoute}
                onClick={() => selectProject(project.root)}
              >
                {project.displayName}
              </button>
            ))}
          </div>
        ) : null}
        <div className={css.sidebarBottom}>
          {overviewRoute ? null : (
            <button type="button" ref={exitButton} onClick={exitApp}>退出应用</button>
          )}
          <span><span className={css.statusDot} />本地工程</span>
          <small>构建结论以操作记录为准</small>
        </div>
      </aside>

      <div className={css.workspace} data-studio-content={showStudioPanel || undefined}>
        {showStudioPanel ? (
          <main className={css.studioPanel}>
            {error === undefined ? null : <div className={`${css.alert} ${css.alertError}`} role="alert">{error}</div>}
            {studio?.panel}
          </main>
        ) : <>
        <header className={css.topbar} {...(quitView === null ? {} : { inert: '' })}>
          <div className={css.breadcrumb}>
            <span>工作区</span>
            <span className={css.breadcrumbSep}>/</span>
            <strong>{activeTitle}</strong>
            {name === '' ? null : <><span className={css.breadcrumbSep}>/</span><span>{name}</span></>}
          </div>
          <div className={css.topbarActions}>
            {overviewRoute ? null : (
              <>
                <button type="button" disabled={switching || openingSession} onClick={() => void pickProject('directory')}>打开工程目录</button>
                <button type="button" disabled={switching || openingSession} onClick={() => void pickProject('file')}>打开工程文件</button>
              </>
            )}
            <span className={css.topbarLabel}>工程默认</span>
            <span className={css.configPill} title={defaultConfig === undefined ? '尚未登记构建配置' : configLabel(defaultConfig)}>
              <span className={css.configPillDot} />
              {defaultConfig?.displayName ?? active?.configLabel ?? '尚未登记'}
            </span>
            <button type="button" onClick={() => void load()} disabled={loading}>刷新</button>
            <button type="button" onClick={openBuildRecords} disabled={switching}>构建记录</button>
            <button type="button" className={css.primary} onClick={() => openSession(active?.root)} disabled={switching || active === undefined}>
              进入开发会话
            </button>
            <span className={css.avatar} aria-label="本地用户">本</span>
          </div>
        </header>

        <div className={css.contextSummary}>
          <span>工程 <strong>{name === '' ? '尚未登记' : name}</strong></span>
          <span>构建配置 <strong>{defaultConfig?.displayName ?? '尚未登记'}</strong></span>
          <span>本机工具 <strong>{tool === undefined ? '未取得' : tool.version}</strong></span>
          <span>最近构建：<strong>{recentLabel(recent)}</strong></span>
        </div>

        <main className={css.main} ref={mainPanel} tabIndex={-1}>
          {loading && active === undefined ? <p className={css.loading}>正在读取工程…</p> : null}
          {error === undefined ? null : <div className={`${css.alert} ${css.alertError}`} role="alert">{error}</div>}
          {notice === undefined ? null : <div className={`${css.alert} ${css.alertInfo}`} role="status">{notice}</div>}

          {quitView !== null ? <PlatformQuitReview key={quitView.id} view={quitView} /> : buildRecords !== undefined ? (
            <div className={css.buildRecords}>
              <BuildPage key={buildRecords.operationId ?? 'all'} operationId={buildRecords.operationId} onBack={() => {
                setBuildRecords(undefined)
                mainPanel.current?.focus()
                void load()
              }} />
            </div>
          ) : activeNav === 'overview' ? (
            active === undefined && !loading ? (
              <section className={css.card}>
                <h2>还没有登记工程</h2>
                <p className={css.subtle}>打开一个固件工程目录后，平台入口会显示工程位置、构建配置和最近构建。</p>
                <div className={css.actions}>
                  <button type="button" className={css.primary} onClick={() => void load()}>重新读取</button>
                </div>
              </section>
            ) : (
              <>
              <div className={css.pageHeading}>
                <div>
                  <div className={css.eyebrow}>PROJECT / 工程入口与目标</div>
                  <h1>{name === '' ? '读取工程…' : name}</h1>
                  <p>一个工程一个窗口；会话与构建配置在工程内分别保存。</p>
                </div>
                <div className={css.headingActions}>
                  <button type="button" onClick={() => openOverview(active?.root)} disabled={active === undefined || switching}>工程概览</button>
                </div>
              </div>

              <section className={css.card} data-platform-project={active?.root ?? ''}>
                <div className={css.cardHeader}>
                  <h2>工程位置</h2>
                  <button type="button" onClick={() => void load()} disabled={loading}>重新读取</button>
                </div>
                <dl className={css.definition}>
                  <dt>工程根</dt>
                  <dd>
                    <code>{overview?.root ?? active?.root ?? '未取得'}</code>
                    <small>来源：本机工程登记；页面不重新推断路径身份</small>
                  </dd>
                  <dt>工程身份</dt>
                  <dd>
                    <code>{overview?.projectId ?? active?.projectId ?? '未取得'}</code>
                    <small>由工程根生成，用于隔离操作记录与构建配置</small>
                  </dd>
                  <dt>打开的工程文件</dt>
                  <dd>{overview?.openedFile === undefined ? '从工程目录进入' : <code>{overview.openedFile}</code>}</dd>
                  <dt>构建入口</dt>
                  <dd>{defaultConfig === undefined ? '尚未登记构建配置' : <code>{defaultConfig.entryPath}</code>}</dd>
                  <dt>构建工作目录</dt>
                  <dd>
                    {defaultConfig === undefined
                      ? <span className={css.subtle}>尚未登记构建配置</span>
                      : <><code>{defaultConfig.workdir}</code><small>{defaultConfig.displayName} · 工程默认配置</small></>}
                  </dd>
                  <dt>外部监测根</dt>
                  <dd>
                    {(overview?.externalRoots ?? []).length === 0
                      ? <span className={css.subtle}>未登记</span>
                      : (overview?.externalRoots ?? []).map(root => <code key={root} style={{ display: 'block' }}>{root}</code>)}
                  </dd>
                </dl>
                {overview?.configError === undefined ? null : <p className={css.alertError}>工程配置：{overview.configError}</p>}
                <p className={css.subtle}>
                  工程默认：{defaultConfig === undefined ? '未登记' : configLabel(defaultConfig)} · <span data-platform-recent="">最近构建：{recentLabel(recent)}</span>
                </p>
                <div className={css.actions}>
                  <button type="button" onClick={() => openOverview(active?.root)} disabled={switching}>工程概览</button>
                  <button type="button" onClick={() => openSession(active?.root)} disabled={switching}>打开会话</button>
                  {recent === undefined ? null : (
                    <button type="button" onClick={() => openDetail(active?.root, recent.operationId)} disabled={switching}>查看最近构建</button>
                  )}
                </div>
                <p className={css.sectionNote}>平台入口只读取登记信息；打开另一工程请从平台首页切换，切换会改变当前活动工程。</p>
              </section>

              <section className={css.card}>
                <h2>构建配置可以共存</h2>
                <p>
                  工程默认：<strong>{defaultConfig?.displayName ?? '尚未登记'}</strong>
                  <span className={css.subtle}> · {active?.open === true ? '开发会话窗口已打开' : '尚未创建开发会话'}，页面只展示工程默认</span>
                </p>
                <p className={css.subtle}>
                  临时选择只影响本会话；「设为工程默认」是独立动作，不更改已有会话或已提交构建。EIDE 不另算第三种编译器。
                </p>
                {(overview?.configs ?? []).length === 0 ? (
                  <p className={css.subtle}>没有可读取的构建配置。请先补齐工程根的 mcustudio.json。</p>
                ) : (
                  <div className={css.configGrid}>
                    {(overview?.configs ?? []).map(config => (
                      <article key={config.id} className={css.configCard} data-overview-config={config.id}>
                        <div className={css.cardHeader}>
                          <h3>{config.displayName}{config.default ? ' · 默认' : ''}</h3>
                          <span className={badgeClass(config.default ? 'ok' : undefined)}>
                            {config.default ? '工程默认' : '可共存'}
                          </span>
                        </div>
                        <dl className={css.definition}>
                          <dt>原生入口</dt>
                          <dd>
                            <code>{config.entryPath}</code>
                            <small>{config.entryType}</small>
                          </dd>
                          <dt>target</dt>
                          <dd>{config.target}</dd>
                          <dt>工具链</dt>
                          <dd>{config.toolchain}</dd>
                          <dt>工作目录</dt>
                          <dd><code>{config.workdir}</code></dd>
                          <dt>可用状态</dt>
                          <dd>
                            <span className={badgeClass('ok')}>配置已登记</span>
                            <small>以操作 Host 的重新校验结果为准</small>
                          </dd>
                        </dl>
                        <div className={css.actions}>
                          <button type="button" disabled title="会话创建后接入">本会话使用</button>
                          <button type="button" disabled={config.default} title={config.default ? '已经是工程默认' : '待接入'}>设为工程默认</button>
                        </div>
                      </article>
                    ))}
                  </div>
                )}
                <p className={css.sectionNote}>本页只展示配置事实；构建入口、工具和输入是否可用，仍以执行前重新校验为准。</p>
              </section>

              <section className={css.card}>
                <h2>构建声明与实际使用</h2>
                <p className={css.subtle}>声明来自工程配置；实际工具与依赖只在构建执行后记录。没有执行记录时不自动补全。</p>
                <dl className={css.definition}>
                  <dt>当前绑定工具</dt>
                  <dd data-overview-tool="">
                    {tool === undefined
                      ? <span className={css.subtle}>{overview?.toolError ?? '尚未读取到本机绑定'}</span>
                      : <><code>{tool.version}</code><small>{tool.path}</small></>}
                  </dd>
                  <dt>配置数量</dt>
                  <dd>{overview?.configs?.length ?? 0} 套 · 工程默认 <code>{defaultConfig?.id ?? '未登记'}</code></dd>
                  <dt>SDK 发布版</dt>
                  <dd>{declaredFact(declaration.sdk)}</dd>
                  <dt>HAL 组件版</dt>
                  <dd>{declaredFact(declaration.hal)}</dd>
                  <dt>工程声明 Pack</dt>
                  <dd>{declaredFact(declaration.pack)}</dd>
                  <dt>构建宏</dt>
                  <dd>{declaredFact(declaration.macros, '尚未登记')}</dd>
                  <dt>实际编译依赖</dt>
                  <dd>
                    {recent === undefined
                      ? '本工程尚无本轮构建记录；不能沿用其他工程的结论'
                      : `最近一次构建：${recent.shortId} · ${recent.configLabel}`}
                  </dd>
                  <dt>实际编译工具</dt>
                  <dd><span className={css.subtle}>记录未提供</span><small>构建记录没有工具字段；上方只显示当前绑定工具</small></dd>
                </dl>
                <p className={css.sectionNote}>本页不扫描 SDK、不读取 Pack，也不把工程声明当作实际使用结果。</p>
              </section>

              <div className={css.targets}>
                <section className={css.card}>
                  <div className={css.cardHeader}>
                    <h2>硬件目标</h2>
                    <div className={css.cardHeaderActions}>
                      <span className={badgeClass(overview?.details?.hardware === undefined ? 'warn' : 'ok')}>
                        {overview?.details?.hardware === undefined ? '尚未登记' : '已登记'}
                      </span>
                      <button
                        type="button"
                        disabled={!canEditDetails}
                        onClick={event => openDetails(event.currentTarget, { hardware })}
                      >核对目标信息</button>
                    </div>
                  </div>
                  <dl className={css.definition}>
                    <dt>完整料号</dt>
                    <dd>
                      {hardware.part === '' ? <span className={css.subtle}>尚未提供</span> : hardware.part}
                      <small>{hardware.part === '' ? '等待用户登记' : '用户登记于 mcustudio.json'}</small>
                    </dd>
                    <dt>封装</dt>
                    <dd>
                      {hardware.packageName === '' ? <span className={css.subtle}>待确认</span> : hardware.packageName}
                      <small>{hardware.packageName === '' ? '等待独立封装证据' : '用户登记于 mcustudio.json'}</small>
                    </dd>
                    <dt>板卡版本</dt>
                    <dd>
                      {hardware.board === '' ? <span className={css.subtle}>尚未提供</span> : hardware.board}
                      <small>{hardware.board === '' ? '等待用户登记' : '用户登记于 mcustudio.json'}</small>
                    </dd>
                    <dt>相关接线</dt>
                    <dd>
                      {hardware.wire
                        ? '用户已登记 UART 接线核对'
                        : <span className={css.subtle}>尚未核对</span>}
                      <small>实际连接状态尚未检测</small>
                    </dd>
                    <dt>本轮确认范围</dt>
                    <dd>
                      {hardware.target
                        ? <span className={badgeClass('ok')}>用户已登记硬件适用范围</span>
                        : <span className={css.subtle}>尚未确认</span>}
                    </dd>
                  </dl>
                  {hardware.note === '' ? null : <p className={`${css.sectionNote} ${css.detailsNote}`}>更正依据：{hardware.note}</p>}
                </section>
                <section className={css.card}>
                  <div className={css.cardHeader}>
                    <h2>实际设备与设备计划</h2>
                    <span className={badgeClass('warn')}>待接入</span>
                  </div>
                  <dl className={css.definition}>
                    <dt>探针 / 传输</dt>
                    <dd><span className={css.subtle}>尚未选择</span><small>本页不枚举设备</small></dd>
                    <dt>识别范围</dt>
                    <dd><span className={css.subtle}>未知</span><small>等待实际设备识别</small></dd>
                    <dt>串口</dt>
                    <dd><span className={css.subtle}>未登记</span><small>COM 号不代表固定实板</small></dd>
                    <dt>烧录 Pack</dt>
                    <dd><span className={css.subtle}>尚无记录</span><small>等待具体设备计划</small></dd>
                    <dt>Flash 算法</dt>
                    <dd><span className={css.subtle}>尚无记录</span><small>不由工程宏决定</small></dd>
                  </dl>
                </section>
              </div>

              <section className={css.card}>
                <div className={css.cardHeader}>
                  <h2>最近构建</h2>
                  <span className={css.subtle}>{records.length} 条</span>
                </div>
                {records.length === 0 ? (
                  <p className={css.recentEmpty}>
                    {recordsKnown ? '还没有构建记录。' : '构建记录读取失败，不能视为没有记录。'}
                  </p>
                ) : (
                  <div className={css.recentList}>
                    {records.map(record => (
                      <div key={record.operationId} className={css.recentRow} data-platform-operation={record.operationId}>
                        <code>{record.shortId}</code>
                        <span className={css.subtle}>{record.configLabel}</span>
                        <span>{record.lifecycleLabel}</span>
                        {record.outcomeLabel === undefined ? null : <span>{record.outcomeLabel}</span>}
                        {record.hexAvailable ? <span className={badgeClass('ok')}>可用 HEX</span> : null}
                        <span className={css.recentSpacer} />
                        <button type="button" onClick={() => openDetail(active?.root, record.operationId)}>查看详情</button>
                      </div>
                    ))}
                  </div>
                )}
              </section>

              <div className={css.windowNote}>
                本页是 MCU Studio 平台入口和工程概览；通用 Coding 首页仍保留原页面，可从「开发会话」进入。
              </div>
              <div className={css.footnote}>
                页面只展示主进程登记与操作记录中的事实；模拟或未接入的能力不会显示为已完成。
              </div>
              </>
            )
          ) : (
            <PlatformSectionPage
              page={activeNav}
              projectName={name}
              projectRoot={overview?.root ?? active?.root ?? ''}
              externalRoots={overview?.externalRoots ?? []}
              {...(overview === undefined ? {} : { overview })}
              records={records}
              recordsKnown={recordsKnown}
              declaration={declaration}
              canEditDetails={canEditDetails}
              projects={projects}
              activeRoot={overview?.root ?? active?.root ?? ''}
              canSwitchProjects={!overviewRoute}
              submitting={submitting}
              switching={switching || openingSession}
              onOpenDeclaration={opener => openDetails(opener, { declaration })}
              onSubmitBuild={() => { void submitBuild() }}
              onSelectProject={selectProject}
              onOpenSessionFor={root => openSession(root)}
              onRefresh={() => { void load() }}
              onBack={() => setActiveNav('overview')}
              onOpenBuild={openBuildRecords}
              onOpenDetail={operationId => openDetail(active?.root, operationId)}
              onOpenSession={() => openSession(active?.root)}
            />
          )}
        </main>
        </>}
      </div>
      {detailsEditor !== undefined && detailsEditor.project === detailsProject
        && detailsView === (detailsEditor.patch.hardware === undefined ? 'project' : 'overview') ? (
        <ProjectDetailsDialog
          editor={detailsEditor}
          onDismiss={() => setDetailsEditor(undefined)}
          onSaved={details => {
            detailsVersion.current += 1
            setOverview(current => current !== undefined && detailsProjectKey(current) === detailsEditor.project
              ? { ...current, details }
              : current)
            setDetailsEditor(undefined)
            setNotice(detailsEditor.patch.hardware === undefined
              ? 'SDK / Pack 声明已保存到 mcustudio.json。'
              : '目标信息已保存到 mcustudio.json。')
          }}
        />
      ) : null}
    </div>
  )
}
