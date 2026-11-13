/**
 * Host 侧的用户级偏好读取。
 *
 * `preferences.json` 的唯一写入者是 Electron Main；Host 只读，并在每次需要默认值时
 * 重新读取，因此不会与 Main 产生字段级并发覆盖。目录由 `MCU_PREFERENCE_DIR` 传入。
 */

import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { CodingPermissionMode } from '@agent-desktop/desktop-protocol'

/** 用户偏好文件名（与 Main 的 `preferences.json` 一致）。 */
export const PREFERENCES_FILE = 'preferences.json'

/** 用户级默认模型选择：新会话或旧 effort-only 会话的路由来源。 */
export interface ModelSelectionPreference {
  readonly providerId: string
  readonly modelId: string
  readonly api?: string
  readonly baseUrl?: string
  readonly reasoningEffort?: string
}

/** Host 关心的用户级偏好子集。 */
export interface HostPreferences {
  /** 新会话的默认权限；缺省时 New session 回落到 workspace-write。 */
  readonly defaultPermissionMode?: CodingPermissionMode
  /** 全局默认模型选择（最近一次 selectModel 即默认）；缺省时使用旧工作区 model.json 或自动挑选。 */
  readonly defaultModelSelection?: ModelSelectionPreference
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
 * 读取当前用户偏好；目录缺失、文件缺失或损坏都返回空偏好，不抛错。
 * @param env - Host 进程环境，读取 `MCU_PREFERENCE_DIR`。
 * @returns 已校验的偏好子集。
 */
export function readHostPreferences(env: NodeJS.ProcessEnv = process.env): HostPreferences {
  const directory = env.MCU_PREFERENCE_DIR?.trim()
  if (directory === undefined || directory === '') return {}
  const file = join(directory, PREFERENCES_FILE)
  if (!existsSync(file)) return {}
  try {
    const raw: unknown = JSON.parse(readFileSync(file, 'utf8'))
    if (typeof raw !== 'object' || raw === null) return {}
    const record = raw as Record<string, unknown>
    const mode = record['defaultPermissionMode']
    const selection = modelSelectionOf(record['defaultModelSelection'])
    return {
      ...(isPermissionMode(mode) ? { defaultPermissionMode: mode } : {}),
      ...(selection === undefined ? {} : { defaultModelSelection: selection }),
    }
  } catch {
    return {}
  }
}
