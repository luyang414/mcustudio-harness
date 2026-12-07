/**
 * Host 侧的用户级偏好读取。
 *
 * `preferences.json` 的唯一写入者是 Electron Main；Host 只读，并在每次需要默认值时
 * 重新读取，因此不会与 Main 产生字段级并发覆盖。目录由 `MCU_PREFERENCE_DIR` 传入。
 */

import { existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { readModelOverrides, type CodingPermissionMode, type CommandApprovalPolicy, type ModelOverride } from '@mcustudio/desktop-protocol'
import { readRootProjectInstructions, type ProjectResourceGrant } from '@mcustudio/runtime-pi'
import { assertAbsolutePath, isPathInside, readProjectResourceGrants as readResourceGrants, updateProjectResourceGrant, workspaceLegacyId } from '@mcustudio/workspace-fs'

/** 用户偏好文件名（与 Main 的 `preferences.json` 一致）。 */
export const PREFERENCES_FILE = 'preferences.json'
/** 会话权限授权单独存放：工作区可写 `coding-capabilities.json` 永远不能授予权限。 */
export const PERMISSION_GRANTS_FILE = 'permission-grants.json'

interface PermissionGrantRow {
  readonly workspaceId: string
  readonly sessionId: string
  readonly mode: CodingPermissionMode
  readonly confirmedAt: number
}

/** 用户偏好目录必须在工作区外；工作区内的 `MCU_PREFERENCE_DIR` 一律不读取授权。 */
function preferenceDirectory(workspaceRoot: string | undefined, env: NodeJS.ProcessEnv): string | undefined {
  let directory: string
  try {
    directory = assertAbsolutePath('MCU_PREFERENCE_DIR', env.MCU_PREFERENCE_DIR)
  } catch {
    return undefined
  }
  try {
    if (workspaceRoot !== undefined && isPathInside(workspaceRoot, directory)) return undefined
    return directory
  } catch { return undefined }
}

function readPermissionGrants(env: NodeJS.ProcessEnv): PermissionGrantRow[] {
  const directory = preferenceDirectory(undefined, env)
  if (!directory) return []
  const file = join(directory, PERMISSION_GRANTS_FILE)
  if (!existsSync(file)) return []
  try {
    if (statSync(file).size > 1024 * 1024) return []
    const data: unknown = JSON.parse(readFileSync(file, 'utf8'))
    if (typeof data !== 'object' || data === null || !('grants' in data) || !Array.isArray(data.grants)) return []
    return data.grants.slice(0, 2000).flatMap((row: unknown) => {
      if (typeof row !== 'object' || row === null) return []
      const record = row as Record<string, unknown>
      if (typeof record['workspaceId'] !== 'string' || typeof record['sessionId'] !== 'string'
        || typeof record['mode'] !== 'string' || !isPermissionMode(record['mode'])
        || typeof record['confirmedAt'] !== 'number' || !Number.isFinite(record['confirmedAt'])) return []
      return [{ workspaceId: record['workspaceId'], sessionId: record['sessionId'], mode: record['mode'], confirmedAt: record['confirmedAt'] }]
    })
  } catch { return [] }
}

/** 读取某会话在用户级目录中的权限授权；工作区文件无法伪造。 */
export function readSessionPermissionGrant(workspaceRoot: string, workspaceId: string, sessionId: string, env: NodeJS.ProcessEnv): CodingPermissionMode | undefined {
  if (preferenceDirectory(workspaceRoot, env) === undefined) return undefined
  const legacyId = workspaceLegacyId(workspaceRoot)
  const matches = readPermissionGrants(env).filter(row => (row.workspaceId === workspaceId || row.workspaceId === legacyId)
    && row.sessionId === sessionId)
  return matches.sort((left, right) => right.confirmedAt - left.confirmedAt)[0]?.mode
}

/** Host 在用户确认路径上落入会话授权；同会话覆盖旧记录。 */
export function writeSessionPermissionGrant(workspaceRoot: string, workspaceId: string, sessionId: string, mode: CodingPermissionMode, env: NodeJS.ProcessEnv): void {
  const directory = preferenceDirectory(workspaceRoot, env)
  if (directory === undefined) return
  const file = join(directory, PERMISSION_GRANTS_FILE)
  const grants = readPermissionGrants(env).filter(row => !(row.workspaceId === workspaceId && row.sessionId === sessionId))
  grants.push({ workspaceId, sessionId, mode, confirmedAt: Date.now() })
  mkdirSync(directory, { recursive: true })
  const temporary = `${file}.${process.pid}.${Date.now()}.tmp`
  writeFileSync(temporary, `${JSON.stringify({ version: 1, grants }, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 })
  renameSync(temporary, file)
}

const ROOT_INSTRUCTIONS = 'AGENTS.md'

function objectRecord(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined
}

/** Workspace files cannot grant themselves model-context authority. */
export function readProjectResourceGrants(workspace: string, env: NodeJS.ProcessEnv): readonly ProjectResourceGrant[] {
  return readResourceGrants(workspace, env.MCU_PREFERENCE_DIR)
}

/** Undefined means the template has no root rules. Null means the plan cannot prove their bytes. */
export function plannedProjectInstructionsSha256(plan: Record<string, unknown>): string | null | undefined {
  const matching = (items: unknown) => (Array.isArray(items) ? items : []).map(objectRecord)
    .filter(row => row?.['target'] === ROOT_INSTRUCTIONS || row?.['path'] === ROOT_INSTRUCTIONS)
  const files = matching(plan['files'])
  if (files.length === 0) return undefined
  if (files.length !== 1 || (files[0]?.['kind'] !== 'file' && files[0]?.['kind'] !== 'generated')) return null
  const inputs = matching(plan['inputs'])
  const input = inputs[0]
  if (inputs.length !== 1 || input === undefined) return null
  const digest = 'renderedSha256' in input ? input['renderedSha256'] : input['sha256']
  return typeof digest === 'string' && /^sha256:[a-f0-9]{64}$/u.test(digest) ? digest.slice('sha256:'.length) : null
}

/** Called only after the corresponding confirmed generation and config publication succeed. */
export function grantGeneratedProjectInstructions(projectRoot: string, expectedSha256: string, preferenceRoot: string | undefined, assertCurrent: () => void): void {
  updateProjectResourceGrant(projectRoot, preferenceRoot, ROOT_INSTRUCTIONS, { path: ROOT_INSTRUCTIONS }, () => {
    assertCurrent()
    if (readRootProjectInstructions(projectRoot)?.version !== expectedSha256) throw new Error('AGENTS.md 与已确认的工程预览不一致。')
  })
}

/** 用户级默认模型选择：新会话或旧 effort-only 会话的路由来源。 */
export interface ModelSelectionPreference {
  readonly providerId: string
  readonly modelId: string
  readonly api?: string
  readonly baseUrl?: string
  readonly reasoningEffort?: string
}

/** 单个模型的上下文窗口覆盖。 */
export interface HostModelContextOverride {
  readonly providerId: string
  readonly modelId: string
  readonly contextWindow: number
}

/** Host 关心的用户级偏好子集。 */
export interface HostPreferences {
  /** 新会话的默认权限；缺省时 New session 回落到 workspace-write。 */
  readonly defaultPermissionMode?: CodingPermissionMode
  /** 工作区模式的命令审批策略；缺省为自动审批。 */
  readonly defaultCommandApproval?: CommandApprovalPolicy
  /** 新会话的默认 Agent 预设；缺省或不可用时回落 `mcu`。 */
  readonly defaultAgentPreset?: 'standard' | 'mcu' | 'knowledge'
  /** 全局默认模型选择（最近一次 selectModel 即默认）；缺省时使用旧工作区 model.json 或自动挑选。 */
  readonly defaultModelSelection?: ModelSelectionPreference
  /** 模型配置只影响本应用；旧版上下文覆盖作为兼容来源。 */
  readonly uiModels?: { readonly contextOverrides?: readonly HostModelContextOverride[]; readonly overrides?: readonly ModelOverride[] }
}

const PERMISSION_MODES: readonly CodingPermissionMode[] = ['read-only', 'workspace-write', 'danger-full-access']

/** 读取并校验一个用户级模型选择；字段不完整或类型不对时返回 undefined。 */
function modelSelectionOf(value: unknown): ModelSelectionPreference | undefined {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return undefined
  const record = value as Record<string, unknown>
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

/**
 * 判断一个值是否为受支持的权限模式。
 * @param value - 待校验值。
 * @returns 是否为 `read-only` / `workspace-write` / `danger-full-access`。
 */
export function isPermissionMode(value: unknown): value is CodingPermissionMode {
  return PERMISSION_MODES.some((mode) => mode === value)
}

/**
 * 读取当前用户偏好；目录缺失、文件缺失、目录落在工作区内或损坏都返回空偏好，不抛错。
 * @param workspaceRoot - 当前工作区根；用于拒绝工作区内的伪造偏好。
 * @param env - Host 进程环境，读取 `MCU_PREFERENCE_DIR`。
 * @returns 已校验的偏好子集。
 */
export function readHostPreferences(workspaceRoot: string | undefined, env: NodeJS.ProcessEnv = process.env): HostPreferences {
  const directory = preferenceDirectory(workspaceRoot, env)
  if (directory === undefined) return {}
  const file = join(directory, PREFERENCES_FILE)
  if (!existsSync(file)) return {}
  try {
    const raw: unknown = JSON.parse(readFileSync(file, 'utf8'))
    if (typeof raw !== 'object' || raw === null) return {}
    const record = raw as Record<string, unknown>
    const mode = record['defaultPermissionMode']
    const commandApproval = record['defaultCommandApproval']
    const preset = record['defaultAgentPreset']
    const selection = modelSelectionOf(record['defaultModelSelection'])
    const uiModels = record['uiModels']
    const contextOverrides: HostModelContextOverride[] = []
    let overrides: readonly ModelOverride[] = []
    if (typeof uiModels === 'object' && uiModels !== null && !Array.isArray(uiModels)) {
      overrides = readModelOverrides((uiModels as Record<string, unknown>)['overrides'])
      const rawOverrides = (uiModels as Record<string, unknown>)['contextOverrides']
      if (Array.isArray(rawOverrides)) {
        for (const entry of rawOverrides.slice(0, 2000)) {
          if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) continue
          const row = entry as Record<string, unknown>
          const providerId = row['providerId']
          const modelId = row['modelId']
          const contextWindow = row['contextWindow']
          if (typeof providerId !== 'string' || providerId.trim() === '') continue
          if (typeof modelId !== 'string' || modelId.trim() === '') continue
          if (typeof contextWindow !== 'number' || !Number.isInteger(contextWindow) || contextWindow < 1_024 || contextWindow > 4_000_000) continue
          contextOverrides.push({ providerId, modelId, contextWindow })
        }
      }
    }
    return {
      ...(isPermissionMode(mode) ? { defaultPermissionMode: mode } : {}),
      ...(commandApproval === 'auto' || commandApproval === 'ask' ? { defaultCommandApproval: commandApproval } : {}),
      ...(preset === 'standard' || preset === 'mcu' || preset === 'knowledge' ? { defaultAgentPreset: preset } : {}),
      ...(selection === undefined ? {} : { defaultModelSelection: selection }),
      ...(contextOverrides.length === 0 && overrides.length === 0 ? {} : { uiModels: { contextOverrides, overrides } }),
    }
  } catch {
    return {}
  }
}
