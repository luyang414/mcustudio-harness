/** 工程里的模板来源记录：只保存版本引用，模板内容由用户级模板库提供。 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

export interface ProjectTemplatePin {
  readonly id: string
  readonly version: string
  readonly contentFingerprint: string
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

/** 读取 `mcustudio.json.projectTemplate`；不存在或格式不完整时返回 undefined。 */
export function readProjectTemplatePin(root: string): ProjectTemplatePin | undefined {
  let value: unknown
  try {
    value = JSON.parse(readFileSync(join(root, 'mcustudio.json'), 'utf8')) as unknown
  } catch {
    return undefined
  }
  if (!isRecord(value) || !isRecord(value['projectTemplate'])) return undefined
  const { id, version, contentFingerprint } = value['projectTemplate']
  if (typeof id !== 'string' || typeof version !== 'string' || typeof contentFingerprint !== 'string') return undefined
  return { id, version, contentFingerprint }
}
