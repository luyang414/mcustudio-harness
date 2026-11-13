/**
 * McuStudio 本地设置（ThinkRail 设置页设计参考，Apache-2.0）：
 * 模型可见性、会话输入、终端与工作区 MCP 服务器（stdio）。
 * 该组件只通过 `window.localDshHost` 访问受控桥，不直接接触 Node/FS。
 */
import { type CSSProperties, useEffect, useMemo, useState } from 'react'

type TerminalShell = 'auto' | 'pwsh' | 'powershell' | 'cmd'
type ComposerSize = 'compact' | 'roomy' | 'half-chat'

interface HiddenModelRef { providerId: string; modelId: string }
interface LocalPreferences {
  uiModels?: { hidden?: readonly HiddenModelRef[] }
  uiTerminal?: { shell?: TerminalShell; scrollbackLines?: number }
  uiChat?: { composerSize?: ComposerSize }
  uiEnvironment?: { agentDir?: string }
}
interface ModelEntry {
  providerId: string
  providerName: string
  modelId: string
  modelName: string
  reasoningEfforts?: readonly string[]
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
interface McpStatus { path: string; exists: boolean; servers: readonly McpServer[]; error?: string; health?: readonly McpHealth[] }
interface PromptTemplateView {
  name: string
  description: string
  argumentHint: string
  body: string
  scope: 'global' | 'project'
  path: string
}
interface PromptTemplatesStatus { globalDir: string; projectDir: string; templates: readonly PromptTemplateView[]; error?: string }

interface LocalDshHostBridge {
  getPreferences?: () => Promise<LocalPreferences>
  setPreferences?: (patch: unknown) => Promise<boolean>
  providers?: (request: unknown) => Promise<unknown>
  mcp?: (request: unknown) => Promise<unknown>
  promptTemplates?: (request: unknown) => Promise<unknown>
  restartHost?: () => Promise<boolean>
  getView?: () => Promise<{ snapshot?: { mcp?: readonly McpHealth[] } }>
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

const group: CSSProperties = { display: 'flex', flexDirection: 'column', gap: 8, padding: '16px 0', borderBottom: '0.5px solid var(--dsw-alias-border-l2)' }
const title: CSSProperties = { margin: 0, fontSize: 14, fontWeight: 500, lineHeight: '22px', color: 'var(--dsw-alias-label-primary)' }
const description: CSSProperties = { margin: 0, fontSize: 12, lineHeight: '18px', color: 'var(--dsw-alias-label-secondary)' }
const row: CSSProperties = { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, padding: '8px 0' }
const label: CSSProperties = { fontSize: 14, lineHeight: '22px', color: 'var(--dsw-alias-label-primary)' }
const meta: CSSProperties = { fontSize: 12, lineHeight: '18px', color: 'var(--dsw-alias-label-secondary)' }
const input: CSSProperties = { boxSizing: 'border-box', width: '100%', height: 32, padding: '0 8px', borderRadius: 4, border: '0.5px solid var(--dsw-alias-border-l4)', background: 'transparent', color: 'var(--dsw-alias-label-primary)', font: 'inherit', fontSize: 13 }
const select: CSSProperties = { height: 32, minWidth: 180, padding: '0 8px', borderRadius: 4, border: '0.5px solid var(--dsw-alias-border-l4)', background: 'transparent', color: 'var(--dsw-alias-label-primary)', font: 'inherit', fontSize: 13 }
const button: CSSProperties = { height: 32, padding: '0 12px', borderRadius: 4, border: '0.5px solid var(--dsw-alias-border-l4)', background: 'transparent', color: 'var(--dsw-alias-label-primary)', font: 'inherit', fontSize: 13, cursor: 'pointer' }
const primaryButton: CSSProperties = { ...button, background: 'var(--dsw-alias-bg-module-platform)', borderColor: 'var(--dsw-static-neutral-bluish-400)' }
const notice: CSSProperties = { margin: '8px 0 0', padding: '8px 10px', borderRadius: 4, background: 'var(--dsw-alias-bg-module-platform)', fontSize: 12, lineHeight: '18px', color: 'var(--dsw-alias-label-secondary)' }
const errorText: CSSProperties = { ...notice, color: 'var(--dsw-alias-feedback-error, #c53030)' }

function mergePreferences(current: LocalPreferences, patch: LocalPreferences): LocalPreferences {
  return {
    ...current,
    ...patch,
    ...(patch.uiModels === undefined ? {} : { uiModels: { ...current.uiModels, ...patch.uiModels } }),
    ...(patch.uiTerminal === undefined ? {} : { uiTerminal: { ...current.uiTerminal, ...patch.uiTerminal } }),
    ...(patch.uiChat === undefined ? {} : { uiChat: { ...current.uiChat, ...patch.uiChat } }),
  }
}

function SectionTitle({ text, hint }: { text: string; hint: string }) {
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
      <h3 style={title}>{text}</h3>
      <p style={description}>{hint}</p>
    </div>
  )
}

function RadioRow<T extends string>({ labelText, hint, value, options, onChange }: {
  labelText: string
  hint?: string
  value: T
  options: readonly { value: T; label: string }[]
  onChange: (value: T) => void
}) {
  return (
    <div style={row}>
      <span style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
        <span style={label}>{labelText}</span>
        {hint === undefined ? null : <span style={meta}>{hint}</span>}
      </span>
      <span role="radiogroup" aria-label={labelText} style={{ display: 'inline-flex', gap: 6, flexWrap: 'wrap' }}>
        {options.map(option => (
          <label key={option.value} style={{ display: 'inline-flex', alignItems: 'center', gap: 4, fontSize: 13, color: 'var(--dsw-alias-label-primary)' }}>
            <input type="radio" name={labelText} checked={value === option.value} onChange={() => { onChange(option.value) }} />
            {option.label}
          </label>
        ))}
      </span>
    </div>
  )
}

export function McuLocalSettings() {
  const [preferences, setPreferences] = useState<LocalPreferences>({})
  const [models, setModels] = useState<readonly ModelEntry[]>([])
  const [query, setQuery] = useState('')
  const [mcp, setMcp] = useState<McpStatus | undefined>(undefined)
  const [templates, setTemplates] = useState<PromptTemplatesStatus | undefined>(undefined)
  const [environmentDir, setEnvironmentDir] = useState('')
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
      const [nextPreferences, catalog, nextMcp, nextTemplates] = await Promise.all([
        host.getPreferences?.() ?? Promise.resolve({}),
        host.providers?.({ op: 'modelCatalog' }) ?? Promise.resolve({ models: [] }),
        host.mcp?.({ op: 'status' }) ?? Promise.resolve(undefined),
        host.promptTemplates?.({ op: 'list' }) ?? Promise.resolve(undefined),
      ])
      setPreferences(nextPreferences)
      setEnvironmentDir(nextPreferences.uiEnvironment?.agentDir ?? '')
      const entries = (catalog as { models?: readonly ModelEntry[] }).models ?? []
      setModels(entries)
      if (nextMcp !== undefined) setMcp(nextMcp as McpStatus)
      if (nextTemplates !== undefined) setTemplates(nextTemplates as PromptTemplatesStatus)
      setFailure(undefined)
    } catch (error) {
      setFailure(error instanceof Error ? error.message : String(error))
    }
  }

  useEffect(() => { void load() }, [])

  const hidden = useMemo(() => new Set((preferences.uiModels?.hidden ?? []).map(ref => `${ref.providerId}\u0000${ref.modelId}`)), [preferences.uiModels])
  const filteredModels = useMemo(() => {
    const text = query.trim().toLowerCase()
    if (text === '') return models
    return models.filter(entry => `${entry.providerName} ${entry.providerId} ${entry.modelName} ${entry.modelId}`.toLowerCase().includes(text))
  }, [models, query])

  const persist = async (patch: LocalPreferences): Promise<void> => {
    const host = window.localDshHost
    if (host?.setPreferences === undefined) { setFailure('当前未连接本地偏好存储。'); return }
    setBusy(true)
    setFailure(undefined)
    try {
      const ok = await host.setPreferences(patch)
      if (!ok) throw new Error('保存失败。')
      setPreferences(current => mergePreferences(current, patch))
      setMessage('已保存')
      window.dispatchEvent(new CustomEvent('mcu:preferences-changed'))
      window.setTimeout(() => { setMessage(undefined) }, 1500)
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
      setMessage('提示词模板已保存')
      setTemplateEditing(null)
      window.setTimeout(() => { setMessage(undefined) }, 1500)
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
      setMessage('提示词模板已删除')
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
      setMessage('已导入起始模板')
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
      setMessage('MCP 配置已保存；重启 Host 后生效')
      resetForm()
      window.setTimeout(() => { setMessage(undefined) }, 2500)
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
      setMessage('MCP 配置已更新；重启 Host 后生效')
    } catch (error) {
      setFailure(error instanceof Error ? error.message : String(error))
    } finally {
      setBusy(false)
    }
  }

  const restartHost = async (): Promise<void> => {
    if (!window.confirm('重启 Host 会重新装配当前会话，确定继续？')) return
    setBusy(true)
    try {
      await window.localDshHost?.restartHost?.()
      setMessage('Host 正在重启')
    } catch (error) {
      setFailure(error instanceof Error ? error.message : String(error))
    } finally {
      setBusy(false)
    }
  }

  const healthById = new Map((mcp?.health ?? []).map(entry => [entry.id, entry]))
  const templatesFor = (scope: 'global' | 'project'): readonly PromptTemplateView[] =>
    (templates?.templates ?? []).filter(template => template.scope === scope)

  return (
    <div data-testid="mcu-local-settings" style={{ display: 'flex', flexDirection: 'column' }}>
      {failure === undefined ? null : <p style={errorText} role="alert">{failure}</p>}
      {message === undefined ? null : <p style={notice}>{message}</p>}

      <section style={group} data-testid="mcu-model-visibility">
        <SectionTitle text="模型可见性" hint="只影响模型选择器；隐藏的模型仍保留在真实目录中，新模型会自动显示。" />
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <input value={query} onChange={event => { setQuery(event.currentTarget.value) }} placeholder="搜索模型、provider 或 id…" aria-label="搜索模型" style={input} />
          <span style={{ ...meta, flexShrink: 0 }}>已隐藏 {hidden.size} 个</span>
        </div>
        <div style={{ maxHeight: 300, overflowY: 'auto', border: '0.5px solid var(--dsw-alias-border-l2)', borderRadius: 4 }}>
          {filteredModels.length === 0 ? <p style={{ ...meta, padding: 12 }}>没有匹配的模型。</p> : filteredModels.map(entry => {
            const key = `${entry.providerId}\u0000${entry.modelId}`
            const visible = !hidden.has(key)
            return (
              <label key={key} style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '6px 10px', borderBottom: '0.5px solid var(--dsw-alias-border-l2)', cursor: 'pointer' }}>
                <input type="checkbox" checked={visible} onChange={() => { toggleModel(entry) }} aria-label={`显示模型 ${entry.modelName}`} />
                <span style={{ display: 'flex', flexDirection: 'column', minWidth: 0, flex: 1 }}>
                  <span style={{ ...label, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{entry.modelName}</span>
                  <span style={{ ...meta, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{entry.providerName} · {entry.modelId}</span>
                </span>
              </label>
            )
          })}
        </div>
      </section>

      <section style={group} data-testid="mcu-chat-settings">
        <SectionTitle text="会话输入" hint="输入框在开始滚动前最多能增长到多高。" />
        <RadioRow labelText="输入框大小" value={preferences.uiChat?.composerSize ?? 'half-chat'} options={COMPOSER_OPTIONS}
          onChange={setComposerSize} />
      </section>

      <section style={group} data-testid="mcu-terminal-settings">
        <SectionTitle text="终端" hint="仅影响新打开的终端标签页。" />
        <div style={row}>
          <span style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
            <span style={label}>默认 shell</span>
            <span style={meta}>{TERMINAL_SHELLS.find(item => item.value === (preferences.uiTerminal?.shell ?? 'auto'))?.hint ?? ''}</span>
          </span>
          <select aria-label="默认 shell" value={preferences.uiTerminal?.shell ?? 'auto'} style={select}
            onChange={event => { void persist({ uiTerminal: { shell: event.currentTarget.value as TerminalShell } }) }}>
            {TERMINAL_SHELLS.map(item => <option key={item.value} value={item.value}>{item.label}</option>)}
          </select>
        </div>
        <div style={row}>
          <span style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
            <span style={label}>回滚缓冲</span>
            <span style={meta}>重新接入终端时恢复的历史行数。</span>
          </span>
          <select aria-label="回滚缓冲" value={String(preferences.uiTerminal?.scrollbackLines ?? 1000)} style={select}
            onChange={event => { void persist({ uiTerminal: { scrollbackLines: Number(event.currentTarget.value) } }) }}>
            {SCROLLBACK_OPTIONS.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
          </select>
        </div>
      </section>

      <section style={group} data-testid="mcu-environment">
        <SectionTitle text="环境" hint="Pi 的配置目录包含 auth.json、models.json 与全局 prompts；留空使用 ~/.pi/agent。保存后重启 Host 生效。" />
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <input style={input} placeholder="例如 C:\Users\you\.pi\agent" value={environmentDir} aria-label="Pi 配置目录"
            onChange={event => { setEnvironmentDir(event.currentTarget.value) }} />
          <button type="button" style={primaryButton} disabled={busy} onClick={() => {
            void persist({ uiEnvironment: { agentDir: environmentDir.trim() === '' ? undefined : environmentDir.trim() } })
              .then(() => refreshTemplates())
          }}>保存</button>
        </div>
      </section>

      <section style={group} data-testid="mcu-prompt-templates">
        <SectionTitle text="Prompt 模板" hint="把 Markdown 模板变成 /name 命令；项目模板在工作区 .pi/prompts，全局模板在 Pi agent 目录的 prompts。" />
        {(['project', 'global'] as const).map(scope => (
          <div key={scope} data-testid={`mcu-prompt-scope-${scope}`} style={{ display: 'flex', flexDirection: 'column', gap: 6, padding: '6px 0' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <span style={label}>{scope === 'project' ? '项目模板' : '全局模板'}</span>
              <span style={meta}>{scope === 'project' ? templates?.projectDir : templates?.globalDir}</span>
              <span style={{ flex: 1 }} />
              <button type="button" style={button} disabled={busy} onClick={() => { newTemplate(scope) }}>新建</button>
              <button type="button" style={button} disabled={busy} onClick={() => { void installStarters(scope) }}>导入起始模板</button>
            </div>
            {templatesFor(scope).length === 0 ? <span style={meta}>还没有模板。</span> : templatesFor(scope).map(template => (
              <div key={`${scope}:${template.name}`} style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '6px 10px', border: '0.5px solid var(--dsw-alias-border-l2)', borderRadius: 4 }} data-testid={`mcu-prompt-template-${scope}-${template.name}`}>
                <span style={{ display: 'flex', flexDirection: 'column', gap: 2, minWidth: 0, flex: 1 }}>
                  <span style={label}>/{template.name}</span>
                  <span style={{ ...meta, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{template.description || template.argumentHint || '无描述'}</span>
                </span>
                <button type="button" style={button} disabled={busy} onClick={() => { editTemplate(template) }}>编辑</button>
                <button type="button" style={button} disabled={busy} onClick={() => { void deleteTemplate(template) }}>删除</button>
              </div>
            ))}
          </div>
        ))}
        {templateEditing === null ? null : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6, padding: 10, border: '0.5px solid var(--dsw-alias-border-l2)', borderRadius: 4 }}>
            <span style={label}>{templateEditing.name === '' ? `新建${templateEditing.scope === 'project' ? '项目' : '全局'}模板` : `编辑 /${templateEditing.name}`}</span>
            <input style={input} placeholder="模板名，例如 review" value={templateForm.name} disabled={templateEditing.name !== ''} aria-label="模板名" onChange={event => { setTemplateForm({ ...templateForm, name: event.currentTarget.value }) }} />
            <input style={input} placeholder="描述（可选）" value={templateForm.description} aria-label="模板描述" onChange={event => { setTemplateForm({ ...templateForm, description: event.currentTarget.value }) }} />
            <input style={input} placeholder="参数提示，例如 [path] [focus]" value={templateForm.argumentHint} aria-label="模板参数提示" onChange={event => { setTemplateForm({ ...templateForm, argumentHint: event.currentTarget.value }) }} />
            <textarea style={{ ...input, height: 110, padding: 8, resize: 'vertical' } as CSSProperties} placeholder="模板正文，支持 $1 / ${1:-默认值} / $ARGUMENTS" value={templateForm.body} aria-label="模板正文" onChange={event => { setTemplateForm({ ...templateForm, body: event.currentTarget.value }) }} />
            <div style={{ display: 'flex', gap: 8 }}>
              <button type="button" style={primaryButton} disabled={busy} onClick={() => { void saveTemplate() }}>保存</button>
              <button type="button" style={button} disabled={busy} onClick={() => { setTemplateEditing(null) }}>取消</button>
            </div>
          </div>
        )}
        {templates?.error === undefined ? null : <p style={errorText}>模板目录读取失败：{templates.error}</p>}
      </section>

      <section style={{ ...group, borderBottom: 'none' }} data-testid="mcu-mcp-settings">
        <SectionTitle text="MCP 服务器" hint="工作区级 stdio 服务器；保存后需重启 Host 生效。项目级文件为 .mcu-desktop/mcp.json。" />
        <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
          <button type="button" style={primaryButton} disabled={busy} onClick={resetForm}>新建服务器</button>
          <button type="button" style={button} disabled={busy} onClick={() => { void refreshMcp() }}>刷新</button>
          <button type="button" style={button} disabled={busy} onClick={() => { void restartHost() }}>重启 Host 应用</button>
          <span style={meta}>{mcp?.path ?? ''}</span>
        </div>
        {mcp?.error === undefined ? null : <p style={errorText}>配置文件解析失败：{mcp.error}</p>}
        <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
          {(mcp?.servers ?? []).length === 0 ? <p style={meta}>还没有 MCP 服务器。</p> : (mcp?.servers ?? []).map(server => {
            const health = healthById.get(server.id)
            return (
              <div key={server.id} style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '8px 10px', border: '0.5px solid var(--dsw-alias-border-l2)', borderRadius: 4 }} data-testid={`mcu-mcp-server-${server.id}`}>
                <span style={{ display: 'flex', flexDirection: 'column', gap: 2, minWidth: 0, flex: 1 }}>
                  <span style={label}>{server.id} <span style={meta}>{server.trusted === true ? '已信任' : '未信任'} · {server.enabled === false ? '已停用' : '已启用'}</span></span>
                  <span style={{ ...meta, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{server.command} {(server.args ?? []).join(' ')}</span>
                  {health === undefined ? null : <span style={meta}>运行状态：{health.status} · {health.toolCount} 个工具{health.reason === undefined ? '' : ` · ${health.reason}`}</span>}
                </span>
                <button type="button" style={button} disabled={busy} onClick={() => { editServer(server) }}>编辑</button>
                <button type="button" style={button} disabled={busy} onClick={() => { void removeServer(server) }}>删除</button>
              </div>
            )
          })}
        </div>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 6, padding: 10, border: '0.5px solid var(--dsw-alias-border-l2)', borderRadius: 4 }}>
          <span style={label}>{editing === null ? '添加服务器' : `编辑 ${editing}`}</span>
          <input style={input} placeholder="id（小写字母开头，可含 - _）" value={form.id} aria-label="MCP 服务器 id" onChange={event => { setForm({ ...form, id: event.currentTarget.value }) }} />
          <input style={input} placeholder="命令，例如 npx" value={form.command} aria-label="MCP 服务器命令" onChange={event => { setForm({ ...form, command: event.currentTarget.value }) }} />
          <textarea style={{ ...input, height: 64, padding: 8, resize: 'vertical' } as CSSProperties} placeholder="参数，每行一个" value={form.args} aria-label="MCP 服务器参数" onChange={event => { setForm({ ...form, args: event.currentTarget.value }) }} />
          <input style={input} placeholder="工作目录（可选，相对工作区）" value={form.cwd} aria-label="MCP 服务器工作目录" onChange={event => { setForm({ ...form, cwd: event.currentTarget.value }) }} />
          <textarea style={{ ...input, height: 48, padding: 8, resize: 'vertical' } as CSSProperties} placeholder="环境变量，每行 KEY=VALUE" value={form.env} aria-label="MCP 服务器环境变量" onChange={event => { setForm({ ...form, env: event.currentTarget.value }) }} />
          <label style={{ ...meta, display: 'flex', gap: 6, alignItems: 'center' }}><input type="checkbox" checked={form.trusted} onChange={event => { setForm({ ...form, trusted: event.currentTarget.checked }) }} />我确认信任此服务器（缺失/false 不会启动）</label>
          <label style={{ ...meta, display: 'flex', gap: 6, alignItems: 'center' }}><input type="checkbox" checked={form.enabled} onChange={event => { setForm({ ...form, enabled: event.currentTarget.checked }) }} />启用</label>
          <div style={{ display: 'flex', gap: 8 }}>
            <button type="button" style={primaryButton} disabled={busy || form.id.trim() === '' || form.command.trim() === ''} onClick={() => { void saveServer() }}>{editing === null ? '添加' : '保存'}</button>
            {editing === null ? null : <button type="button" style={button} disabled={busy} onClick={resetForm}>取消编辑</button>}
          </div>
        </div>
      </section>
    </div>
  )
}
