import { useEffect, useMemo, useState } from 'react'
import type { DocumentReference, ReferenceBundle, ReferenceDocument, ReferenceMatch } from '@agent-desktop/knowledge-assets/reference-types'
import type {
  KnowledgeBrowserApi, KnowledgeDocument, KnowledgeEvidence, KnowledgeJson, KnowledgePackage, KnowledgePackageRef,
} from '../../../src/knowledge-browser-contract.js'
import css from './WorkspacePanels.module.css'
import styles from './KnowledgeBrowser.module.css'

const GROUPS: Readonly<Record<string, string>> = {
  clock_nodes: '时钟节点', clock_edges: '时钟连接', clock_gates: '时钟门控',
  pads: '焊盘', pad_bonds: '封装脚位', routes: '引脚复用', selectors: '选择器',
  devices: '器件', package_definitions: '封装', instances: '实例', resources: '资源引用',
  register_fields: '寄存器字段', registers: '寄存器', irqs: '中断', exti: '外部中断', dma: 'DMA',
  capabilities: '能力', parameter_sets: '参数集', encodings: '编码', access_paths: '访问路径',
  gpio_encodings: 'GPIO 编码', gpio_parameters: 'GPIO 参数', gpio_requirements: 'GPIO 配置要求',
  scope: '系列范围', scopes: '适用范围', gaps: '知识缺口', evidence: '来源证据', sources: '原始来源',
}

const REVIEW: Readonly<Record<string, string>> = {
  source_checked: '来源已核对', candidate: '候选 · 待核对', proposed: '待复核',
}

interface RecordRow {
  key: string
  group: string
  identifier: string
  title: string
  value: KnowledgeJson
  review?: string
}

function isObject(value: KnowledgeJson): value is { readonly [key: string]: KnowledgeJson } {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function textField(value: KnowledgeJson, key: string): string | undefined {
  const field = isObject(value) ? value[key] : undefined
  return typeof field === 'string' && field !== '' ? field : undefined
}

function recordsOf(value: KnowledgeJson): RecordRow[] {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    return [{ key: 'root', group: 'root', identifier: '', title: '内容', value }]
  }
  return Object.entries(value).flatMap(([group, items]) => {
    let rows: [string, KnowledgeJson][]
    if (Array.isArray(items)) {
      rows = items.map((item, index) => [String(index + 1), item])
    } else if (items !== null && typeof items === 'object' && ['evidence', 'sources', 'resources'].includes(group)) {
      rows = Object.entries(items)
    } else {
      rows = [[group, items]]
    }
    return rows.map(([key, item]) => {
      const identifier = textField(item, 'id') ?? key
      const title = textField(item, 'native_name') ?? textField(item, 'signal') ?? textField(item, 'title')
        ?? textField(item, 'position') ?? groupLabel(identifier)
      const review = textField(item, 'review_status') ?? textField(item, 'evidence_status') ?? textField(item, 'review')
      return { key: group + '/' + key, group, identifier, title, value: item, ...(review === undefined ? {} : { review }) }
    })
  })
}

function identity(ref: KnowledgePackageRef): string {
  return JSON.stringify([ref.id, ref.version, ref.content_fingerprint])
}

function label(pkg: KnowledgePackage): string {
  return (pkg.package?.title ?? pkg.id) + ' · ' + pkg.version
}

function KnowledgeRecords(props: {
  data: KnowledgeJson
  inspectEvidence: (id: string) => void
}) {
  const [group, setGroup] = useState('')
  const [query, setQuery] = useState('')
  const [pendingOnly, setPendingOnly] = useState(false)
  const [selected, setSelected] = useState('')
  const [page, setPage] = useState(0)
  const rows = useMemo(() => recordsOf(props.data), [props.data])
  const groupNames = [...new Set(rows.map(row => row.group))]
  const search = query.trim().toLowerCase()
  const matches = useMemo(() => rows.filter(row =>
    (group === '' || row.group === group)
    && (!pendingOnly || row.group === 'gaps' || row.review === 'candidate' || row.review === 'proposed')
    && (search === '' || (groupLabel(row.group) + ' ' + row.identifier + ' ' + JSON.stringify(row.value)).toLowerCase().includes(search)),
  ), [rows, group, pendingOnly, search])
  const pageSize = 30
  const visible = matches.slice(page * pageSize, (page + 1) * pageSize)

  return (
    <>
      <div className={styles.filters}>
        <label>类别<select value={group} onChange={event => { setGroup(event.target.value); setPage(0) }}>
          <option value="">全部类别</option>
          {groupNames.map(name => <option key={name} value={name}>{groupLabel(name)}</option>)}
        </select></label>
        <label>搜索当前分区<input type="search" value={query} placeholder="名称、编号或字段"
          onChange={event => { setQuery(event.target.value); setPage(0) }} /></label>
        <label className={styles.check}><input type="checkbox" checked={pendingOnly}
          onChange={event => { setPendingOnly(event.target.checked); setPage(0) }} />待核对</label>
      </div>
      {matches.length === 0 ? <p role="status">{rows.length === 0 ? '此分区没有记录。' : '没有匹配的记录。'}</p> : (
        <ul className={styles.rows}>
          {visible.map(row => (
            <li key={row.key}>
              <button type="button" className={styles.rowButton} aria-expanded={selected === row.key}
                onClick={() => setSelected(current => current === row.key ? '' : row.key)}>
                <span><strong>{row.title}</strong>{row.title === row.identifier ? null : <small>{row.identifier}</small>}</span>
                <span><small>{groupLabel(row.group)}</small>{row.review === undefined ? null : <small>{reviewLabel(row.review)}</small>}</span>
              </button>
              {selected === row.key ? <RecordDetails row={row} inspectEvidence={props.inspectEvidence} /> : null}
            </li>
          ))}
        </ul>
      )}
      {matches.length > pageSize ? (
        <div className={styles.pagination}>
          <button type="button" disabled={page === 0} onClick={() => setPage(page - 1)}>上一页</button>
          <span>{page + 1} / {Math.ceil(matches.length / pageSize)} 页 · {matches.length} 条</span>
          <button type="button" disabled={(page + 1) * pageSize >= matches.length} onClick={() => setPage(page + 1)}>下一页</button>
        </div>
      ) : null}
    </>
  )
}

function groupLabel(group: string): string {
  return Object.hasOwn(GROUPS, group) ? GROUPS[group] ?? group : group
}

function reviewLabel(review: string): string {
  return Object.hasOwn(REVIEW, review) ? REVIEW[review] ?? review : review
}

function RecordDetails({ row, inspectEvidence }: { row: RecordRow; inspectEvidence: (id: string) => void }) {
  const value = row.value
  const refs = isObject(value) ? value['evidence_refs'] : undefined
  const ids = Array.isArray(refs) ? refs.filter(ref => typeof ref === 'string') : []
  if (row.group === 'evidence') ids.push(row.identifier)
  const gap = textField(value, 'evidence_gap')
  return (
    <div className={styles.recordDetails}>
      {gap === undefined ? null : <p>证据缺口 <code>{gap}</code></p>}
      {ids.length === 0 ? null : <div className={styles.actions}>
        {ids.map(id => <button type="button" key={id} onClick={() => inspectEvidence(id)}>查证据 · {id}</button>)}
      </div>}
      <pre>{JSON.stringify(value, null, 2)}</pre>
    </div>
  )
}

function EvidenceDetails(props: { api: KnowledgeBrowserApi; pkg: KnowledgePackage; id: string; close: () => void }) {
  const [result, setResult] = useState<KnowledgeEvidence>()
  const [error, setError] = useState('')
  const { api, pkg, id } = props
  useEffect(() => {
    let active = true
    setResult(undefined)
    setError('')
    void api.evidence(pkg, id).then(value => { if (active) setResult(value) }, reason => {
      if (active) setError(message(reason))
    })
    return () => { active = false }
  }, [api, pkg, id])

  return (
    <aside className={styles.evidence} aria-label="来源证据" aria-live="polite">
      <div className={css.cardHeader}><h3>来源证据</h3><button type="button" onClick={props.close}>关闭</button></div>
      {error !== '' ? <p role="alert">{error}</p> : result === undefined ? <p>正在读取证据…</p> : (
        <dl className={css.definition}>
          <dt>来源</dt><dd>{result.source?.title ?? result.evidence.source_ref}{result.source?.version === undefined ? null : ' · ' + result.source.version}</dd>
          <dt>定位</dt><dd>{result.evidence.locator}</dd>
          {result.evidence.anchor === undefined ? null : <><dt>锚点</dt><dd>{result.evidence.anchor}</dd></>}
          {result.evidence.review === undefined ? null : <><dt>状态</dt><dd>{reviewLabel(result.evidence.review)}</dd></>}
          <dt>原件</dt><dd>{result.original.available ? '本地已登记' : '当前只提供来源定位'}</dd>
        </dl>
      )}
    </aside>
  )
}

function PackageDocument({ api, pkg, path, documentLabel }: {
  api: KnowledgeBrowserApi; pkg: KnowledgePackage; path: string; documentLabel: string
}) {
  const [document, setDocument] = useState<KnowledgeDocument>()
  const [error, setError] = useState('')
  const [evidence, setEvidence] = useState('')
  useEffect(() => {
    let active = true
    setDocument(undefined)
    setError('')
    setEvidence('')
    void api.read(pkg, path).then(value => { if (active) setDocument(value) }, reason => {
      if (active) setError(message(reason))
    })
    return () => { active = false }
  }, [api, pkg, path])

  return (
    <section className={css.card} aria-label={documentLabel}>
      <div className={css.cardHeader}><h2>{documentLabel}</h2></div>
      {evidence === '' ? null : <EvidenceDetails key={evidence} api={api} pkg={pkg} id={evidence} close={() => setEvidence('')} />}
      {error !== '' ? <p role="alert">{error}</p> : document === undefined ? <p role="status">正在读取分区…</p>
        : document.format === 'text' ? <pre className={styles.notice}>{document.text}</pre>
          : <KnowledgeRecords data={document.data} inspectEvidence={setEvidence} />}
    </section>
  )
}

function KnowledgePackageView({ api, pkg }: { api: KnowledgeBrowserApi; pkg: KnowledgePackage }) {
  const sections = (pkg.sections ?? []).flatMap(section => section.files.map(path => ({
    path,
    label: (section.kind === 'system' ? '系统资源' : section.id.replace(/^peripherals\//u, '').toUpperCase())
      + (path.endsWith('/core.json') ? '' : path.endsWith('/dialect.json') ? ' · 厂商方言' : ' · ' + path.split('/').at(-1)),
  })))
  if (pkg.evidence_file !== undefined) sections.push({ path: pkg.evidence_file, label: '来源与证据' })
  if (pkg.notice !== undefined) sections.push({ path: pkg.notice, label: '许可说明' })
  const [path, setPath] = useState('')
  const selected = sections.find(section => section.path === path) ?? sections[0]
  return (
    <div className={styles.layout}>
      <section className={css.card} aria-label="知识包分区">
        <h2>分区</h2>
        <div className={styles.sections}>
          {sections.map(section => (
            <button key={section.path} type="button" aria-pressed={selected?.path === section.path}
              onClick={() => setPath(section.path)}>{section.label}</button>
          ))}
        </div>
      </section>
      {selected === undefined ? <p role="status">此包没有可浏览的文档。</p>
        : <PackageDocument key={selected.path} api={api} pkg={pkg} path={selected.path} documentLabel={selected.label} />}
    </div>
  )
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function ReferenceSearch({ api, bundle }: { api: KnowledgeBrowserApi; bundle: ReferenceBundle }) {
  const [query, setQuery] = useState('')
  const [matches, setMatches] = useState<readonly ReferenceMatch[]>()
  const [document, setDocument] = useState<ReferenceDocument>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  async function run(action: () => Promise<void>): Promise<void> {
    setBusy(true)
    setError('')
    try {
      await action()
    } catch (reason) {
      setError(message(reason))
    } finally {
      setBusy(false)
    }
  }

  async function search(): Promise<void> {
    setDocument(undefined)
    setMatches(undefined)
    await run(async () => setMatches(await api.searchReferences(bundle.id, query)))
  }

  async function inspect(ref: DocumentReference): Promise<void> {
    setDocument(undefined)
    await run(async () => setDocument(await api.readReference(ref)))
  }

  return (
    <>
      <form className={styles.filters} onSubmit={event => { event.preventDefault(); if (!busy) void search() }}>
        <label>搜索手册、SDK 和系统资源
          <input type="search" value={query} maxLength={200} placeholder="USART 字符接收、DMA、HAL_UART_Receive"
            onChange={event => setQuery(event.target.value)} />
        </label>
        <button type="submit" disabled={busy || query.trim() === ''}>搜索</button>
      </form>
      {busy ? <p role="status">正在读取资料…</p> : null}
      {error === '' ? null : <p role="alert">{error}</p>}
      {matches?.length === 0 ? <p role="status">未找到相关资料。</p> : null}
      <ul className={styles.rows}>
        {matches?.map(hit => (
          <li key={hit.ref.chunk}>
            <button type="button" className={styles.rowButton} disabled={busy}
              aria-expanded={document?.ref.chunk === hit.ref.chunk} onClick={() => { void inspect(hit.ref) }}>
              <span><strong>{hit.title}</strong><small>{hit.sourceId} · {hit.location}</small><small>{hit.excerpt}</small></span>
            </button>
            {document?.ref.chunk === hit.ref.chunk ? (
              <div className={styles.recordDetails}>
                <p>来源版本 {document.sourceVersion} · {document.location}{document.part === undefined ? '' : ' · ' + document.part}</p>
                {document.canOpenPdf
                  ? <button type="button" disabled={busy} onClick={() => { void run(() => api.openReferencePdf(hit.ref)) }}>打开 PDF 原件</button>
                  : document.original === 'missing' ? <p>本机缺少原件，仍可查看索引条目。</p> : null}
                <pre>{document.text}</pre>
              </div>
            ) : null}
          </li>
        ))}
      </ul>
    </>
  )
}

function SeriesReferences({ api, refreshRevision }: { api: KnowledgeBrowserApi; refreshRevision: number }) {
  const [bundles, setBundles] = useState<readonly ReferenceBundle[]>()
  const [selected, setSelected] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const bundle = bundles?.find(item => item.id === selected) ?? bundles?.[0]

  useEffect(() => {
    let active = true
    void api.referenceBundles().then(value => { if (active) setBundles(value) }, reason => {
      if (active) setError(message(reason))
    })
    return () => { active = false }
  }, [api, refreshRevision])

  async function register(): Promise<void> {
    setBusy(true)
    setError('')
    try {
      const result = await api.registerReferences()
      if (result !== null) {
        setBundles(await api.referenceBundles())
        setSelected(result.id)
      }
    } catch (reason) {
      setError(message(reason))
    } finally {
      setBusy(false)
    }
  }

  return (
    <section className={css.card} aria-label="系列参考资料">
      <div className={css.cardHeader}>
        <h2>系列参考资料</h2>
        <button type="button" disabled={busy} onClick={() => { void register() }}>登记本机资料</button>
      </div>
      {error === '' ? null : <p role="alert">{error}</p>}
      {bundle === undefined ? (bundles?.length === 0 ? <p>选择包含资料清单和索引的目录。</p> : null) : (
        <>
          <div className={styles.filters}>
            <label>系列与资料版本
              <select value={bundle.id} disabled={busy} onChange={event => setSelected(event.target.value)}>
                {bundles?.map(item => <option key={item.id} value={item.id}>{item.series} · {item.version}</option>)}
              </select>
            </label>
          </div>
          <ReferenceSearch key={bundle.id} api={api} bundle={bundle} />
        </>
      )}
    </section>
  )
}

export function KnowledgeBrowser({ onBack }: { onBack: () => void }) {
  const api = window.mcuDesktop.mcu.knowledge
  const [packages, setPackages] = useState<readonly KnowledgePackage[]>()
  const [selected, setSelected] = useState('')
  const [error, setError] = useState('')
  const [status, setStatus] = useState('')
  const [busy, setBusy] = useState(false)
  const [refreshRevision, setRefreshRevision] = useState(0)
  const loading = packages === undefined && error === ''
  const pkg = packages?.find(entry => identity(entry) === selected) ?? packages?.[0]
  useEffect(() => {
    let active = true
    void api.list().then(value => { if (active) setPackages(value) }, reason => {
      if (active) setError(message(reason))
    })
    return () => { active = false }
  }, [api])

  async function refresh(importSelected: boolean): Promise<void> {
    setBusy(true)
    setError('')
    setStatus('')
    try {
      if (importSelected) {
        const result = await api.importPackage()
        if (result.status !== 'cancelled') {
          setSelected(identity(result.ref))
          setStatus(result.status === 'installed' ? '知识包已导入。' : '已选中已安装的版本。')
        }
      }
      setPackages(await api.list())
      setRefreshRevision(revision => revision + 1)
    } catch (reason) {
      setError(message(reason))
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className={styles.page}>
      <div className={css.pageHeading}>
        <div><h1>知识库</h1></div>
        <div className={css.headingActions}>
          <button type="button" onClick={onBack}>← 返回工程</button>
          <button type="button" disabled={loading || busy} onClick={() => { void refresh(false) }}>刷新</button>
          <button type="button" className={css.primary} disabled={loading || busy} onClick={() => { void refresh(true) }}>导入本地知识包</button>
        </div>
      </div>
      {error === '' ? null : <p role="alert" className={styles.alert}>{error}</p>}
      {status === '' && !busy ? null : <p role="status">{busy ? '正在处理知识包…' : status}</p>}
      <SeriesReferences api={api} refreshRevision={refreshRevision} />
      {pkg === undefined ? (
        <section className={css.card}>
          {packages === undefined ? (loading ? <p role="status">正在读取本地知识包…</p> : null)
            : <p>没有已安装的知识包。导入时选择包含 <code>manifest.json</code> 的系列包目录。</p>}
        </section>
      ) : (
        <>
          <section className={css.card} aria-label="已安装知识包">
            <div className={styles.filters}>
              <label>系列包与版本
                <select value={identity(pkg)} disabled={busy} onChange={event => setSelected(event.target.value)}>
                  {packages?.map(entry => <option key={identity(entry)} value={identity(entry)}>{label(entry)}</option>)}
                </select>
              </label>
              <div className={styles.packageMeta}>
                <span>{pkg.distribution.status === 'local_only' ? '仅限本机使用' : '允许分发'}</span>
                <code>{pkg.content_fingerprint}</code>
              </div>
            </div>
          </section>
          <KnowledgePackageView key={identity(pkg)} api={api} pkg={pkg} />
        </>
      )}
    </div>
  )
}
