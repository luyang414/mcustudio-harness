import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { DEFAULT_NOTIFICATION_PREFERENCES, DEFAULT_THEME, preferencesFileFor, readPreferences, themePreferencesOf, validatePreferencesPatch, writePreferences } from '../src/preferences.js'

it('共享严格校验拒绝未知与非法字段，清空可选值且保留未来字段', () => {
  const root = mkdtempSync(join(tmpdir(), 'prefs-shared-'))
  try {
    writeFileSync(preferencesFileFor(root), JSON.stringify({ developerToolsEnabled: true,
      locale: { preference: 'en', future: 1 }, uiEnvironment: { agentDir: root, future: 2 } }))
    const current = readPreferences(root)
    expect(current.uiEnvironment?.agentDir).toBe(root)
    expect(validatePreferencesPatch(current, { uiTheme: { fontSize: 500 } })).toBeUndefined()
    expect(validatePreferencesPatch(current, { uiTheme: { secret: 'bad' } })).toBeUndefined()
    const next = validatePreferencesPatch(current, { locale: { preference: null }, uiEnvironment: { agentDir: null } })!
    writePreferences(root, next)
    expect(readPreferences(root).locale).toEqual({})
    expect(readPreferences(root).uiEnvironment).toEqual({})
    expect(JSON.parse(readFileSync(preferencesFileFor(root), 'utf8'))).toMatchObject({ locale: { future: 1 }, uiEnvironment: { future: 2 } })
  } finally { rmSync(root, { recursive: true, force: true }) }
})

it('缺失偏好文件时回退默认值并启用完整界面', () => {
  const root = mkdtempSync(join(tmpdir(), 'prefs-default-'))
  try {
    expect(readPreferences(root)).toEqual({ developerToolsEnabled: true })
  } finally { rmSync(root, { recursive: true, force: true }) }
})

it('写入后跨实例读取保持，且落盘为可读 JSON', () => {
  const root = mkdtempSync(join(tmpdir(), 'prefs-write-'))
  try {
    writePreferences(root, { developerToolsEnabled: false })
    expect(readPreferences(root)).toEqual({ developerToolsEnabled: false })
    const raw = JSON.parse(readFileSync(preferencesFileFor(root), 'utf8')) as { developerToolsEnabled: boolean }
    expect(raw.developerToolsEnabled).toBe(false)
  } finally { rmSync(root, { recursive: true, force: true }) }
})

it('损坏或类型错误的文件回退默认值而不抛错', () => {
  const root = mkdtempSync(join(tmpdir(), 'prefs-corrupt-'))
  try {
    writeFileSync(preferencesFileFor(root), '{ not json', 'utf8')
    expect(readPreferences(root)).toEqual({ developerToolsEnabled: true })
    writeFileSync(preferencesFileFor(root), JSON.stringify({ developerToolsEnabled: 'yes' }), 'utf8')
    expect(readPreferences(root)).toEqual({ developerToolsEnabled: true })
  } finally { rmSync(root, { recursive: true, force: true }) }
})

it('新会话默认权限可持久化读取，非法值回退为未设置', () => {
  const root = mkdtempSync(join(tmpdir(), 'prefs-permission-'))
  try {
    writePreferences(root, { developerToolsEnabled: true, defaultPermissionMode: 'read-only' })
    expect(readPreferences(root)).toEqual({ developerToolsEnabled: true, defaultPermissionMode: 'read-only' })

    writeFileSync(preferencesFileFor(root), JSON.stringify({ developerToolsEnabled: true, defaultPermissionMode: 'root' }), 'utf8')
    expect(readPreferences(root)).toEqual({ developerToolsEnabled: true })
  } finally { rmSync(root, { recursive: true, force: true }) }
})

it('命令审批策略可持久化读取并拒绝非法值', () => {
  const root = mkdtempSync(join(tmpdir(), 'prefs-command-approval-'))
  try {
    writePreferences(root, { developerToolsEnabled: true, defaultCommandApproval: 'ask' })
    expect(readPreferences(root)).toEqual({ developerToolsEnabled: true, defaultCommandApproval: 'ask' })
    expect(validatePreferencesPatch(readPreferences(root), { defaultCommandApproval: 'auto' }))
      .toEqual({ developerToolsEnabled: true, defaultCommandApproval: 'auto' })
    expect(validatePreferencesPatch(readPreferences(root), { defaultCommandApproval: 'always' })).toBeUndefined()
    writeFileSync(preferencesFileFor(root), JSON.stringify({ developerToolsEnabled: true, defaultCommandApproval: 'always' }), 'utf8')
    expect(readPreferences(root)).toEqual({ developerToolsEnabled: true })
  } finally { rmSync(root, { recursive: true, force: true }) }
})

it('新会话默认 Agent 预设可持久化、校验并由补丁写入', () => {
  const root = mkdtempSync(join(tmpdir(), 'prefs-agent-preset-'))
  try {
    writePreferences(root, { developerToolsEnabled: true, defaultAgentPreset: 'standard' })
    expect(readPreferences(root)).toEqual({ developerToolsEnabled: true, defaultAgentPreset: 'standard' })
    writePreferences(root, { developerToolsEnabled: true, defaultAgentPreset: 'knowledge' })
    expect(readPreferences(root)).toEqual({ developerToolsEnabled: true, defaultAgentPreset: 'knowledge' })
    writeFileSync(preferencesFileFor(root), JSON.stringify({ developerToolsEnabled: true, defaultAgentPreset: 'template' }), 'utf8')
    expect(readPreferences(root)).toEqual({ developerToolsEnabled: true })
    expect(validatePreferencesPatch(readPreferences(root), { defaultAgentPreset: 'standard' }))
      .toEqual({ developerToolsEnabled: true, defaultAgentPreset: 'standard' })
    expect(validatePreferencesPatch(readPreferences(root), { defaultAgentPreset: 'knowledge' }))
      .toEqual({ developerToolsEnabled: true, defaultAgentPreset: 'knowledge' })
    expect(validatePreferencesPatch(readPreferences(root), { defaultAgentPreset: 'template' })).toBeUndefined()
  } finally { rmSync(root, { recursive: true, force: true }) }
})

it('写入时保留未知字段，避免多版本混跑互相抹字段', () => {
  const root = mkdtempSync(join(tmpdir(), 'prefs-unknown-'))
  try {
    writeFileSync(preferencesFileFor(root), JSON.stringify({ developerToolsEnabled: true, futureField: { keep: 1 } }), 'utf8')
    writePreferences(root, { developerToolsEnabled: false })
    const raw = JSON.parse(readFileSync(preferencesFileFor(root), 'utf8')) as Record<string, unknown>
    expect(raw['futureField']).toEqual({ keep: 1 })
    expect(raw['developerToolsEnabled']).toBe(false)
  } finally { rmSync(root, { recursive: true, force: true }) }
})

it('主题默认值完整合并，非法字段清洗回默认值', () => {
  const root = mkdtempSync(join(tmpdir(), 'prefs-theme-'))
  try {
    expect(readPreferences(root).uiTheme).toBeUndefined()
    expect(themePreferencesOf(readPreferences(root))).toEqual(DEFAULT_THEME)

    writeFileSync(preferencesFileFor(root), JSON.stringify({ developerToolsEnabled: true, uiTheme: {
      preference: 'neon', fontSize: 30, codeFontSize: 11.5, terminalFontSize: '13',
      textFontFamily: 7, codeFontFamily: ' Fira\u0000 Code ', terminalFontFamily: 'x'.repeat(1_100),
    } }), 'utf8')
    const theme = readPreferences(root).uiTheme
    expect(theme).toMatchObject({ preference: 'system', fontSize: 14, codeFontSize: 11, terminalFontSize: 13, textFontFamily: '' })
    expect(theme?.codeFontFamily).toBe('Fira Code')
    expect(theme?.terminalFontFamily).toHaveLength(1024)

    const custom = { preference: 'dark' as const, fontSize: 16, codeFontSize: 12, terminalFontSize: 14,
      textFontFamily: '"Inter"', codeFontFamily: '"Fira Code"', terminalFontFamily: '"Cascadia Mono"' }
    writePreferences(root, { developerToolsEnabled: true, uiTheme: custom })
    expect(readPreferences(root)).toEqual({ developerToolsEnabled: true, uiTheme: custom })
  } finally { rmSync(root, { recursive: true, force: true }) }
})

it('locale 与 ui-conversation 解析合法值，非法值回退默认', () => {
  const root = mkdtempSync(join(tmpdir(), 'prefs-locale-'))
  try {
    writePreferences(root, { developerToolsEnabled: true, locale: { preference: 'zh-Hant-TW' }, uiConversation: { busyEnter: 'steer' } })
    expect(readPreferences(root)).toEqual({ developerToolsEnabled: true, locale: { preference: 'zh-Hant-TW' }, uiConversation: { busyEnter: 'steer' } })

    writeFileSync(preferencesFileFor(root), JSON.stringify({ developerToolsEnabled: true, locale: { preference: 'zh_CN!' }, uiConversation: { busyEnter: 'send' } }), 'utf8')
    expect(readPreferences(root)).toEqual({ developerToolsEnabled: true, locale: {}, uiConversation: { busyEnter: 'queue' } })

    writeFileSync(preferencesFileFor(root), JSON.stringify({ developerToolsEnabled: true, locale: 'zh', uiConversation: 'steer' }), 'utf8')
    expect(readPreferences(root)).toEqual({ developerToolsEnabled: true })
  } finally { rmSync(root, { recursive: true, force: true }) }
})

it('默认模型选择解析保存，reasoningEffort 可选', () => {
  const root = mkdtempSync(join(tmpdir(), 'prefs-model-selection-'))
  try {
    writePreferences(root, { developerToolsEnabled: true, defaultModelSelection: {
      providerId: 'provider-a', modelId: 'model-a', api: 'anthropic-messages', baseUrl: 'https://example.test', reasoningEffort: 'high',
    } })
    expect(readPreferences(root).defaultModelSelection).toEqual({
      providerId: 'provider-a', modelId: 'model-a', api: 'anthropic-messages', baseUrl: 'https://example.test', reasoningEffort: 'high',
    })

    writePreferences(root, { developerToolsEnabled: true, defaultModelSelection: {
      providerId: 'provider-b', modelId: 'model-b', api: 'openai', baseUrl: 'https://example.test/2',
    } })
    const stored = readPreferences(root).defaultModelSelection
    expect(stored).toEqual({ providerId: 'provider-b', modelId: 'model-b', api: 'openai', baseUrl: 'https://example.test/2' })
    expect(stored !== undefined && 'reasoningEffort' in stored).toBe(false)

    writeFileSync(preferencesFileFor(root), JSON.stringify({ developerToolsEnabled: true, defaultModelSelection: { providerId: 'provider-c' } }), 'utf8')
    expect(readPreferences(root)).toEqual({ developerToolsEnabled: true })
  } finally { rmSync(root, { recursive: true, force: true }) }
})

it('模型可见性、终端与会话外观偏好解析并清洗非法值', () => {
  const root = mkdtempSync(join(tmpdir(), 'prefs-local-ui-'))
  try {
    writePreferences(root, {
      developerToolsEnabled: true,
      uiModels: { hidden: [{ providerId: 'commandcode', modelId: 'deepseek/deepseek-v4.1-flash' }, { providerId: '', modelId: 'x' }] },
      uiTerminal: { shell: 'pwsh', scrollbackLines: 16000 },
      uiChat: { composerSize: 'roomy' },
    })
    const parsed = readPreferences(root)
    expect(parsed.uiModels).toEqual({ hidden: [{ providerId: 'commandcode', modelId: 'deepseek/deepseek-v4.1-flash' }] })
    expect(parsed.uiTerminal).toEqual({ shell: 'pwsh', scrollbackLines: 16000 })
    expect(parsed.uiChat).toEqual({ composerSize: 'roomy' })

    writeFileSync(preferencesFileFor(root), JSON.stringify({
      developerToolsEnabled: true,
      uiModels: { hidden: 'nope' },
      uiTerminal: { shell: 'fish', scrollbackLines: -1 },
      uiChat: { composerSize: 'huge' },
    }), 'utf8')
    const cleaned = readPreferences(root)
    expect(cleaned.uiModels).toEqual({ hidden: [] })
    expect(cleaned.uiTerminal).toBeUndefined()
    expect(cleaned.uiChat).toBeUndefined()
  } finally { rmSync(root, { recursive: true, force: true }) }
})

it('模型上下文窗口覆盖只接受 1024–4,000,000 的整数并去重', () => {
  const root = mkdtempSync(join(tmpdir(), 'prefs-model-context-'))
  try {
    writePreferences(root, { developerToolsEnabled: true, uiModels: {
      hidden: [],
      contextOverrides: [
        { providerId: 'commandcode', modelId: 'deepseek/deepseek-v4.1-flash', contextWindow: 500_000 },
        { providerId: 'commandcode', modelId: 'deepseek/deepseek-v4.1-flash', contextWindow: 700_000 },
        { providerId: 'bad', modelId: 'small', contextWindow: 100 },
      ],
    } })
    expect(readPreferences(root).uiModels).toEqual({
      hidden: [],
      contextOverrides: [{ providerId: 'commandcode', modelId: 'deepseek/deepseek-v4.1-flash', contextWindow: 500_000 }],
    })
  } finally { rmSync(root, { recursive: true, force: true }) }
})

it('清空最后一个模型上下文窗口覆盖会删除旧值', () => {
  const root = mkdtempSync(join(tmpdir(), 'prefs-model-context-clear-'))
  try {
    writePreferences(root, { developerToolsEnabled: true, uiModels: {
      hidden: [],
      contextOverrides: [{ providerId: 'commandcode', modelId: 'deepseek/deepseek-v4.1-flash', contextWindow: 500_000 }],
    } })
    expect(readPreferences(root).uiModels?.contextOverrides).toHaveLength(1)
    writePreferences(root, { ...readPreferences(root), uiModels: { hidden: [], contextOverrides: [] } })
    expect(readPreferences(root).uiModels).toEqual({ hidden: [] })
  } finally { rmSync(root, { recursive: true, force: true }) }
})

it('高级模型设置按提供方与模型写入，恢复默认同时移除同一模型的旧上下文覆盖', () => {
  const root = mkdtempSync(join(tmpdir(), 'prefs-model-advanced-'))
  try {
    const ref = { providerId: 'commandcode', modelId: 'deepseek/deepseek-v4.1-flash' }
    const other = { ...ref, providerId: 'other', contextWindow: 64000 }
    writePreferences(root, { developerToolsEnabled: true, uiModels: { hidden: [other], contextOverrides: [
      { ...ref, contextWindow: 500_000 }, other,
    ] } })
    const advanced = { ...ref, contextWindow: 500_000, name: 'Flash', vision: true, maxTokens: 8192, reasoning: { xhigh: 'api-xhigh' } }
    const next = validatePreferencesPatch(readPreferences(root), { uiModels: { updateOverride: advanced } })
    expect(next).toBeDefined()
    writePreferences(root, next!)
    expect(readPreferences(root).uiModels).toEqual({
      hidden: [{ providerId: 'other', modelId: ref.modelId }], contextOverrides: [other], overrides: [advanced],
    })
    for (const patch of [{ apiKey: 'not-a-metadata-field' }, { vision: 'true' }, { maxTokens: 0 }, { reasoning: { unknown: 'low' } }]) {
      expect(validatePreferencesPatch(readPreferences(root), { uiModels: { updateOverride: { ...ref, ...patch } } })).toBeUndefined()
    }
    const reset = validatePreferencesPatch(readPreferences(root), { uiModels: { updateOverride: ref } })
    expect(reset).toBeDefined()
    writePreferences(root, reset!)
    expect(readPreferences(root).uiModels).toEqual({
      hidden: [{ providerId: 'other', modelId: ref.modelId }], contextOverrides: [other],
    })
  } finally { rmSync(root, { recursive: true, force: true }) }
})

it('Pi 环境目录只接受绝对路径，空值表示跟随默认目录', () => {
  const root = mkdtempSync(join(tmpdir(), 'prefs-environment-'))
  try {
    const agentDir = join(root, 'pi-agent')
    writePreferences(root, { developerToolsEnabled: true, uiEnvironment: { agentDir } })
    expect(readPreferences(root).uiEnvironment).toEqual({ agentDir })
    if (process.platform !== 'win32') {
      const spaced = join(root, 'pi-agent ')
      writePreferences(root, { developerToolsEnabled: true, uiEnvironment: { agentDir: spaced } })
      expect(readPreferences(root).uiEnvironment).toEqual({ agentDir: spaced })
      expect(validatePreferencesPatch(readPreferences(root), { uiEnvironment: { agentDir: spaced } })?.uiEnvironment)
        .toEqual({ agentDir: spaced })
    }
    writeFileSync(preferencesFileFor(root), JSON.stringify({ developerToolsEnabled: true, uiEnvironment: { agentDir: 'relative/path' } }), 'utf8')
    expect(readPreferences(root).uiEnvironment).toBeUndefined()
  } finally { rmSync(root, { recursive: true, force: true }) }
})

it('通知偏好默认开启并逐字段解析，非法类型拒绝', () => {
  const root = mkdtempSync(join(tmpdir(), 'prefs-notifications-'))
  try {
    expect(DEFAULT_NOTIFICATION_PREFERENCES).toEqual({ enabled: true, turnComplete: true, approval: true })
    writePreferences(root, { developerToolsEnabled: true, uiNotifications: { ...DEFAULT_NOTIFICATION_PREFERENCES, enabled: false, approval: false } })
    expect(readPreferences(root).uiNotifications).toEqual({ enabled: false, turnComplete: true, approval: false })

    writeFileSync(preferencesFileFor(root), JSON.stringify({ developerToolsEnabled: true, uiNotifications: { enabled: 'yes' } }), 'utf8')
    expect(readPreferences(root).uiNotifications).toBeUndefined()
  } finally { rmSync(root, { recursive: true, force: true }) }
})

it('写入新命名空间时保留顶层未知字段', () => {
  const root = mkdtempSync(join(tmpdir(), 'prefs-unknown-ns-'))
  try {
    writeFileSync(preferencesFileFor(root), JSON.stringify({ developerToolsEnabled: true, futureField: { keep: 1 }, locale: { preference: 'en' },
      uiTheme: { preference: 'dark', futureNested: 7 } }), 'utf8')
    writePreferences(root, { ...readPreferences(root), uiConversation: { busyEnter: 'steer' } })
    const raw = JSON.parse(readFileSync(preferencesFileFor(root), 'utf8')) as Record<string, unknown>
    expect(raw['futureField']).toEqual({ keep: 1 })
    expect(raw['locale']).toEqual({ preference: 'en' })
    expect(raw['uiConversation']).toEqual({ busyEnter: 'steer' })
    expect(raw['uiTheme']).toMatchObject({ preference: 'dark', futureNested: 7 })
  } finally { rmSync(root, { recursive: true, force: true }) }
})
