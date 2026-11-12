/** 模型配置的宿主侧持久化：非密钥字段写 workspace 配置，密钥不落盘。 */

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import type { ModelProviderConfig } from '@agent-desktop/runtime-pi'

export function modelFileFor(stateRoot: string): string {
  return join(stateRoot, 'config', 'model.json')
}

export function readPersistedModel(stateRoot: string): ModelProviderConfig | undefined {
  const file = modelFileFor(stateRoot)
  if (!existsSync(file)) return undefined
  try {
    return JSON.parse(readFileSync(file, 'utf8')) as ModelProviderConfig
  } catch {
    return undefined
  }
}

export function persistModel(stateRoot: string, config: ModelProviderConfig): void {
  mkdirSync(dirname(modelFileFor(stateRoot)), { recursive: true })
  // 密钥不写入该文件；真实密钥由调用方在进程内注入或由凭据存储提供。
  const { apiKey: _apiKey, ...safe } = config
  writeFileSync(modelFileFor(stateRoot), `${JSON.stringify(safe, null, 2)}\n`, 'utf8')
}
