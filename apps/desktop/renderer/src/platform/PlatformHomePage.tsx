/**
 * MCU Studio 平台入口 / 工程概览（独立窗口）。
 *
 * 视觉按设计原型 V-01 实现；数据只读取主进程已登记的工程、构建配置、工具与
 * 操作记录。硬件资料、知识库与设备页在本切片只保留入口，不伪造事实。
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import type { BuildSummaryView } from '@agent-desktop/desktop-protocol'
import type { OverviewBuildConfig, OverviewInfo, PlatformProject } from '../api'
import css from './PlatformHomePage.module.css'

type NavId = 'home' | 'overview' | 'project' | 'session' | 'knowledge' | 'execution'
type SectionId = Exclude<NavId, 'session'>

interface HardwareDraft {
  part: string
  packageName: string
  board: string
  note: string
  wire: boolean
  target: boolean
}

const EMPTY_HARDWARE: HardwareDraft = {
  part: '',
  packageName: '',
  board: '',
  note: '',
  wire: false,
  target: false,
}

interface DeclarationDraft {
  sdk: string
  hal: string
  pack: string
  macros: string
  note: string
}

const EMPTY_DECLARATION: DeclarationDraft = {
  sdk: '',
  hal: '',
  pack: '',
  macros: '',
  note: '',
}

const NAV: ReadonlyArray<{ id: NavId; symbol: string; label: string }> = [
  { id: 'home', symbol: '⌂', label: '平台首页' },
  { id: 'overview', symbol: '▣', label: '工程概览' },
  { id: 'project', symbol: '▧', label: '工程资料' },
  { id: 'session', symbol: '◫', label: '开发会话' },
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
  projects: readonly PlatformProject[]
  activeRoot: string
  canSwitchProjects: boolean
  submitting: boolean
  switching: boolean
  onOpenDeclaration: () => void
  onSubmitBuild: () => void
  onSelectProject: (root: string) => void
  onOpenSessionFor: (root: string) => void
  onRefresh: () => void
  onBack: () => void
  onOpenBuild: () => void
  onOpenDetail: (operationId: string) => void
  onOpenSession: () => void
}) {
  const [knowledgeTab, setKnowledgeTab] = useState<'all' | 'peripheral' | 'review'>('all')
  const [query, setQuery] = useState('')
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
    const hasDeclaration = [declared.sdk, declared.hal, declared.pack, declared.macros]
      .some(value => value.trim() !== '')
    const declarationFact = (value: string, fallback: string, source: string): React.ReactNode => (
      value.trim() === ''
        ? <><span className={css.subtle}>{fallback}</span><small>{source}</small></>
        : <>{value.trim()}<small>本页录入；未写入工程</small></>
    )
    return (
      <>
        <div className={css.pageHeading}>
          <div>
            <div className={css.eyebrow}>PROJECT DATA / 工程资料与依赖</div>
            <h1>工程资料</h1>
            <p>工程位置、构建配置、SDK/Pack 声明与本机工具分开记录。</p>
          </div>
          <div className={css.headingActions}>
            <button type="button" onClick={props.onBack}>← 返回工程概览</button>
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
                {hasDeclaration ? '本页已记录' : '尚未接入'}
              </span>
              <button type="button" onClick={props.onOpenDeclaration}>登记声明</button>
            </div>
          </div>
          <dl className={css.definition}>
            <dt>SDK 发布版</dt>
            <dd>{declarationFact(declared.sdk, '尚未提供', '不从工程目录名或外部监测根推断')}</dd>
            <dt>HAL 组件版</dt>
            <dd>{declarationFact(declared.hal, '尚未提供', '等待实际编译输入或资料页登记')}</dd>
            <dt>工程声明 Pack</dt>
            <dd>{declarationFact(declared.pack, '尚未提供', '工程声明与实际使用分开记录')}</dd>
            <dt>构建宏</dt>
            <dd>{declarationFact(declared.macros, '尚未取得', '不能从宏推出实物完整料号')}</dd>
            <dt>实际编译依赖</dt>
            <dd><span className={css.subtle}>尚无本工程记录</span><small>不沿用其他工程的历史结果；声明不等于实际使用</small></dd>
          </dl>
          {declared.note.trim() === '' ? null : <p className={css.sectionNote}>声明依据：{declared.note.trim()}</p>}
          <p className={css.sectionNote}>声明只保存在本页；SDK/Pack 读取、版本识别和工程写入尚未接入。</p>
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
        <div className={css.footnote}>工程资料页只展示已登记事实；未接入的 SDK/Pack 与硬件信息保持未取得。</div>
      </>
    )
  }
  if (props.page === 'knowledge') {
    const tabs: ReadonlyArray<{ id: typeof knowledgeTab; label: string }> = [
      { id: 'all', label: '全部资料' },
      { id: 'peripheral', label: '外设资产' },
      { id: 'review', label: '待核对' },
    ]
    return (
      <>
        <div className={css.pageHeading}>
          <div>
            <div className={css.eyebrow}>KNOWLEDGE / 本地资料与外设资产</div>
            <h1>知识库</h1>
            <p>开发者查同一份依据，维护者可独立导入、核对和修正。</p>
          </div>
          <div className={css.headingActions}>
            <button type="button" onClick={props.onBack}>← 返回工程概览</button>
          </div>
        </div>
        <section className={css.card}>
          <div className={css.searchRow}>
            <input
              type="search"
              value={query}
              placeholder="搜索资料、外设或字段"
              aria-label="搜索资料"
              onChange={event => setQuery(event.target.value)}
            />
            <button type="button" disabled>搜索</button>
            <button type="button" disabled title="资料导入尚未接入">导入本地资料</button>
          </div>
          <div className={css.tabs} role="tablist" aria-label="知识库范围">
            {tabs.map(tab => (
              <button
                key={tab.id}
                type="button"
                role="tab"
                aria-selected={knowledgeTab === tab.id}
                className={`${css.tab} ${knowledgeTab === tab.id ? css.tabActive : ''}`}
                onClick={() => setKnowledgeTab(tab.id)}
              >
                {tab.label}
              </button>
            ))}
          </div>
          <div className={css.empty}>
            <div className={css.emptySymbol} aria-hidden="true">▤</div>
            <h2>{query.trim() === '' ? '还没有本地资料' : '没有匹配的资料'}</h2>
            <p>
              {query.trim() === ''
                ? '导入 SDK、参考手册或外设说明后，这里按来源、版本和核对状态展示。'
                : `当前没有与「${query.trim()}」匹配的本地事实；不会用工程路径或历史结果补全。`}
            </p>
            <button type="button" disabled>导入本地资料</button>
          </div>
          <p className={css.sectionNote}>知识库页面先完成浏览结构；导入、扫描、正文读取与修正动作尚未接入。</p>
        </section>
        <div className={css.targets}>
          <section className={css.card}>
            <h2>工程关联</h2>
            <dl className={css.definition}>
              <dt>工程</dt>
              <dd>{props.projectName === '' ? '尚未登记' : props.projectName}</dd>
              <dt>工程资料根</dt>
              <dd><span className={css.subtle}>尚未接入</span><small>知识资料不跟随构建工作目录</small></dd>
              <dt>外部监测根</dt>
              <dd>
                {props.externalRoots.length === 0
                  ? <span className={css.subtle}>未登记</span>
                  : props.externalRoots.map(root => <code key={root} style={{ display: 'block' }}>{root}</code>)}
                <small>仅表示构建监测范围，不当作知识资料根</small>
              </dd>
            </dl>
          </section>
          <section className={css.card}>
            <div className={css.cardHeader}>
              <h2>外设资产</h2>
              <span className={badgeClass('warn')}>待接入</span>
            </div>
            <dl className={css.definition}>
              <dt>USART</dt>
              <dd><span className={css.subtle}>尚未导入</span><small>等待实例、引脚和 SDK 映射</small></dd>
              <dt>GPIO</dt>
              <dd><span className={css.subtle}>尚未导入</span><small>不从工程源码自动推断</small></dd>
              <dt>版本差异</dt>
              <dd><span className={css.subtle}>尚未取得</span><small>发布版与实际使用分开记录</small></dd>
            </dl>
          </section>
        </div>
        <div className={css.footnote}>页面只展示已接入的事实；未接入的资料保持为空，不伪造来源或结论。</div>
      </>
    )
  }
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

export function PlatformHomePage() {
  const [projects, setProjects] = useState<readonly PlatformProject[]>([])
  const [overview, setOverview] = useState<OverviewInfo>()
  const [records, setRecords] = useState<readonly BuildSummaryView[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string>()
  const [notice, setNotice] = useState<string>()
  const [activeNav, setActiveNav] = useState<SectionId>('overview')
  const [hardware, setHardware] = useState<HardwareDraft>(EMPTY_HARDWARE)
  const [hardwareDraft, setHardwareDraft] = useState<HardwareDraft>(EMPTY_HARDWARE)
  const [hardwareOpen, setHardwareOpen] = useState(false)
  const [declaration, setDeclaration] = useState<DeclarationDraft>(EMPTY_DECLARATION)
  const [declarationDraft, setDeclarationDraft] = useState<DeclarationDraft>(EMPTY_DECLARATION)
  const [declarationOpen, setDeclarationOpen] = useState(false)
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
      const [infoResult, buildsResult] = await Promise.allSettled([
        api.overviewInfo(),
        api.listOperations({ limit: 8 }),
      ])
      if (seq !== loadSeq.current) return
      const failures: string[] = []
      if (infoResult.status === 'fulfilled') setOverview(infoResult.value)
      else failures.push(infoResult.reason instanceof Error ? infoResult.reason.message : '工程信息读取失败')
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
    const refreshOnFocus = (): void => { void load() }
    window.addEventListener('focus', refreshOnFocus)
    return () => window.removeEventListener('focus', refreshOnFocus)
  }, [load])

  useEffect(() => {
    const previous = document.title
    document.title = 'MCU Studio'
    return () => { document.title = previous }
  }, [])

  useEffect(() => {
    if (!hardwareOpen && !declarationOpen) return
    const closeOnEscape = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape') return
      if (hardwareOpen) setHardwareOpen(false)
      if (declarationOpen) setDeclarationOpen(false)
    }
    window.addEventListener('keydown', closeOnEscape)
    return () => window.removeEventListener('keydown', closeOnEscape)
  }, [hardwareOpen, declarationOpen])

  const active = projects.find(project => project.root.toLowerCase() === overview?.root.toLowerCase())
    ?? (overview === undefined ? projects.find(project => project.open) ?? projects[0] : undefined)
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

  const openSession = (root: string | undefined): void => {
    if (root === undefined) return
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
    void run(
      () => window.mcuDesktop.mcu.platform.openOverview(root),
      '已打开该工程的概览窗口。',
    )
  }

  const selectProject = (root: string): void => {
    if (switching) return
    setSwitching(true)
    setError(undefined)
    void (async () => {
      try {
        const selected = await window.mcuDesktop.mcu.platform.selectProject(root)
        if (!selected) throw new Error('切换工程失败')
        setActiveNav('overview')
        setNotice('已切换平台工程。')
      } catch (switchError) {
        setError(switchError instanceof Error ? switchError.message : '切换工程失败')
      } finally {
        setSwitching(false)
      }
    })()
  }

  const openDetail = (root: string | undefined, operationId: string): void => {
    if (root === undefined) return
    void run(
      () => window.mcuDesktop.mcu.platform.openBuild(root, operationId),
      '已打开构建详情。',
    )
  }

  const openHardwareDialog = (): void => {
    setHardwareDraft(hardware)
    setHardwareOpen(true)
  }

  const saveHardware = (): void => {
    setHardware(hardwareDraft)
    setHardwareOpen(false)
    setNotice('目标信息已记录到本页；未写入工程或设备。')
  }

  const updateHardwareDraft = (patch: Partial<HardwareDraft>): void => {
    setHardwareDraft(current => ({ ...current, ...patch }))
  }

  const openDeclarationDialog = (): void => {
    setDeclarationDraft(declaration)
    setDeclarationOpen(true)
  }

  const saveDeclaration = (): void => {
    setDeclaration(declarationDraft)
    setDeclarationOpen(false)
    setNotice('SDK/Pack 声明已记录到本页；未写入工程配置。')
  }

  const updateDeclarationDraft = (patch: Partial<DeclarationDraft>): void => {
    setDeclarationDraft(current => ({ ...current, ...patch }))
  }

  const submitBuild = async (): Promise<void> => {
    setSubmitting(true)
    setError(undefined)
    setNotice(undefined)
    try {
      const api = window.mcuDesktop.mcu
      const projectRoot = active?.root
      if (projectRoot === undefined) throw new Error('尚未登记工程')
      if (active?.open !== true) {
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
      const opened = await api.openBuildWindow(receipt.operationId)
      if (!opened) throw new Error('构建记录窗口未打开')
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
      openSession(active?.root)
      return
    }
    setActiveNav(id)
    if (id === 'knowledge') {
      setNotice('知识库页面先展示入口与资料位置；导入、扫描和正文尚未接入。')
      return
    }
    if (id === 'execution') {
      setNotice('构建与设备页面先展示输入、产物和设备位置；派发与连接尚未接入。')
    }
  }

  return (
    <div className={css.shell} data-platform-home="" data-project-overview="">
      <aside className={css.sidebar} aria-label="主导航">
        <div className={css.brand}>
          <span className={css.brandMark}>M</span>
          <div>
            MCU Studio
            <small>从工程，到实板</small>
          </div>
        </div>
        <div className={css.workspaceLabel}>工作区</div>
        <nav className={css.nav}>
          {NAV.map(item => (
            <button
              key={item.id}
              type="button"
              className={`${css.navButton} ${activeNav === item.id ? css.navButtonActive : ''}`}
              aria-current={activeNav === item.id ? 'page' : undefined}
              disabled={switching}
              onClick={() => chooseNav(item.id)}
            >
              <span className={css.navSymbol} aria-hidden="true">{item.symbol}</span>
              {item.label}
            </button>
          ))}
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
                disabled={switching || overviewRoute}
                onClick={() => selectProject(project.root)}
              >
                {project.displayName}
              </button>
            ))}
          </div>
        ) : null}
        <div className={css.sidebarBottom}>
          <span><span className={css.statusDot} />本地工程</span>
          <small>构建结论以操作记录为准</small>
        </div>
      </aside>

      <div className={css.workspace}>
        <header className={css.topbar}>
          <div className={css.breadcrumb}>
            <span>工作区</span>
            <span className={css.breadcrumbSep}>/</span>
            <strong>{activeTitle}</strong>
            {name === '' ? null : <><span className={css.breadcrumbSep}>/</span><span>{name}</span></>}
          </div>
          <div className={css.topbarActions}>
            <span className={css.topbarLabel}>工程默认</span>
            <span className={css.configPill} title={defaultConfig === undefined ? '尚未登记构建配置' : configLabel(defaultConfig)}>
              <span className={css.configPillDot} />
              {defaultConfig?.displayName ?? active?.configLabel ?? '尚未登记'}
            </span>
            <button type="button" onClick={() => void load()} disabled={loading}>刷新</button>
            <button type="button" onClick={() => void window.mcuDesktop.mcu.openBuildWindow()} disabled={switching}>构建记录</button>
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

        <main className={css.main} tabIndex={-1}>
          {loading && active === undefined ? <p className={css.loading}>正在读取工程…</p> : null}
          {error === undefined ? null : <div className={`${css.alert} ${css.alertError}`} role="alert">{error}</div>}
          {notice === undefined ? null : <div className={`${css.alert} ${css.alertInfo}`} role="status">{notice}</div>}

          {activeNav === 'overview' ? (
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
                  <button type="button" onClick={() => openSession(active?.root)} disabled={switching}>开发会话</button>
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
                  <dd><span className={badgeClass('warn')}>尚未接入</span><small>不从工程路径或外部目录推断 SDK 版本</small></dd>
                  <dt>HAL 组件版</dt>
                  <dd><span className={badgeClass('warn')}>尚未接入</span><small>等待构建输入或资料页提供事实</small></dd>
                  <dt>工程声明 Pack</dt>
                  <dd><span className={badgeClass('warn')}>尚未接入</span><small>工程声明与实际编译 Pack 分开记录</small></dd>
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
                      <span className={badgeClass(hardware.target ? 'ok' : 'warn')}>
                        {hardware.target ? '本页已确认' : '待接入'}
                      </span>
                      <button type="button" onClick={openHardwareDialog}>核对目标信息</button>
                    </div>
                  </div>
                  <dl className={css.definition}>
                    <dt>完整料号</dt>
                    <dd>
                      {hardware.part.trim() === '' ? <span className={css.subtle}>尚未提供</span> : hardware.part.trim()}
                      <small>{hardware.part.trim() === '' ? '本版本未接入硬件资料；不从构建配置推断' : '本页录入；未写入工程'}</small>
                    </dd>
                    <dt>封装</dt>
                    <dd>
                      {hardware.packageName.trim() === '' ? <span className={css.subtle}>待确认</span> : hardware.packageName.trim()}
                      <small>{hardware.packageName.trim() === '' ? '没有独立封装证据；不由料号自动补全' : '本页录入；未写入工程'}</small>
                    </dd>
                    <dt>板卡版本</dt>
                    <dd>
                      {hardware.board.trim() === '' ? <span className={css.subtle}>尚未提供</span> : hardware.board.trim()}
                      <small>{hardware.board.trim() === '' ? '等待工程资料页登记' : '本页录入；未写入工程'}</small>
                    </dd>
                    <dt>相关接线</dt>
                    <dd>
                      {hardware.wire
                        ? '本页确认：USART2；CH340 TXD → PA3，RXD → PA2；共地、3.3V TTL'
                        : <span className={css.subtle}>尚未提供</span>}
                      <small>{hardware.wire ? '本页确认；未检测当前串口或探针连接' : '页面不检测当前串口或探针连接'}</small>
                    </dd>
                    <dt>本轮确认范围</dt>
                    <dd>
                      {hardware.target
                        ? <span className={badgeClass('ok')}>已在本页记录本轮硬件适用范围</span>
                        : <span className={css.subtle}>尚未确认</span>}
                      <small>{hardware.target ? '只记录本页勾选范围，不把未知字段改成已核对' : '只保存用户确认的范围，不把未知字段改成已核对'}</small>
                    </dd>
                  </dl>
                  {hardware.note.trim() === '' ? null : <p className={css.sectionNote}>更正依据：{hardware.note.trim()}</p>}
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
              projects={projects}
              activeRoot={overview?.root ?? active?.root ?? ''}
              canSwitchProjects={!overviewRoute}
              submitting={submitting}
              switching={switching}
              onOpenDeclaration={openDeclarationDialog}
              onSubmitBuild={() => { void submitBuild() }}
              onSelectProject={selectProject}
              onOpenSessionFor={root => openSession(root)}
              onRefresh={() => { void load() }}
              onBack={() => setActiveNav('overview')}
              onOpenBuild={() => { void window.mcuDesktop.mcu.openBuildWindow() }}
              onOpenDetail={operationId => openDetail(active?.root, operationId)}
              onOpenSession={() => openSession(active?.root)}
            />
          )}
        </main>
      </div>
      {hardwareOpen ? (
        <div
          className={css.modalBackdrop}
          role="presentation"
          onMouseDown={event => {
            if (event.target === event.currentTarget) setHardwareOpen(false)
          }}
        >
          <section
            className={css.modal}
            role="dialog"
            aria-modal="true"
            aria-labelledby="hardware-dialog-title"
            data-hardware-dialog=""
          >
            <div className={css.modalHeader}>
              <div>
                <div className={css.eyebrow}>PROJECT / 目标核对</div>
                <h2 id="hardware-dialog-title">核对目标与 UART 接线</h2>
              </div>
              <button type="button" className={css.textButton} aria-label="关闭" onClick={() => setHardwareOpen(false)}>×</button>
            </div>
            <p className={css.subtle}>
              只把已知项记录到本页，不写入工程，也不探测当前连接。料号、封装、板卡和接线的来源分别保留。
            </p>
            <div className={css.formGrid}>
              <label className={css.field}>
                完整料号
                <input
                  value={hardwareDraft.part}
                  placeholder="尚未提供"
                  onChange={event => updateHardwareDraft({ part: event.target.value })}
                />
                <small>用户报告；不从构建配置或历史结果推断</small>
              </label>
              <label className={css.field}>
                封装
                <input
                  value={hardwareDraft.packageName}
                  placeholder="待确认；不要根据料号自行补全"
                  onChange={event => updateHardwareDraft({ packageName: event.target.value })}
                />
                <small>没有独立证据时继续保持待确认</small>
              </label>
              <label className={css.field}>
                板卡版本
                <input
                  value={hardwareDraft.board}
                  placeholder="尚未提供"
                  onChange={event => updateHardwareDraft({ board: event.target.value })}
                />
                <small>只记录本页输入</small>
              </label>
              <label className={css.field}>
                更正依据
                <input
                  value={hardwareDraft.note}
                  placeholder="可选；说明来源或本次更正依据"
                  onChange={event => updateHardwareDraft({ note: event.target.value })}
                />
                <small>保留为页内说明，不写入工程配置</small>
              </label>
            </div>
            <div className={css.evidenceBox}>
              <strong>UART 路径（历史示例）</strong>
              <p>USART2；CH340 / COM8；TXD → PA3，RXD → PA2。板载 VCP 的 PA9/PA10 是另一条候选路径，不能混用。</p>
            </div>
            <label className={css.checkbox}>
              <input
                type="checkbox"
                checked={hardwareDraft.target}
                onChange={event => updateHardwareDraft({ target: event.target.checked })}
              />
              <span>记录本轮硬件适用范围；未填封装仍保留「待确认」</span>
            </label>
            <label className={css.checkbox}>
              <input
                type="checkbox"
                checked={hardwareDraft.wire}
                onChange={event => updateHardwareDraft({ wire: event.target.checked })}
              />
              <span>记录本轮使用上述 COM8 / PA2、PA3 路径，并核对共地、3.3V TTL</span>
            </label>
            <div className={css.actions}>
              <button type="button" className={css.primary} onClick={saveHardware}>保存到本页</button>
              <button type="button" onClick={() => setHardwareOpen(false)}>取消</button>
            </div>
            <p className={css.sectionNote}>这是前端页内记录，刷新或重开窗口后不会保留；真实资料与设备核对仍需后续接入。</p>
          </section>
        </div>
      ) : null}
      {declarationOpen ? (
        <div
          className={css.modalBackdrop}
          role="presentation"
          onMouseDown={event => {
            if (event.target === event.currentTarget) setDeclarationOpen(false)
          }}
        >
          <section
            className={css.modal}
            role="dialog"
            aria-modal="true"
            aria-labelledby="declaration-dialog-title"
            data-declaration-dialog=""
          >
            <div className={css.modalHeader}>
              <div>
                <div className={css.eyebrow}>PROJECT / SDK 与 Pack</div>
                <h2 id="declaration-dialog-title">登记 SDK / Pack 声明</h2>
              </div>
              <button type="button" className={css.textButton} aria-label="关闭" onClick={() => setDeclarationOpen(false)}>×</button>
            </div>
            <p className={css.subtle}>
              声明只记录到本页，不读取 SDK、不扫描 Pack、不写入工程配置；实际使用仍要由构建输入和日志证明。
            </p>
            <div className={css.formGrid}>
              <label className={css.field}>
                SDK 发布版
                <input
                  value={declarationDraft.sdk}
                  placeholder="例如 Firmware V1.1.4"
                  onChange={event => updateDeclarationDraft({ sdk: event.target.value })}
                />
                <small>发布目录名不是 HAL 组件版本</small>
              </label>
              <label className={css.field}>
                HAL 组件版
                <input
                  value={declarationDraft.hal}
                  placeholder="例如 1.0.0"
                  onChange={event => updateDeclarationDraft({ hal: event.target.value })}
                />
                <small>等待实际编译输入核对</small>
              </label>
              <label className={css.field}>
                工程声明 Pack
                <input
                  value={declarationDraft.pack}
                  placeholder="例如 Puya.PY32F0xx_DFP 1.2.6"
                  onChange={event => updateDeclarationDraft({ pack: event.target.value })}
                />
                <small>与烧录 Pack、实际编译 Pack 分开记录</small>
              </label>
              <label className={css.field}>
                构建宏
                <input
                  value={declarationDraft.macros}
                  placeholder="例如 USE_HAL_DRIVER · PY32F072xB"
                  onChange={event => updateDeclarationDraft({ macros: event.target.value })}
                />
                <small>不能从宏推出实物完整料号</small>
              </label>
            </div>
            <label className={css.field}>
              声明依据
              <input
                value={declarationDraft.note}
                placeholder="可选；记录来源或本次登记依据"
                onChange={event => updateDeclarationDraft({ note: event.target.value })}
              />
              <small>只保存在本页说明中</small>
            </label>
            <div className={css.actions}>
              <button type="button" className={css.primary} onClick={saveDeclaration}>保存到本页</button>
              <button type="button" onClick={() => setDeclarationOpen(false)}>取消</button>
            </div>
            <p className={css.sectionNote}>这是前端页内记录，刷新、重开窗口或切换工程后不会保留。</p>
          </section>
        </div>
      ) : null}
    </div>
  )
}
