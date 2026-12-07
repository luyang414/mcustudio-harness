/** 通用设置偏好：Electron 主进程是唯一写入者，Host 只读（见工程手册）。 */

import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { optionalAbsolutePath } from '@mcustudio/workspace-fs'
import { parseModelOverride, readModelOverrides, type CodingPermissionMode, type CommandApprovalPolicy, type ModelOverride } from '@mcustudio/desktop-protocol'

/** DSH `ui-theme` 命名空间对应的主题偏好。 */
export interface ThemePreferences {
  /** 内置主题选择。 */
  preference: 'light' | 'dark' | 'system'
  /** 正文/会话字号（px）。 */
  fontSize: number
  /** 代码块字号（px）。 */
  codeFontSize: number
  /** 终端字号（px）。 */
  terminalFontSize: number
  /** 文本字体列表；空串表示使用内置字体栈。 */
  textFontFamily: string
  /** 代码字体列表；空串表示使用内置字体栈。 */
  codeFontFamily: string
  /** 终端字体列表；空串表示使用内置字体栈。 */
  terminalFontFamily: string
}

/** DSH 原版主题默认值，与 `ThemeSettingsSchema` 的默认一致。 */
export const DEFAULT_THEME: ThemePreferences = {
  preference: 'system',
  fontSize: 14,
  codeFontSize: 11,
  terminalFontSize: 13,
  textFontFamily: '',
  codeFontFamily: '',
  terminalFontFamily: '',
}

/** DSH `locale` 命名空间对应的语言偏好。 */
export interface LocalePreferences {
  /** 显式选择的 BCP 47 语言 id；缺省时跟随系统。 */
  preference?: string
}

/** 忙碌时按 Enter 的行为。 */
export type BusyEnterBehavior = 'queue' | 'steer'

/** DSH `ui-conversation` 命名空间对应的会话输入偏好。 */
export interface ConversationPreferences {
  busyEnter: BusyEnterBehavior
}

/** 模型选择器里被用户隐藏的模型；仅影响选择器，不修改真实模型目录。 */
export interface HiddenModelRef {
  providerId: string
  modelId: string
}

/** 单个模型的上下文窗口覆盖；只作用于本应用新会话，不修改 Pi models.json。 */
export interface ModelContextOverride {
  providerId: string
  modelId: string
  contextWindow: number
}

/** DSH `local-models` 命名空间对应的模型可见性与上下文偏好。 */
export interface ModelVisibilityPreferences {
  hidden: readonly HiddenModelRef[]
  contextOverrides?: readonly ModelContextOverride[]
  overrides?: readonly ModelOverride[]
}

/** Windows 新终端默认 shell：auto 按 pwsh → powershell → cmd 探测。 */
export type TerminalShellPreference = 'auto' | 'pwsh' | 'powershell' | 'cmd'

/** DSH `local-terminal` 命名空间对应的终端偏好。 */
export interface TerminalPreferences {
  shell: TerminalShellPreference
  /** xterm 回滚缓冲行数；0 表示关闭历史。 */
  scrollbackLines: number
}

/** 输入框增长高度：紧凑 / 适中 / 半屏。 */
export type ComposerSizePreference = 'compact' | 'roomy' | 'half-chat'

/** DSH `local-chat` 命名空间对应的会话外观偏好。 */
export interface ChatPreferences {
  composerSize: ComposerSizePreference
}

/** DSH `local-environment` 命名空间对应的 Pi 环境偏好。 */
export interface EnvironmentPreferences {
  /** Pi 配置目录（auth.json / models.json / prompts）；空值表示使用 Pi 默认目录。 */
  agentDir?: string
}

/** 系统通知偏好；通知只在窗口不在前台时显示。 */
export interface NotificationPreferences {
  /** 总开关。 */
  enabled: boolean
  /** 轮次完成时通知。 */
  turnComplete: boolean
  /** 等待权限确认时通知。 */
  approval: boolean
}

/** 通知默认值：开启，但只在窗口失焦时发送。 */
export const DEFAULT_NOTIFICATION_PREFERENCES: NotificationPreferences = {
  enabled: true,
  turnComplete: true,
  approval: true,
}

/** 终端偏好默认值：Windows 自动探测 shell，保留 1000 行回滚。 */
export const DEFAULT_TERMINAL_PREFERENCES: TerminalPreferences = { shell: 'auto', scrollbackLines: 1000 }

/** 会话外观默认值：与 DSH 现有输入框最大高度一致。 */
export const DEFAULT_CHAT_PREFERENCES: ChatPreferences = { composerSize: 'half-chat' }

/** 全局默认模型选择；Main 侧负责解析/保存（切换即默认的写入见 main.ts）。 */
export interface DefaultModelSelection {
  providerId: string
  modelId: string
  api?: string
  baseUrl?: string
  reasoningEffort?: string
}

/**
 * 用户级偏好。
 *
 * `defaultPermissionMode` 是**新会话**的默认权限，不是当前会话权限；当前会话权限
 * 由 Host 按会话记录解析（切换当前会话不改写这里）。
 */
export interface DesktopPreferences {
  /** 与 DSH `ui-settings` 命名空间的 `enabled` 字段一一对应。 */
  developerToolsEnabled: boolean
  /** 新会话默认权限；缺省时 New session 回落到 workspace-write。 */
  defaultPermissionMode?: CodingPermissionMode
  /** 工作区模式的命令审批策略；缺省为自动审批。 */
  defaultCommandApproval?: CommandApprovalPolicy
  /** 新会话默认 Agent 预设；缺省时 Host 使用 `mcu`。 */
  defaultAgentPreset?: 'standard' | 'mcu' | 'knowledge'
  /** 全局默认模型选择（最近一次切换即默认）。 */
  defaultModelSelection?: DefaultModelSelection
  /** 显式语言选择；缺省跟随系统。 */
  locale?: LocalePreferences
  /** 主题设置；缺省/缺失字段使用 {@link DEFAULT_THEME}。 */
  uiTheme?: Partial<ThemePreferences>
  /** 会话输入行为。 */
  uiConversation?: ConversationPreferences
  /** 模型选择器可见性偏好。 */
  uiModels?: ModelVisibilityPreferences
  /** 终端偏好（shell 与回滚行数）。 */
  uiTerminal?: TerminalPreferences
  /** 会话外观偏好（输入框增长高度）。 */
  uiChat?: ChatPreferences
  /** Pi 配置目录偏好。 */
  uiEnvironment?: EnvironmentPreferences
  /** 系统通知：总开关、完成提醒与权限确认提醒。 */
  uiNotifications?: NotificationPreferences
}

/** 新装与缺失值默认开启完整界面（与 DSH 默认一致）。 */
const DEFAULTS: DesktopPreferences = { developerToolsEnabled: true }

/** 与 DSH `LOCALE_ID_PATTERN` 一致：BCP 47 风格的语言 id。 */
export const LOCALE_ID_PATTERN = /^[A-Za-z]{2,8}(?:-[A-Za-z0-9]{1,8})*$/u

/** 判断一个值是否为合法语言 id。 */
export function isLocalePreference(value: unknown): value is string {
  return typeof value === 'string' && LOCALE_ID_PATTERN.test(value)
}

/** 合并存储部分与默认值，得到完整的 `ui-theme` 视图。 */
export function themePreferencesOf(prefs: Pick<DesktopPreferences, 'uiTheme'>): ThemePreferences {
  return { ...DEFAULT_THEME, ...prefs.uiTheme }
}

const THEME_PREFERENCES = ['light', 'dark', 'system'] as const
const FONT_FAMILY_FIELDS = ['textFontFamily', 'codeFontFamily', 'terminalFontFamily'] as const

/**
 * 清洗字体列表：去掉控制字符并限制最长 1024；空串保留为“使用内置字体栈”。
 * 参照 DSH `normalizeFontFamily` 的安全边界，但这里只做存储层简化清洗。
 */
function sanitizeFontFamily(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  // oxlint-disable-next-line no-control-regex -- 控制字符不能进入持久化字体列表
  return value.replace(/[\u0000-\u001f\u007f]/gu, '').trim().slice(0, 1024)
}

/** 主题命名空间存在时逐字段清洗，非法/缺失字段回退默认值。 */
function sanitizeTheme(raw: unknown): ThemePreferences | undefined {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return undefined
  const record = raw as Record<string, unknown>
  const theme: ThemePreferences = { ...DEFAULT_THEME }
  const preference = record['preference']
  if (THEME_PREFERENCES.some(candidate => candidate === preference)) theme.preference = preference as ThemePreferences['preference']
  const fontSize = record['fontSize']
  if (typeof fontSize === 'number' && Number.isInteger(fontSize) && fontSize >= 10 && fontSize <= 22) theme.fontSize = fontSize
  const codeFontSize = record['codeFontSize']
  if (typeof codeFontSize === 'number' && Number.isInteger(codeFontSize) && codeFontSize >= 10 && codeFontSize <= 16) theme.codeFontSize = codeFontSize
  const terminalFontSize = record['terminalFontSize']
  if (typeof terminalFontSize === 'number' && Number.isInteger(terminalFontSize) && terminalFontSize >= 10 && terminalFontSize <= 20) theme.terminalFontSize = terminalFontSize
  for (const field of FONT_FAMILY_FIELDS) {
    const value = sanitizeFontFamily(record[field])
    if (value !== undefined) theme[field] = value
  }
  return theme
}

/** 语言命名空间存在但值非法时回退为“跟随系统”（空对象）。 */
function sanitizeLocale(raw: unknown): LocalePreferences | undefined {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return undefined
  const preference = (raw as Record<string, unknown>)['preference']
  return isLocalePreference(preference) ? { preference } : {}
}

/** 会话输入命名空间存在但值非法时回退默认 `queue`。 */
function sanitizeConversation(raw: unknown): ConversationPreferences | undefined {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return undefined
  const busyEnter = (raw as Record<string, unknown>)['busyEnter']
  return { busyEnter: busyEnter === 'steer' ? 'steer' : 'queue' }
}

/** 模型可见性：最多保留 2000 条非空 ref，同 provider/model 去重，避免偏好文件无限膨胀。 */
function sanitizeModelVisibility(raw: unknown): ModelVisibilityPreferences | undefined {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return undefined
  const record = raw as Record<string, unknown>
  const hidden = record['hidden']
  const seen = new Set<string>()
  const result: HiddenModelRef[] = []
  if (Array.isArray(hidden)) {
    for (const entry of hidden.slice(0, 2000)) {
      if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) continue
      const ref = entry as Record<string, unknown>
      const providerId = ref['providerId']
      const modelId = ref['modelId']
      if (typeof providerId !== 'string' || providerId.trim() === '' || providerId.length > 200) continue
      if (typeof modelId !== 'string' || modelId.trim() === '' || modelId.length > 200) continue
      const key = `${providerId}\u0000${modelId}`
      if (seen.has(key)) continue
      seen.add(key)
      result.push({ providerId, modelId })
    }
  }
  const overrides: ModelContextOverride[] = []
  const rawOverrides = record['contextOverrides']
  if (Array.isArray(rawOverrides)) {
    const seenOverrides = new Set<string>()
    for (const entry of rawOverrides.slice(0, 2000)) {
      if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) continue
      const row = entry as Record<string, unknown>
      const providerId = row['providerId']
      const modelId = row['modelId']
      const contextWindow = row['contextWindow']
      if (typeof providerId !== 'string' || providerId.trim() === '' || providerId.length > 200) continue
      if (typeof modelId !== 'string' || modelId.trim() === '' || modelId.length > 200) continue
      if (typeof contextWindow !== 'number' || !Number.isInteger(contextWindow) || contextWindow < 1_024 || contextWindow > 4_000_000) continue
      const key = `${providerId}\u0000${modelId}`
      if (seenOverrides.has(key)) continue
      seenOverrides.add(key)
      overrides.push({ providerId, modelId, contextWindow })
    }
  }
  const advanced = readModelOverrides(record['overrides'])
  return { hidden: result, ...(overrides.length === 0 ? {} : { contextOverrides: overrides }),
    ...(advanced.length === 0 ? {} : { overrides: advanced }) }
}

/** 终端偏好：shell 只接受四个枚举；回滚行数限制在 0–200000 的整数。 */
function sanitizeTerminal(raw: unknown): TerminalPreferences | undefined {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return undefined
  const record = raw as Record<string, unknown>
  const shell = record['shell']
  const scrollback = record['scrollbackLines']
  const validShell = shell === 'auto' || shell === 'pwsh' || shell === 'powershell' || shell === 'cmd'
  const validScrollback = typeof scrollback === 'number' && Number.isInteger(scrollback) && scrollback >= 0 && scrollback <= 200_000
  if (!validShell && !validScrollback) return undefined
  return {
    shell: validShell ? shell : DEFAULT_TERMINAL_PREFERENCES.shell,
    scrollbackLines: validScrollback ? scrollback : DEFAULT_TERMINAL_PREFERENCES.scrollbackLines,
  }
}

/** 解析可选的 Pi 环境目录；undefined 表示未设置，null 表示非法。 */
function parseAgentDir(value: unknown): string | null | undefined {
  if (value === undefined || value === null || value === '') return undefined
  if (typeof value !== 'string' || value.length > 1024) return null
  try {
    return optionalAbsolutePath('agentDir', value)
  } catch {
    return null
  }
}

/** Pi 环境：agentDir 只接受绝对路径；空串/缺省表示跟随 Pi 默认目录。 */
function sanitizeEnvironment(raw: unknown): EnvironmentPreferences | undefined {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return undefined
  const record = raw as Record<string, unknown>
  const agentDir = parseAgentDir(record['agentDir'])
  if (agentDir === null) return undefined
  return agentDir === undefined ? {} : { agentDir }
}

/** 会话外观：目前只有输入框增长高度一个枚举。 */
function sanitizeChat(raw: unknown): ChatPreferences | undefined {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return undefined
  const composerSize = (raw as Record<string, unknown>)['composerSize']
  if (composerSize !== 'compact' && composerSize !== 'roomy' && composerSize !== 'half-chat') return undefined
  return { composerSize }
}

/** 通知设置：逐字段清洗；对象没有任何已知字段时视为未设置。 */
function sanitizeNotifications(raw: unknown): NotificationPreferences | undefined {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return undefined
  const record = raw as Record<string, unknown>
  const result = { ...DEFAULT_NOTIFICATION_PREFERENCES }
  let touched = false
  for (const field of ['enabled', 'turnComplete', 'approval'] as const) {
    const value = record[field]
    if (value === undefined) continue
    if (typeof value !== 'boolean') return undefined
    result[field] = value
    touched = true
  }
  return touched ? result : undefined
}

/** 默认模型选择必须同时具备非空 providerId/modelId，可选字段仅接受非空字符串。 */
function sanitizeModelSelection(raw: unknown): DefaultModelSelection | undefined {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return undefined
  const record = raw as Record<string, unknown>
  const providerId = record['providerId']
  const modelId = record['modelId']
  if (typeof providerId !== 'string' || providerId.trim() === '' || typeof modelId !== 'string' || modelId.trim() === '') return undefined
  const api = record['api']
  const baseUrl = record['baseUrl']
  const reasoningEffort = record['reasoningEffort']
  return {
    providerId,
    modelId,
    ...(typeof api === 'string' && api.trim() !== '' ? { api } : {}),
    ...(typeof baseUrl === 'string' && baseUrl.trim() !== '' ? { baseUrl } : {}),
    ...(typeof reasoningEffort === 'string' && reasoningEffort.trim() !== '' ? { reasoningEffort } : {}),
  }
}

function sanitize(raw: unknown): DesktopPreferences {
  const record = typeof raw === 'object' && raw !== null ? (raw as Record<string, unknown>) : {}
  const mode = record['defaultPermissionMode']
  const commandApproval = record['defaultCommandApproval']
  const preset = record['defaultAgentPreset']
  const modelSelection = sanitizeModelSelection(record['defaultModelSelection'])
  const locale = sanitizeLocale(record['locale'])
  const uiTheme = sanitizeTheme(record['uiTheme'])
  const uiConversation = sanitizeConversation(record['uiConversation'])
  const uiModels = sanitizeModelVisibility(record['uiModels'])
  const uiTerminal = sanitizeTerminal(record['uiTerminal'])
  const uiChat = sanitizeChat(record['uiChat'])
  const uiEnvironment = sanitizeEnvironment(record['uiEnvironment'])
  const uiNotifications = sanitizeNotifications(record['uiNotifications'])
  return {
    developerToolsEnabled: typeof record['developerToolsEnabled'] === 'boolean'
      ? record['developerToolsEnabled']
      : DEFAULTS.developerToolsEnabled,
    ...(mode === 'read-only' || mode === 'workspace-write' || mode === 'danger-full-access'
      ? { defaultPermissionMode: mode }
      : {}),
    ...(commandApproval === 'auto' || commandApproval === 'ask' ? { defaultCommandApproval: commandApproval } : {}),
    ...(preset === 'standard' || preset === 'mcu' || preset === 'knowledge' ? { defaultAgentPreset: preset } : {}),
    ...(modelSelection === undefined ? {} : { defaultModelSelection: modelSelection }),
    ...(locale === undefined ? {} : { locale }),
    ...(uiTheme === undefined ? {} : { uiTheme }),
    ...(uiConversation === undefined ? {} : { uiConversation }),
    ...(uiModels === undefined ? {} : { uiModels }),
    ...(uiTerminal === undefined ? {} : { uiTerminal }),
    ...(uiChat === undefined ? {} : { uiChat }),
    ...(uiEnvironment === undefined ? {} : { uiEnvironment }),
    ...(uiNotifications === undefined ? {} : { uiNotifications }),
  }
}

/** 读取原始对象；用于写入时保留未知字段，避免多版本混跑时互相抹字段。 */
function readRaw(file: string): Record<string, unknown> {
  try {
    const parsed: unknown = JSON.parse(readFileSync(file, 'utf8'))
    return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed) ? parsed as Record<string, unknown> : {}
  } catch {
    return {}
  }
}

export function preferencesFileFor(userDataPath: string): string {
  return join(userDataPath, 'preferences.json')
}

/** 读取偏好；缺失或损坏时回退默认值，不抛错。 */
export function readPreferences(userDataPath: string): DesktopPreferences {
  const file = preferencesFileFor(userDataPath)
  if (!existsSync(file)) return { ...DEFAULTS }
  try {
    return sanitize(JSON.parse(readFileSync(file, 'utf8')))
  } catch {
    return { ...DEFAULTS }
  }
}

/** 原子写入偏好，避免半截文件；未知字段（含已知命名空间内的未来字段）原样保留。 */
export function writePreferences(userDataPath: string, next: DesktopPreferences): void {
  const file = preferencesFileFor(userDataPath)
  mkdirSync(dirname(file), { recursive: true })
  const temporary = `${file}.tmp`
  const raw = readRaw(file)
  const sanitized = sanitize(next)
  const merged: Record<string, unknown> = { ...raw, ...sanitized }
  // 主题命名空间可能承载未来版本字段；保留未知的嵌套字段（已知字段仍以 sanitized 为准）。
  const previousTheme = raw['uiTheme']
  if (typeof previousTheme === 'object' && previousTheme !== null && !Array.isArray(previousTheme)) {
    merged['uiTheme'] = { ...previousTheme, ...sanitized.uiTheme }
  }
  for (const namespace of ['locale', 'uiConversation', 'uiModels', 'uiTerminal', 'uiChat', 'uiEnvironment', 'uiNotifications'] as const) {
    const previous = raw[namespace]
    const next = sanitized[namespace]
    if (typeof previous === 'object' && previous !== null && !Array.isArray(previous) && next !== undefined) {
      const kept: Record<string, unknown> = { ...previous }
      // Empty optional values clear their known field while retaining future fields.
      if (namespace === 'locale' && !('preference' in next)) delete kept['preference']
      if (namespace === 'uiEnvironment' && !('agentDir' in next)) delete kept['agentDir']
      if (namespace === 'uiModels' && !('contextOverrides' in next)) delete kept['contextOverrides']
      if (namespace === 'uiModels' && !('overrides' in next)) delete kept['overrides']
      merged[namespace] = { ...kept, ...next }
    }
  }
  writeFileSync(temporary, `${JSON.stringify(merged, null, 2)}\n`, 'utf8')
  renameSync(temporary, file)
}

/** Strict shared validator for supported UI preference patches. */
export function validatePreferencesPatch(current: DesktopPreferences, patch: unknown): DesktopPreferences | undefined {
  if (typeof patch !== 'object' || patch === null || Array.isArray(patch)) return undefined
  const input = patch as Record<string, unknown>
  if (!Object.keys(input).every(key => ['defaultAgentPreset', 'defaultCommandApproval', 'locale', 'uiTheme', 'uiConversation', 'uiModels', 'uiTerminal', 'uiChat', 'uiEnvironment', 'uiNotifications'].includes(key))) return undefined
  const next: DesktopPreferences = { ...current }
        if ('defaultCommandApproval' in input) {
          const approval = input['defaultCommandApproval']
          if (approval !== 'auto' && approval !== 'ask') return undefined
          next.defaultCommandApproval = approval
        }
        if ('defaultAgentPreset' in input) {
          const preset = input['defaultAgentPreset']
          if (preset !== 'standard' && preset !== 'mcu' && preset !== 'knowledge') return undefined
          next.defaultAgentPreset = preset
        }
        if ('locale' in input) {
          const section = input['locale']
          if (typeof section !== 'object' || section === null || Array.isArray(section)) return undefined
          const record = section as Record<string, unknown>
          if (!Object.keys(record).every(key => key === 'preference')) return undefined
          if ('preference' in record) {
            const preference = record['preference']
            if (preference === null) next.locale = {}
            else if (isLocalePreference(preference)) next.locale = { preference }
            else return undefined
          }
        }
        if ('uiTheme' in input) {
          const section = input['uiTheme']
          if (typeof section !== 'object' || section === null || Array.isArray(section)) return undefined
          const record = section as Record<string, unknown>
          const theme: Partial<ThemePreferences> = {}
          for (const [field, value] of Object.entries(record)) {
            switch (field) {
              case 'preference':
                if (value !== 'light' && value !== 'dark' && value !== 'system') return undefined
                theme.preference = value
                break
              case 'fontSize':
                if (typeof value !== 'number' || !Number.isInteger(value) || value < 10 || value > 22) return undefined
                theme.fontSize = value
                break
              case 'codeFontSize':
                if (typeof value !== 'number' || !Number.isInteger(value) || value < 10 || value > 16) return undefined
                theme.codeFontSize = value
                break
              case 'terminalFontSize':
                if (typeof value !== 'number' || !Number.isInteger(value) || value < 10 || value > 20) return undefined
                theme.terminalFontSize = value
                break
              case 'textFontFamily':
              case 'codeFontFamily':
              case 'terminalFontFamily':
                if (typeof value !== 'string' || value.length > 1024) return undefined
                theme[field] = value
                break
              default:
                return undefined
            }
          }
          next.uiTheme = { ...themePreferencesOf(current), ...theme }
        }
        if ('uiConversation' in input) {
          const section = input['uiConversation']
          if (typeof section !== 'object' || section === null || Array.isArray(section)) return undefined
          const record = section as Record<string, unknown>
          if (!Object.keys(record).every(key => key === 'busyEnter')) return undefined
          const busyEnter = record['busyEnter']
          if (busyEnter !== undefined && busyEnter !== 'queue' && busyEnter !== 'steer') return undefined
          next.uiConversation = { busyEnter: busyEnter ?? current.uiConversation?.busyEnter ?? 'queue' }
        }
        if ('uiModels' in input) {
          const section = input['uiModels']
          if (typeof section !== 'object' || section === null || Array.isArray(section)) return undefined
          const record = section as Record<string, unknown>
          if (!Object.keys(record).every(key => key === 'hidden' || key === 'contextOverrides' || key === 'overrides' || key === 'updateOverride')
            || ('overrides' in record && 'updateOverride' in record)) return undefined
          const parsed: HiddenModelRef[] = []
          if ('hidden' in record) {
            const hidden = record['hidden']
            if (!Array.isArray(hidden)) return undefined
            for (const entry of hidden) {
              if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) return undefined
              const ref = entry as Record<string, unknown>
              if (!Object.keys(ref).every(key => key === 'providerId' || key === 'modelId')) return undefined
              const providerId = ref['providerId']
              const modelId = ref['modelId']
              if (typeof providerId !== 'string' || providerId.trim() === '' || providerId.length > 200) return undefined
              if (typeof modelId !== 'string' || modelId.trim() === '' || modelId.length > 200) return undefined
              parsed.push({ providerId, modelId })
            }
          } else {
            parsed.push(...(current.uiModels?.hidden ?? []))
          }
          const overrides: ModelContextOverride[] = []
          if ('contextOverrides' in record) {
            const rawOverrides = record['contextOverrides']
            if (!Array.isArray(rawOverrides)) return undefined
            for (const entry of rawOverrides) {
              if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) return undefined
              const row = entry as Record<string, unknown>
              if (!Object.keys(row).every(key => key === 'providerId' || key === 'modelId' || key === 'contextWindow')) return undefined
              const providerId = row['providerId']
              const modelId = row['modelId']
              const contextWindow = row['contextWindow']
              if (typeof providerId !== 'string' || providerId.trim() === '' || providerId.length > 200) return undefined
              if (typeof modelId !== 'string' || modelId.trim() === '' || modelId.length > 200) return undefined
              if (typeof contextWindow !== 'number' || !Number.isInteger(contextWindow) || contextWindow < 1_024 || contextWindow > 4_000_000) return undefined
              overrides.push({ providerId, modelId, contextWindow })
            }
          } else {
            overrides.push(...(current.uiModels?.contextOverrides ?? []))
          }
          let legacy = overrides
          let advanced = current.uiModels?.overrides ?? []
          if ('overrides' in record) {
            const rows = record['overrides']
            if (!Array.isArray(rows) || rows.length > 2_000) return undefined
            advanced = readModelOverrides(rows)
            if (advanced.length !== rows.length) return undefined
          }
          if ('updateOverride' in record) {
            const update = parseModelOverride(record['updateOverride'])
            if (update === undefined) return undefined
            const otherModel = (row: HiddenModelRef) => row.providerId !== update.providerId || row.modelId !== update.modelId
            legacy = legacy.filter(otherModel)
            advanced = advanced.filter(otherModel)
            if (Object.keys(update).length > 2) {
              if (advanced.length >= 2_000) return undefined
              advanced = [...advanced, update]
            }
          }
          next.uiModels = { hidden: parsed, ...(legacy.length === 0 ? {} : { contextOverrides: legacy }),
            ...(advanced.length === 0 ? {} : { overrides: advanced }) }
        }
        if ('uiTerminal' in input) {
          const section = input['uiTerminal']
          if (typeof section !== 'object' || section === null || Array.isArray(section)) return undefined
          const record = section as Record<string, unknown>
          if (!Object.keys(record).every(key => key === 'shell' || key === 'scrollbackLines')) return undefined
          const shell = record['shell']
          const scrollbackLines = record['scrollbackLines']
          if (shell !== undefined && shell !== 'auto' && shell !== 'pwsh' && shell !== 'powershell' && shell !== 'cmd') return undefined
          if (scrollbackLines !== undefined && (typeof scrollbackLines !== 'number' || !Number.isInteger(scrollbackLines)
            || scrollbackLines < 0 || scrollbackLines > 200_000)) return undefined
          const terminal: TerminalPreferences = {
            shell: shell ?? current.uiTerminal?.shell ?? DEFAULT_TERMINAL_PREFERENCES.shell,
            scrollbackLines: scrollbackLines ?? current.uiTerminal?.scrollbackLines ?? DEFAULT_TERMINAL_PREFERENCES.scrollbackLines,
          }
          next.uiTerminal = terminal
        }
        if ('uiChat' in input) {
          const section = input['uiChat']
          if (typeof section !== 'object' || section === null || Array.isArray(section)) return undefined
          const record = section as Record<string, unknown>
          if (!Object.keys(record).every(key => key === 'composerSize')) return undefined
          const composerSize = record['composerSize']
          if (composerSize !== undefined && composerSize !== 'compact' && composerSize !== 'roomy' && composerSize !== 'half-chat') return undefined
          const chat: ChatPreferences = {
            composerSize: composerSize ?? current.uiChat?.composerSize ?? DEFAULT_CHAT_PREFERENCES.composerSize,
          }
          next.uiChat = chat
        }
        if ('uiEnvironment' in input) {
          const section = input['uiEnvironment']
          if (typeof section !== 'object' || section === null || Array.isArray(section)) return undefined
          const record = section as Record<string, unknown>
          if (!Object.keys(record).every(key => key === 'agentDir')) return undefined
          const agentDir = parseAgentDir(record['agentDir'])
          if (agentDir === null) return undefined
          next.uiEnvironment = agentDir === undefined ? {} : { agentDir }
        }
        if ('uiNotifications' in input) {
          const section = input['uiNotifications']
          if (typeof section !== 'object' || section === null || Array.isArray(section)) return undefined
          const record = section as Record<string, unknown>
          if (!Object.keys(record).every(key => key === 'enabled' || key === 'turnComplete' || key === 'approval')) return undefined
          const notifications: NotificationPreferences = { ...DEFAULT_NOTIFICATION_PREFERENCES, ...current.uiNotifications }
          for (const [field, value] of Object.entries(record)) {
            if (typeof value !== 'boolean') return undefined
            notifications[field as keyof NotificationPreferences] = value
          }
          next.uiNotifications = notifications
        }
  return next
}
