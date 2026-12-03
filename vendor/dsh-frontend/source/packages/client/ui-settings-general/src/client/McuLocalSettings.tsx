/**
 * McuStudio 本地设置（ThinkRail 设置页设计参考，Apache-2.0）：
 * 模型可见性与能力、会话输入、终端、环境、Prompt 模板与工作区 MCP 服务器（stdio）。
 * 版式复用 DSH 通用设置的 SettingsRow 节奏；该组件只通过 `window.localDshHost`
 * 访问受控桥，不直接接触 Node/FS。
 */
import { type ReactNode, useEffect, useMemo, useState } from 'react'
import { Button, SegmentedControl, Switch } from '@deepseek-ai/dsh-client-ui-primitives'
import { formatCapacity, parseCapacity, type DeepSeekModelDraft } from '../../../ui-settings-models/src/client/DeepSeekModelsEditor.tsx'
import { ModelRow } from '../../../ui-settings-models/src/client/ModelRow.tsx'
import { validateReasoningEfforts } from '../../../ui-settings-models/src/client/ModelReasoningEfforts.tsx'
import { zh as modelCopy } from '../../../ui-settings-models/src/client/locales.ts'
import css from './McuSettings.module.css'

interface ModelMetadataOverride {
  readonly name?: string
  readonly contextWindow?: number
  readonly maxTokens?: number
  readonly vision?: boolean
  readonly reasoning?: false | Readonly<Record<string, string>>
}

interface ModelOverride extends ModelMetadataOverride {
  readonly providerId: string
  readonly modelId: string
}

type TerminalShell = 'auto' | 'pwsh' | 'powershell' | 'cmd'
type ComposerSize = 'compact' | 'roomy' | 'half-chat'

interface HiddenModelRef { providerId: string; modelId: string }
interface ModelContextOverride { providerId: string; modelId: string; contextWindow: number }
interface LocalPreferences {
  defaultCommandApproval?: 'auto' | 'ask'
  uiModels?: { hidden?: readonly HiddenModelRef[]; contextOverrides?: readonly ModelContextOverride[]; overrides?: readonly ModelOverride[] }
  uiTerminal?: { shell?: TerminalShell; scrollbackLines?: number }
  uiChat?: { composerSize?: ComposerSize }
  uiEnvironment?: { agentDir?: string }
}
interface ModelEntry {
  providerId: string
  providerName: string
  modelId: string
  modelName: string
  defaults?: ModelMetadataOverride
}
interface McpServer {
  id: string
  command: string
  args?: readonly string[]
  cwd?: string
  env?: Readonly<Record<string, string>>
  trusted?: boolean
  enabled?: boolean
  timeoutMs?: number
  maxTools?: number
}
interface McpHealth { id: string; status: string; toolCount: number; reason?: string }
interface McpStatus { path: string; exists: boolean; override?: boolean; servers: readonly McpServer[]; error?: string; health?: readonly McpHealth[] }
interface PromptTemplateView {
  name: string
  description: string
  argumentHint: string
  body: string
  scope: 'global' | 'project'
  path: string
}
interface PromptTemplatesStatus { globalDir: string; projectDir: string; templates: readonly PromptTemplateView[]; error?: string }
interface DataStorageCategory { id: string; label: string; bytes: number }
interface DataStorageWorkspace { workspaceId: string; title: string; path: string; bytes: number; problem?: string; detached?: boolean }
interface DataStorageStatus { root: string; categories: readonly DataStorageCategory[]; workspaces: readonly DataStorageWorkspace[] }

interface LocalDshHostBridge {
  getPreferences?: () => Promise<LocalPreferences>
  setPreferences?: (patch: unknown) => Promise<boolean>
  providers?: (request: unknown) => Promise<unknown>
  mcp?: (request: unknown) => Promise<unknown>
  dataStorage?: (request: unknown) => Promise<unknown>
  promptTemplates?: (request: unknown) => Promise<unknown>
  restartHost?: () => Promise<boolean>
  settingsDocument?: (request: { op: 'open' | 'apply' | 'refresh' }) => Promise<{ opened?: true; backupFileName?: string; applied?: true; restartHostRequired?: boolean; warning?: string }>
  getView?: () => Promise<{ snapshot?: { mcp?: readonly McpHealth[]; coding?: { model?: HiddenModelRef } } }>
}

declare global {
  interface Window { localDshHost?: LocalDshHostBridge }
}

const COMPOSER_HEIGHT: Record<ComposerSize, string> = { compact: '120px', roomy: '224px', 'half-chat': '336px' }
const SCROLLBACK_OPTIONS: readonly { value: number; label: string }[] = [
  { value: 0, label: '关闭' },
  { value: 1000, label: '1,000 行' },
  { value: 4000, label: '4,000 行' },
  { value: 16000, label: '16,000 行' },
  { value: 64000, label: '64,000 行' },
]
const TERMINAL_SHELLS: readonly { value: TerminalShell; label: string; hint: string }[] = [
  { value: 'auto', label: '自动', hint: '优先 cmd，其次 Windows PowerShell，最后 pwsh' },
  { value: 'pwsh', label: 'PowerShell 7', hint: 'pwsh.exe' },
  { value: 'powershell', label: 'Windows PowerShell', hint: 'powershell.exe' },
  { value: 'cmd', label: '命令提示符', hint: 'cmd.exe' },
]
const COMPOSER_OPTIONS: readonly { value: ComposerSize; label: string }[] = [
  { value: 'compact', label: '紧凑' },
  { value: 'roomy', label: '适中' },
  { value: 'half-chat', label: '半屏（默认）' },
]
const COMMAND_APPROVAL_OPTIONS: readonly { value: 'auto' | 'ask'; label: string }[] = [
  { value: 'auto', label: '自动审批（默认）' },
  { value: 'ask', label: '逐次审批' },
]

function mergePreferences(current: LocalPreferences, patch: LocalPreferences): LocalPreferences {
  return {
    ...current,
    ...patch,
    ...(patch.uiModels === undefined ? {} : { uiModels: { ...current.uiModels, ...patch.uiModels } }),
    ...(patch.uiTerminal === undefined ? {} : { uiTerminal: { ...current.uiTerminal, ...patch.uiTerminal } }),
    ...(patch.uiChat === undefined ? {} : { uiChat: { ...current.uiChat, ...patch.uiChat } }),
  }
}

function SectionHeading({ title, hint }: { title: string; hint: string }) {
  return (
    <div className={css.heading}>
      <h3 className={css.title}>{title}</h3>
      <p className={css.description}>{hint}</p>
    </div>
  )
}

function SettingsRow({ title, hint, children }: { title: string; hint?: string; children: ReactNode }) {
  return (
    <div className={css.row}>
      <div className={css.rowText}>
        <span className={css.title}>{title}</span>
        {hint === undefined ? null : <span className={css.description}>{hint}</span>}
      </div>
      <div className={css.control}>{children}</div>
    </div>
  )
}

function SegmentedRow<T extends string>({ id, labelText, hint, value, options, onChange, disabled = false }: {
  id: string
  labelText: string
  hint?: string
  value: T
  options: readonly { value: T; label: string }[]
  onChange: (value: T) => void
  disabled?: boolean
}) {
  return (
    <SettingsRow title={labelText} hint={hint}>
      <SegmentedControl id={id} label={labelText} value={value} options={options} onChange={onChange} disabled={disabled} />
    </SettingsRow>
  )
}

export type McuLocalSection = 'models' | 'chat' | 'terminal' | 'environment' | 'templates' | 'mcp' | 'data'

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  const units = ['KiB', 'MiB', 'GiB', 'TiB']
  let value = bytes / 1024
  let index = 0
  while (value >= 1024 && index < units.length - 1) { value /= 1024; index += 1 }
  return `${value.toFixed(value >= 10 ? 0 : 1)} ${units[index]}`
}

const REASONING_LEVELS = ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max']

function ModelSettingsCard({ entry, override, busy, save, cancel }: {
  entry: ModelEntry
  override?: ModelMetadataOverride | undefined
  busy: boolean
  save: (override: ModelMetadataOverride) => void
  cancel: () => void
}) {
  const defaults = entry.defaults ?? {}
  const defaultReasoning = defaults.reasoning ?? false
  const [expanded, setExpanded] = useState(true)
  const [draft, setDraft] = useState<DeepSeekModelDraft>(() => {
    const reasoning = override?.reasoning ?? defaultReasoning
    return {
      id: entry.modelId,
      name: override?.name ?? defaults.name ?? entry.modelName,
      input: (override?.vision ?? defaults.vision) === true ? ['text', 'image'] : ['text'],
      ...(reasoning === false ? {} : { reasoningEfforts: reasoning }),
    }
  })
  const spelling = (value: number | undefined) => value === undefined ? '' : formatCapacity(value)
  const [context, setContext] = useState(() => spelling(override?.contextWindow))
  const [output, setOutput] = useState(() => spelling(override?.maxTokens))
  const [failure, setFailure] = useState<string | undefined>()
  const apply = () => {
    const contextWindow = parseCapacity(context)
    const maxTokens = parseCapacity(output)
    const effectiveContext = contextWindow ?? defaults.contextWindow
    if (contextWindow !== undefined && (!Number.isSafeInteger(contextWindow) || contextWindow < 1_024 || contextWindow > 4_000_000)) {
      setFailure('上下文窗口须为 1,024–4,000,000 之间的整数。'); return
    }
    if (maxTokens !== undefined && (!Number.isSafeInteger(maxTokens) || maxTokens < 1 || maxTokens > 4_000_000
      || (effectiveContext !== undefined && maxTokens > effectiveContext))) {
      setFailure('最大输出 token 数须为正整数，且不超过上下文窗口或 4,000,000。'); return
    }
    const name = typeof draft['name'] === 'string' ? draft['name'].trim() : ''
    if (name.length > 200) { setFailure('模型显示名称最多 200 个字符。'); return }
    const invalid = validateReasoningEfforts([draft])
    if (invalid !== undefined) { setFailure(modelCopy[invalid.key]); return }
    const vision = Array.isArray(draft['input']) && draft['input'].includes('image')
    const input = draft['reasoningEfforts'] as Record<string, string | null> | undefined
    const reasoning = input === undefined ? false : Object.fromEntries(Object.entries(input)
      .filter((item): item is [string, string] => typeof item[1] === 'string'))
    if (reasoning !== false && Object.values(reasoning).some(wire => wire.length > 128)) {
      setFailure('API 参数值最多 128 个字符。'); return
    }
    const effortKey = (value: typeof reasoning) => value === false ? '' : JSON.stringify(Object.entries(value).sort())
    setFailure(undefined)
    save({
      ...(name === '' || name === (defaults.name ?? entry.modelName) ? {} : { name }),
      ...(contextWindow === undefined || contextWindow === defaults.contextWindow ? {} : { contextWindow }),
      ...(maxTokens === undefined || maxTokens === defaults.maxTokens ? {} : { maxTokens }),
      ...(vision === (defaults.vision ?? false) ? {} : { vision }),
      ...(effortKey(reasoning) === effortKey(defaultReasoning) ? {} : { reasoning }),
    })
  }
  return (
    <div className={css.group} data-testid="mcu-model-settings-editor">
      <ModelRow model={draft} rowKey={1} position={1} fixedIdentity requireText inputField="input"
        reasoningLevels={REASONING_LEVELS} expanded={expanded} disabled={busy} t={key => modelCopy[key]}
        contextWindow={{ value: context, placeholder: spelling(defaults.contextWindow), onChange: setContext }}
        maxTokens={{ value: output, placeholder: spelling(defaults.maxTokens), onChange: setOutput }}
        onFieldChange={(field, value) => { if (field === 'name') setDraft(current => ({ ...current, name: value })) }}
        onChange={setDraft} onToggle={() => setExpanded(value => !value)} />
      {failure === undefined ? null : <p className={css.error} role="alert">{failure}</p>}
      <div className={css.control}>
        <Button variant="outline" size="sm" disabled={busy} onClick={apply}>保存</Button>
        <Button variant="outline" size="sm" disabled={busy || override === undefined} onClick={() => save({})}>恢复目录默认</Button>
        <Button variant="outline" size="sm" disabled={busy} onClick={cancel}>取消</Button>
      </div>
    </div>
  )
}

export function McuLocalSettings({ section }: { section: McuLocalSection }) {
  const [preferences, setPreferences] = useState<LocalPreferences>({})
  const [models, setModels] = useState<readonly ModelEntry[]>([])
  const [currentModelKey, setCurrentModelKey] = useState<string | undefined>()
  const [query, setQuery] = useState('')
  const [mcp, setMcp] = useState<McpStatus | undefined>(undefined)
  const [data, setData] = useState<DataStorageStatus | undefined>(undefined)
  const [templates, setTemplates] = useState<PromptTemplatesStatus | undefined>(undefined)
  const [environmentDir, setEnvironmentDir] = useState('')
  const [editingModel, setEditingModel] = useState<string | undefined>()
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState<string | undefined>(undefined)
  const [failure, setFailure] = useState<string | undefined>(undefined)
  const [editing, setEditing] = useState<string | null>(null)
  const [form, setForm] = useState({ id: '', command: '', args: '', cwd: '', env: '', trusted: true, enabled: true })
  const [templateEditing, setTemplateEditing] = useState<{ scope: 'global' | 'project'; name: string } | null>(null)
  const [templateForm, setTemplateForm] = useState({ name: '', description: '', argumentHint: '', body: '' })

  const load = async (): Promise<void> => {
    const host = window.localDshHost
    if (host === undefined) { setFailure('本地 Host 桥不可用。'); return }
    try {
      const [nextPreferences, catalog, nextMcp, nextData, nextTemplates, view] = await Promise.all([
        host.getPreferences?.() ?? Promise.resolve({}),
        section === 'models' ? host.providers?.({ op: 'modelCatalog' }) ?? Promise.resolve({ models: [] }) : undefined,
        section === 'mcp' ? host.mcp?.({ op: 'status' }) : undefined,
        section === 'data' ? host.dataStorage?.({ op: 'status' }) : undefined,
        section === 'templates' ? host.promptTemplates?.({ op: 'list' }) : undefined,
        section === 'models' ? host.getView?.().catch(() => undefined) : undefined,
      ])
      setPreferences(nextPreferences)
      setEnvironmentDir(nextPreferences.uiEnvironment?.agentDir ?? '')
      const entries = (catalog as { models?: readonly ModelEntry[] } | undefined)?.models ?? []
      setModels(entries)
      const current = view?.snapshot?.coding?.model
      setCurrentModelKey(current === undefined ? undefined : `${current.providerId}\u0000${current.modelId}`)
      if (nextMcp !== undefined) setMcp(nextMcp as McpStatus)
      if (nextData !== undefined) setData(nextData as DataStorageStatus)
      if (nextTemplates !== undefined) setTemplates(nextTemplates as PromptTemplatesStatus)
      setFailure(undefined)
    } catch (error) {
      setFailure(error instanceof Error ? error.message : String(error))
    }
  }

  useEffect(() => { void load() }, [])

  const refreshModels = async (): Promise<void> => {
    const host = window.localDshHost
    if (host?.providers === undefined) { setFailure('本地 Host 桥不可用。'); return }
    if (busy) return
    setBusy(true)
    setFailure(undefined)
    setMessage(undefined)
    try {
      const result = await host.providers({ op: 'refreshModelCatalog' }) as {
        models?: readonly ModelEntry[]
        aborted?: boolean
        failedProviders?: readonly string[]
      } | undefined
      if (result === undefined) throw new Error('模型目录刷新失败。')
      setModels(result.models ?? [])
      const failed = result.failedProviders ?? []
      if (result.aborted === true) setFailure('模型目录刷新超时，已保留原有目录。')
      else if (failed.length > 0) setFailure(`部分提供方刷新失败：${failed.join('、')}。其余目录已更新。`)
      else setMessage(`模型目录已刷新，共 ${result.models?.length ?? 0} 个模型。`)
    } catch (error) {
      setFailure(error instanceof Error ? error.message : String(error))
    } finally {
      setBusy(false)
    }
  }

  const hidden = useMemo(() => new Set((preferences.uiModels?.hidden ?? []).map(ref => `${ref.providerId}\u0000${ref.modelId}`)), [preferences.uiModels])
  const filteredModels = useMemo(() => {
    const text = query.trim().toLowerCase()
    const matches = models.filter(entry => text === '' || `${entry.providerName} ${entry.providerId} ${entry.modelName} ${entry.modelId}`.toLowerCase().includes(text))
    const current = matches.findIndex(entry => `${entry.providerId}\u0000${entry.modelId}` === currentModelKey)
    if (current > 0) matches.unshift(...matches.splice(current, 1))
    return matches
  }, [models, query, currentModelKey])

  const persist = async (patch: LocalPreferences): Promise<void> => {
    const host = window.localDshHost
    if (host?.setPreferences === undefined) { setFailure('当前未连接本地偏好存储。'); return }
    setBusy(true)
    setFailure(undefined)
    try {
      const ok = await host.setPreferences(patch)
      if (!ok) throw new Error('保存失败。')
      setPreferences(current => mergePreferences(current, patch))
      window.dispatchEvent(new CustomEvent('mcu:preferences-changed'))
    } catch (error) {
      setFailure(error instanceof Error ? error.message : String(error))
    } finally {
      setBusy(false)
    }
  }

  const toggleModel = (entry: ModelEntry): void => {
    const key = `${entry.providerId}\u0000${entry.modelId}`
    const current = preferences.uiModels?.hidden ?? []
    const next = hidden.has(key)
      ? current.filter(ref => `${ref.providerId}\u0000${ref.modelId}` !== key)
      : [...current, { providerId: entry.providerId, modelId: entry.modelId }]
    void persist({ uiModels: { hidden: next } })
  }

  const saveModel = async (entry: ModelEntry, metadata: ModelMetadataOverride): Promise<void> => {
    const host = window.localDshHost
    if (busy) return
    if (host?.setPreferences === undefined) { setFailure('当前未连接本地偏好存储。'); return }
    setBusy(true)
    setFailure(undefined)
    setMessage(undefined)
    try {
      const updateOverride = { ...metadata, providerId: entry.providerId, modelId: entry.modelId }
      if (!await host.setPreferences({ uiModels: { updateOverride } })) throw new Error('模型设置保存失败。')
      setEditingModel(undefined)
      setMessage('模型设置已保存。空闲会话立即使用新配置，正在运行的请求结束后应用。')
      window.dispatchEvent(new CustomEvent('mcu:preferences-changed'))
      await load()
    } catch (error) {
      setFailure(error instanceof Error ? error.message : String(error))
    } finally {
      setBusy(false)
    }
  }

  const setComposerSize = (composerSize: ComposerSize): void => {
    document.documentElement.style.setProperty('--dsh-composer-text-max-height', COMPOSER_HEIGHT[composerSize])
    void persist({ uiChat: { composerSize } })
  }

  const refreshMcp = async (): Promise<void> => {
    try {
      const next = await window.localDshHost?.mcp?.({ op: 'status' })
      if (next !== undefined) setMcp(next as McpStatus)
      setFailure(undefined)
    } catch (error) {
      setFailure(error instanceof Error ? error.message : String(error))
    }
  }

  const refreshTemplates = async (): Promise<void> => {
    try {
      const next = await window.localDshHost?.promptTemplates?.({ op: 'list' })
      if (next !== undefined) setTemplates(next as PromptTemplatesStatus)
    } catch (error) {
      setFailure(error instanceof Error ? error.message : String(error))
    }
  }

  const newTemplate = (scope: 'global' | 'project'): void => {
    setTemplateEditing({ scope, name: '' })
    setTemplateForm({ name: '', description: '', argumentHint: '', body: '' })
  }

  const editTemplate = (template: PromptTemplateView): void => {
    setTemplateEditing({ scope: template.scope, name: template.name })
    setTemplateForm({ name: template.name, description: template.description, argumentHint: template.argumentHint, body: template.body })
  }

  const saveTemplate = async (): Promise<void> => {
    if (templateEditing === null || templateForm.name.trim() === '') { setFailure('模板名不能为空。'); return }
    setBusy(true)
    setFailure(undefined)
    try {
      const next = await window.localDshHost?.promptTemplates?.({
        op: 'save', scope: templateEditing.scope, name: templateForm.name.trim(),
        description: templateForm.description, argumentHint: templateForm.argumentHint, body: templateForm.body,
      })
      if (next !== undefined) setTemplates(next as PromptTemplatesStatus)
      setTemplateEditing(null)
    } catch (error) {
      setFailure(error instanceof Error ? error.message : String(error))
    } finally {
      setBusy(false)
    }
  }

  const deleteTemplate = async (template: PromptTemplateView): Promise<void> => {
    if (!window.confirm(`删除模板「/${template.name}」？`)) return
    setBusy(true)
    try {
      const next = await window.localDshHost?.promptTemplates?.({ op: 'delete', scope: template.scope, name: template.name })
      if (next !== undefined) setTemplates(next as PromptTemplatesStatus)
    } catch (error) {
      setFailure(error instanceof Error ? error.message : String(error))
    } finally {
      setBusy(false)
    }
  }

  const installStarters = async (scope: 'global' | 'project'): Promise<void> => {
    setBusy(true)
    try {
      const next = await window.localDshHost?.promptTemplates?.({ op: 'install-starters', scope })
      if (next !== undefined) setTemplates(next as PromptTemplatesStatus)
    } catch (error) {
      setFailure(error instanceof Error ? error.message : String(error))
    } finally {
      setBusy(false)
    }
  }

  const editServer = (server: McpServer): void => {
    setEditing(server.id)
    setForm({
      id: server.id,
      command: server.command,
      args: (server.args ?? []).join('\n'),
      cwd: server.cwd ?? '',
      env: Object.entries(server.env ?? {}).map(([key, value]) => `${key}=${value}`).join('\n'),
      trusted: server.trusted === true,
      enabled: server.enabled !== false,
    })
  }

  const resetForm = (): void => {
    setEditing(null)
    setForm({ id: '', command: '', args: '', cwd: '', env: '', trusted: true, enabled: true })
  }

  const saveServer = async (): Promise<void> => {
    const args = form.args.split('\n').map(line => line.trim()).filter(line => line !== '')
    const env: Record<string, string> = {}
    for (const line of form.env.split('\n').map(value => value.trim()).filter(value => value !== '')) {
      const index = line.indexOf('=')
      if (index <= 0) { setFailure('环境变量格式应为 KEY=VALUE，每行一个。'); return }
      env[line.slice(0, index).trim()] = line.slice(index + 1)
    }
    const server: McpServer = {
      id: form.id.trim(),
      command: form.command.trim(),
      ...(args.length === 0 ? {} : { args }),
      ...(form.cwd.trim() === '' ? {} : { cwd: form.cwd.trim() }),
      ...(Object.keys(env).length === 0 ? {} : { env }),
      trusted: form.trusted,
      enabled: form.enabled,
    }
    setBusy(true)
    setFailure(undefined)
    try {
      const next = await window.localDshHost?.mcp?.({ op: 'save', server })
      if (next !== undefined) setMcp(next as McpStatus)
      resetForm()
    } catch (error) {
      setFailure(error instanceof Error ? error.message : String(error))
    } finally {
      setBusy(false)
    }
  }

  const removeServer = async (server: McpServer): Promise<void> => {
    if (!window.confirm(`删除 MCP 服务器「${server.id}」？`)) return
    setBusy(true)
    try {
      const next = await window.localDshHost?.mcp?.({ op: 'remove', id: server.id })
      if (next !== undefined) setMcp(next as McpStatus)
    } catch (error) {
      setFailure(error instanceof Error ? error.message : String(error))
    } finally {
      setBusy(false)
    }
  }

  const restartHost = async (): Promise<void> => {
    if (!window.confirm('重启 Host 会重新装配当前会话，确定继续？')) return
    setBusy(true)
    setFailure(undefined)
    setMessage(undefined)
    try {
      const restarted = await window.localDshHost?.restartHost?.()
      if (restarted !== true) {
        setFailure('Host 重启被拒绝：当前可能有任务运行，或工作区正在切换。请稍后重试。')
        return
      }
      setMessage('Host 正在重启')
    } catch (error) {
      setFailure(error instanceof Error ? error.message : String(error))
    } finally {
      setBusy(false)
    }
  }

  const runDataAction = async (request: Record<string, unknown>, describe: (result: Record<string, unknown>) => string): Promise<void> => {
    const host = window.localDshHost
    if (host?.dataStorage === undefined) { setFailure('数据存储桥不可用。'); return }
    setBusy(true)
    setFailure(undefined)
    setMessage(undefined)
    try {
      const result = await host.dataStorage(request) as Record<string, unknown>
      if (result['cancelled'] === true) return
      setMessage(describe(result))
      const next = await host.dataStorage({ op: 'status' })
      if (next !== undefined) setData(next as DataStorageStatus)
    } catch (error) {
      setFailure(error instanceof Error ? error.message : String(error))
    } finally {
      setBusy(false)
    }
  }

  const editSettingsDocument = async (op: 'open' | 'apply' | 'refresh'): Promise<void> => {
    if (op === 'refresh' && !window.confirm('请先保存文本编辑器里的更改。将备份磁盘上的编辑文件，再用当前有效设置替换它；请从同目录备份中合并所需更改。继续？')) return
    setBusy(true)
    setFailure(undefined)
    setMessage(undefined)
    try {
      if (window.localDshHost?.settingsDocument === undefined) throw new Error('设置文档桥不可用。')
      const result = await window.localDshHost.settingsDocument({ op })
      if (op === 'apply') {
        await load()
        window.dispatchEvent(new CustomEvent('mcu:preferences-changed'))
        setMessage(result.restartHostRequired ? '文件更改已应用；Pi 配置目录变更需重启 Host 生效。' : '文件更改已应用。')
        if (result.warning !== undefined) setFailure(result.warning)
      } else if (result.backupFileName !== undefined) {
        setMessage(`已读取当前设置并打开。原编辑保留在同目录的 ${result.backupFileName}；请合并所需更改、保存，再点击“应用文件更改”。`)
      } else setMessage('已在系统文本编辑器打开。保存后返回此处，点击“应用文件更改”。')
    } catch (error) {
      setFailure(error instanceof Error ? error.message : String(error))
    } finally { setBusy(false) }
  }

  const healthById = new Map((mcp?.health ?? []).map(entry => [entry.id, entry]))
  const templatesFor = (scope: 'global' | 'project'): readonly PromptTemplateView[] =>
    (templates?.templates ?? []).filter(template => template.scope === scope)

  return (
    <div className={css.page}>
      {failure === undefined ? null : <p className={css.error} role="alert">{failure}</p>}
      {message === undefined ? null : <p className={css.notice}>{message}</p>}

      {section === 'models' ? (
        <>
          <section className={css.group} data-testid="mcu-model-visibility">
            <SectionHeading title="模型设置" hint="隐藏只影响模型选择器；高级配置只影响本应用，不改 Pi 的 models.json。容量留空时跟随目录，支持 K / M 写法。提供方新增模型后点击「刷新模型目录」从 Pi 目录重新拉取；自定义服务器请在「提供方」中重新检测。" />
            <div className={css.row}>
              <input className={`${css.input} ${css.searchInput}`} value={query} onChange={event => { setQuery(event.currentTarget.value) }} placeholder="搜索模型、provider 或 id…" aria-label="搜索模型" />
              <span className={css.meta}>已隐藏 {hidden.size} 个</span>
              <Button variant="outline" size="sm" disabled={busy} data-testid="mcu-model-refresh" onClick={() => { void refreshModels() }}>刷新模型目录</Button>
            </div>
            <div className={css.list}>
              {filteredModels.length === 0 ? <p className={css.empty}>没有匹配的模型。</p> : filteredModels.map(entry => {
                const key = `${entry.providerId}\u0000${entry.modelId}`
                const visible = !hidden.has(key)
                const matches = (row: HiddenModelRef) => row.providerId === entry.providerId && row.modelId === entry.modelId
                const override = preferences.uiModels?.overrides?.find(matches) ?? preferences.uiModels?.contextOverrides?.find(matches)
                return (
                  <div key={key} className={css.modelItem}>
                    <div className={css.listRow}>
                      <span className={css.listText}>
                        <span className={css.title}>{entry.modelName}</span>
                        <span className={css.path} title={`${entry.providerName} · ${entry.modelId}`}>{entry.providerName} · {entry.modelId}</span>
                        {key === currentModelKey || override !== undefined ? <span className={css.meta}>
                          {[key === currentModelKey ? '当前会话模型' : undefined, override === undefined ? undefined : '已自定义'].filter(Boolean).join(' · ')}
                        </span> : null}
                      </span>
                      <Button variant="outline" size="sm" disabled={busy || entry.defaults === undefined}
                        aria-label={`高级配置 ${entry.modelName}`} aria-expanded={editingModel === key}
                        onClick={() => setEditingModel(editingModel === key ? undefined : key)}>高级配置</Button>
                      <Switch checked={visible} label={`显示模型 ${entry.modelName}`} disabled={busy} onChange={() => { toggleModel(entry) }} />
                    </div>
                    {editingModel === key ? <ModelSettingsCard entry={entry} override={override} busy={busy}
                      save={metadata => { void saveModel(entry, metadata) }} cancel={() => setEditingModel(undefined)} /> : null}
                  </div>
                )
              })}
            </div>
          </section>
        </>
      ) : null}

      {section === 'chat' ? (
        <section className={css.group} data-testid="mcu-chat-settings">
          <SectionHeading title="会话输入" hint="输入框在开始滚动前最多能增长到多高。" />
          <SegmentedRow id="mcu-composer-size" labelText="输入框大小" value={preferences.uiChat?.composerSize ?? 'half-chat'} options={COMPOSER_OPTIONS}
            onChange={setComposerSize} disabled={busy} />
          <SectionHeading title="命令审批" hint="自动审批在工作区沙箱内直接执行项目命令；逐次审批每条项目命令都需要确认。烧录、擦除等设备写操作始终确认。" />
          <SegmentedRow id="mcu-command-approval" labelText="命令审批" value={preferences.defaultCommandApproval ?? 'auto'} options={COMMAND_APPROVAL_OPTIONS}
            onChange={value => { void persist({ defaultCommandApproval: value }) }} disabled={busy} />
        </section>
      ) : null}

      {section === 'terminal' ? (
        <section className={css.group} data-testid="mcu-terminal-settings">
          <SectionHeading title="终端" hint="仅影响新打开的终端标签页。" />
          <SettingsRow title="默认 shell" hint={TERMINAL_SHELLS.find(item => item.value === (preferences.uiTerminal?.shell ?? 'auto'))?.hint ?? ''}>
            <select aria-label="默认 shell" className={css.select} value={preferences.uiTerminal?.shell ?? 'auto'}
              onChange={event => { void persist({ uiTerminal: { shell: event.currentTarget.value as TerminalShell } }) }}>
              {TERMINAL_SHELLS.map(item => <option key={item.value} value={item.value}>{item.label}</option>)}
            </select>
          </SettingsRow>
          <SettingsRow title="回滚缓冲" hint="重新接入终端时恢复的历史行数。">
            <select aria-label="回滚缓冲" className={css.select} value={String(preferences.uiTerminal?.scrollbackLines ?? 1000)}
              onChange={event => { void persist({ uiTerminal: { scrollbackLines: Number(event.currentTarget.value) } }) }}>
              {SCROLLBACK_OPTIONS.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
            </select>
          </SettingsRow>
        </section>
      ) : null}

      {section === 'environment' ? (
        <section className={css.group} data-testid="mcu-environment">
          <SectionHeading title="设置文档" hint="仅包含受支持的非敏感偏好。凭据、MCP 环境变量和 Pi 原始配置需在各自设置页管理；保存文件后需显式应用。发生冲突时先保存编辑器内容，再备份编辑并读取当前设置，合并备份后应用。" />
          <SettingsRow title="编辑设置文档">
            <Button variant="outline" size="sm" disabled={busy} onClick={() => { void editSettingsDocument('open') }}>打开设置文档</Button>
            <Button variant="primary" size="sm" disabled={busy} onClick={() => { void editSettingsDocument('apply') }}>应用文件更改</Button>
            <Button variant="outline" size="sm" disabled={busy} onClick={() => { void editSettingsDocument('refresh') }}>备份编辑并读取当前设置</Button>
          </SettingsRow>
          <SectionHeading title="环境" hint="Pi 的配置目录包含 auth.json、models.json 与全局 prompts；留空使用 ~/.pi/agent。保存后重启 Host 生效。" />
          <SettingsRow title="Pi 配置目录" hint="例如 C:\Users\you\.pi\agent">
            <input className={`${css.input} ${css.mediumInput}`} placeholder="例如 C:\Users\you\.pi\agent" value={environmentDir} aria-label="Pi 配置目录"
              onChange={event => { setEnvironmentDir(event.currentTarget.value) }} />
            <Button variant="primary" size="sm" disabled={busy} onClick={() => {
              void persist({ uiEnvironment: { agentDir: environmentDir.trim() === '' ? undefined : environmentDir.trim() } })
                .then(() => refreshTemplates())
            }}>保存</Button>
          </SettingsRow>
        </section>
      ) : null}

      {section === 'templates' ? (
        <section className={css.group} data-testid="mcu-prompt-templates">
          <SectionHeading title="Prompt 模板" hint="把 Markdown 模板变成 /name 命令；项目模板在工作区 .pi/prompts，全局模板在 Pi agent 目录的 prompts。" />
          {(['project', 'global'] as const).map(scope => (
            <div key={scope} data-testid={`mcu-prompt-scope-${scope}`} className={css.scopeBlock}>
              <div className={css.scopeHeader}>
                <span className={css.scopeTitle}>{scope === 'project' ? '项目模板' : '全局模板'}</span>
                <span className={css.scopePath}>{scope === 'project' ? templates?.projectDir : templates?.globalDir}</span>
                <span className={css.actions}>
                  <Button variant="outline" size="sm" disabled={busy} onClick={() => { newTemplate(scope) }}>新建</Button>
                  <Button variant="outline" size="sm" disabled={busy} onClick={() => { void installStarters(scope) }}>导入起始模板</Button>
                </span>
              </div>
              {templatesFor(scope).length === 0 ? <p className={css.empty}>还没有模板。</p> : (
                <div className={css.list}>
                  {templatesFor(scope).map(template => (
                    <div key={`${scope}:${template.name}`} className={css.listRow} data-testid={`mcu-prompt-template-${scope}-${template.name}`}>
                      <span className={css.listText}>
                        <span className={css.title}>/{template.name}</span>
                        <span className={css.path}>{template.description || template.argumentHint || '无描述'}</span>
                      </span>
                      <span className={css.actions}>
                        <Button variant="outline" size="sm" disabled={busy} onClick={() => { editTemplate(template) }}>编辑</Button>
                        <Button variant="outline" size="sm" disabled={busy} onClick={() => { void deleteTemplate(template) }}>删除</Button>
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          ))}
          {templateEditing === null ? null : (
            <div className={css.form}>
              <span className={css.formTitle}>{templateEditing.name === '' ? `新建${templateEditing.scope === 'project' ? '项目' : '全局'}模板` : `编辑 /${templateEditing.name}`}</span>
              <input className={css.input} placeholder="模板名，例如 review" value={templateForm.name} disabled={templateEditing.name !== ''} aria-label="模板名" onChange={event => { setTemplateForm({ ...templateForm, name: event.currentTarget.value }) }} />
              <input className={css.input} placeholder="描述（可选）" value={templateForm.description} aria-label="模板描述" onChange={event => { setTemplateForm({ ...templateForm, description: event.currentTarget.value }) }} />
              <input className={css.input} placeholder="参数提示，例如 [path] [focus]" value={templateForm.argumentHint} aria-label="模板参数提示" onChange={event => { setTemplateForm({ ...templateForm, argumentHint: event.currentTarget.value }) }} />
              <textarea className={css.textarea} placeholder="模板正文，支持 $1 / ${1:-默认值} / $ARGUMENTS" value={templateForm.body} aria-label="模板正文" onChange={event => { setTemplateForm({ ...templateForm, body: event.currentTarget.value }) }} />
              <div className={css.actions}>
                <Button variant="primary" size="sm" disabled={busy} onClick={() => { void saveTemplate() }}>保存</Button>
                <Button variant="outline" size="sm" disabled={busy} onClick={() => { setTemplateEditing(null) }}>取消</Button>
              </div>
            </div>
          )}
          {templates?.error === undefined ? null : <p className={css.error}>模板目录读取失败：{templates.error}</p>}
        </section>
      ) : null}

      {section === 'data' ? (
        <section className={css.group} data-testid="mcu-data-storage">
          <SectionHeading title="数据与存储" hint="应用数据根保存会话、知识库、偏好和授权；Electron profile 与 Pi 的 ~/.pi/agent 独立存放。" />
          <SettingsRow title="应用数据根" hint={data?.root ?? '读取中…'}>
            <Button variant="outline" size="sm" disabled={busy} onClick={() => { void runDataAction({ op: 'open' }, () => '已打开应用数据根。') }}>打开文件夹</Button>
            <Button variant="outline" size="sm" disabled={busy} onClick={() => { void load() }}>刷新</Button>
          </SettingsRow>
          <div className={css.list}>
            {(data?.categories ?? []).map(row => (
              <div key={row.id} className={css.listRow} data-testid={`mcu-data-category-${row.id}`}>
                <span className={css.title}>{row.label}</span>
                <span className={css.meta}>{formatBytes(row.bytes)}</span>
              </div>
            ))}
          </div>
          <SettingsRow title="清理缓存" hint="只删除可重建缓存，不动会话、知识库、凭据和 Electron profile。">
            <Button variant="outline" size="sm" disabled={busy} onClick={() => {
              if (window.confirm('清理可重建缓存？')) void runDataAction({ op: 'clear-cache' }, () => '缓存已清理。')
            }}>清理缓存</Button>
          </SettingsRow>
          <SectionHeading title="工作区数据" hint="删除会话、输入框草稿、事件和该工作区的权限、信任与知识绑定。工作区登记保留。删除当前工作区数据前请先切换。" />
          <div className={css.list}>
            {(data?.workspaces ?? []).length === 0 ? <p className={css.empty}>没有工作区数据条目。</p> : (data?.workspaces ?? []).map(workspace => (
              <div key={workspace.workspaceId} className={css.listRow} data-testid={`mcu-data-workspace-${workspace.workspaceId}`}>
                <span className={css.listText}>
                  <span className={css.title}>{workspace.title}{workspace.detached === true ? '（未分组）' : ''}</span>
                  <span className={css.path}>{workspace.path}</span>
                </span>
                <span className={css.meta}>{workspace.problem === undefined ? formatBytes(workspace.bytes) : '状态根不可用'}</span>
                <Button variant="outline" size="sm" disabled={busy || workspace.problem !== undefined} onClick={() => {
                  void runDataAction({ op: 'delete-workspace', workspaceId: workspace.workspaceId },
                    () => `已删除“${workspace.title}”的数据。`)
                }}>删除数据</Button>
              </div>
            ))}
          </div>
          <SectionHeading title="备份与恢复" hint="备份包含会话、知识库、偏好、授权和输入框草稿，排除凭据、密钥、缓存、日志与备份自身。导入和重置前自动把当前数据备份到 backups/；导入不恢复 MCP 执行信任，服务器需重新确认，完成后需重启应用。" />
          <SettingsRow title="导出备份" hint="生成 ZIP，可用于同版本导入。">
            <Button variant="outline" size="sm" disabled={busy} onClick={() => {
              void runDataAction({ op: 'export' }, result => `已导出 ${String(result['files'] ?? 0)} 个文件到 ${String(result['path'] ?? '')}。`)
            }}>导出…</Button>
          </SettingsRow>
          <SettingsRow title="导入备份" hint="替换当前数据；导入前自动备份。">
            <Button variant="outline" size="sm" disabled={busy} onClick={() => {
              void runDataAction({ op: 'import' }, result => `已导入 ${String(result['files'] ?? 0)} 个文件，自动备份在 ${String(result['backupFile'] ?? '')}。请重启应用。`)
            }}>导入…</Button>
          </SettingsRow>
          <SettingsRow title="重置应用数据" hint="删除应用数据和失败操作留下的临时恢复目录。保留自动备份与 Pi 凭据。">
            <Button variant="outline" size="sm" disabled={busy} onClick={() => {
              void runDataAction({ op: 'reset' }, result => `已重置应用数据，自动备份在 ${String(result['backupFile'] ?? '')}。请重启应用。`)
            }}>重置…</Button>
          </SettingsRow>
        </section>
      ) : null}

      {section === 'mcp' ? (
        <section className={css.group} data-testid="mcu-mcp-settings">
          <SectionHeading title="MCP 服务器" hint={mcp?.override === true
            ? 'MCP 配置由 MCU_MCP_CONFIG 环境变量覆盖；保存/删除会写入该文件，需重启 Host 生效。'
            : '工作区级 stdio 服务器；文件位于应用数据根 stateRoot/mcp.json，保存后需重启 Host 生效。'} />
          <div className={css.actionsWrap}>
            <Button variant="primary" size="sm" disabled={busy} onClick={resetForm}>新建服务器</Button>
            <Button variant="outline" size="sm" disabled={busy} onClick={() => { void refreshMcp() }}>刷新</Button>
            <Button variant="outline" size="sm" disabled={busy} onClick={() => { void restartHost() }}>重启 Host 应用</Button>
          </div>
          <p className={css.meta}>{mcp?.path ?? ''}</p>
          {mcp?.error === undefined ? null : <p className={css.error}>配置文件解析失败：{mcp.error}</p>}
          <div className={css.list}>
            {(mcp?.servers ?? []).length === 0 ? <p className={css.empty}>还没有 MCP 服务器。</p> : (mcp?.servers ?? []).map(server => {
              const health = healthById.get(server.id)
              return (
                <div key={server.id} className={css.listRow} data-testid={`mcu-mcp-server-${server.id}`}>
                  <span className={css.listText}>
                    <span className={css.title}>{server.id} <span className={css.meta}>{server.trusted === true ? '已信任' : '未信任'} · {server.enabled === false ? '已停用' : '已启用'}</span></span>
                    <span className={css.path}>{server.command} {(server.args ?? []).join(' ')}</span>
                    {health === undefined ? null : <span className={css.meta}>运行状态：{health.status} · {health.toolCount} 个工具{health.reason === undefined ? '' : ` · ${health.reason}`}</span>}
                  </span>
                  <span className={css.actions}>
                    <Button variant="outline" size="sm" disabled={busy} onClick={() => { editServer(server) }}>编辑</Button>
                    <Button variant="outline" size="sm" disabled={busy} onClick={() => { void removeServer(server) }}>删除</Button>
                  </span>
                </div>
              )
            })}
          </div>
          <div className={css.form}>
            <span className={css.formTitle}>{editing === null ? '添加服务器' : `编辑 ${editing}`}</span>
            <input className={css.input} placeholder="id（小写字母开头，可含 - _）" value={form.id} aria-label="MCP 服务器 id" onChange={event => { setForm({ ...form, id: event.currentTarget.value }) }} />
            <input className={css.input} placeholder="命令，例如 npx" value={form.command} aria-label="MCP 服务器命令" onChange={event => { setForm({ ...form, command: event.currentTarget.value }) }} />
            <textarea className={css.textarea} placeholder="参数，每行一个" value={form.args} aria-label="MCP 服务器参数" onChange={event => { setForm({ ...form, args: event.currentTarget.value }) }} />
            <input className={css.input} placeholder="工作目录（可选，相对工作区）" value={form.cwd} aria-label="MCP 服务器工作目录" onChange={event => { setForm({ ...form, cwd: event.currentTarget.value }) }} />
            <textarea className={css.textarea} placeholder="环境变量，每行 KEY=VALUE" value={form.env} aria-label="MCP 服务器环境变量" onChange={event => { setForm({ ...form, env: event.currentTarget.value }) }} />
            <label className={css.checkRow}><input type="checkbox" checked={form.trusted} onChange={event => { setForm({ ...form, trusted: event.currentTarget.checked }) }} />我确认信任此服务器（缺失/false 不会启动）</label>
            <label className={css.checkRow}><input type="checkbox" checked={form.enabled} onChange={event => { setForm({ ...form, enabled: event.currentTarget.checked }) }} />启用</label>
            <div className={css.actions}>
              <Button variant="primary" size="sm" disabled={busy || form.id.trim() === '' || form.command.trim() === ''} onClick={() => { void saveServer() }}>{editing === null ? '添加' : '保存'}</Button>
              {editing === null ? null : <Button variant="outline" size="sm" disabled={busy} onClick={resetForm}>取消编辑</Button>}
            </div>
          </div>
        </section>
      ) : null}
    </div>
  )
}

/** 各设置分区：每个模块独立注册，避免所有能力挤在单一「本地设置」页。 */
export function McuModelsSettings() { return <McuLocalSettings section="models" /> }
export function McuChatSettings() { return <McuLocalSettings section="chat" /> }
export function McuTerminalSettings() { return <McuLocalSettings section="terminal" /> }
export function McuEnvironmentSettings() { return <McuLocalSettings section="environment" /> }
export function McuPromptTemplatesSettings() { return <McuLocalSettings section="templates" /> }
export function McuMcpSettings() { return <McuLocalSettings section="mcp" /> }
export function McuDataSettings() { return <McuLocalSettings section="data" /> }
