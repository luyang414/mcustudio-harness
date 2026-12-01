/** 知识包内资料清单的只读投影：数据手册、参考手册、SDK 和随包器件 Pack。 */
import { existsSync, lstatSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { isProjectSkillRelativePath, type ProjectSkillManifest } from './project-skills.js'

export const KNOWLEDGE_CONTENTS_FILE = 'references/sources/manifest.json'

export interface KnowledgeDocument {
  readonly kind: 'datasheet' | 'reference-manual' | 'manual' | 'other'
  readonly title: string
  readonly version?: string
}

export interface KnowledgeSdk {
  readonly version: string
  readonly root: string
}

export interface KnowledgeDevicePack {
  readonly id: string
  readonly version: string
}

export interface KnowledgeContents {
  readonly documents: readonly KnowledgeDocument[]
  readonly sdk?: KnowledgeSdk
  readonly devicePacks: readonly KnowledgeDevicePack[]
}

export class KnowledgeContentsError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'KnowledgeContentsError'
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function text(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() !== '' ? value : undefined
}

function documentsAt(value: unknown): KnowledgeDocument[] {
  if (value === undefined) return []
  if (!Array.isArray(value) || value.length > 200) throw new KnowledgeContentsError('知识包资料清单无效')
  return value.map((row, index) => {
    if (!isRecord(row)) throw new KnowledgeContentsError(`知识包资料清单第 ${index + 1} 项无效`)
    const title = text(row['title'])
    const kind = row['kind']
    const version = row['version'] === undefined ? undefined : text(row['version'])
    if (title === undefined || (kind !== 'datasheet' && kind !== 'reference-manual' && kind !== 'manual' && kind !== 'other')
      || (row['version'] !== undefined && version === undefined)) {
      throw new KnowledgeContentsError(`知识包资料清单第 ${index + 1} 项无效`)
    }
    return { kind, title, ...(version === undefined ? {} : { version }) }
  })
}

function devicePacksAt(value: unknown): KnowledgeDevicePack[] {
  if (value === undefined) return []
  if (!Array.isArray(value) || value.length > 100) throw new KnowledgeContentsError('知识包器件 Pack 清单无效')
  return value.map((row, index) => {
    if (!isRecord(row)) throw new KnowledgeContentsError(`知识包器件 Pack 第 ${index + 1} 项无效`)
    const id = text(row['id'])
    const version = text(row['version'])
    if (id === undefined || version === undefined) throw new KnowledgeContentsError(`知识包器件 Pack 第 ${index + 1} 项无效`)
    return { id, version }
  })
}

/**
 * 读取知识包内 `references/sources/manifest.json` 的 contents。
 * 兼容 `{ contents: ... }` 和直接对象两种写法；文件不存在时返回 undefined。
 */
export function readKnowledgeContents(directory: string, manifest: ProjectSkillManifest): KnowledgeContents | undefined {
  const declared = manifest.files.some(file => file.path === KNOWLEDGE_CONTENTS_FILE)
  if (!declared) return undefined
  const file = join(directory, ...KNOWLEDGE_CONTENTS_FILE.split('/'))
  if (!existsSync(file)) throw new KnowledgeContentsError('知识包资料清单缺失')
  const info = lstatSync(file)
  if (!info.isFile() || info.isSymbolicLink()) throw new KnowledgeContentsError('知识包资料清单必须是普通文件')
  let raw: unknown
  try {
    raw = JSON.parse(readFileSync(file, 'utf8')) as unknown
  } catch (error) {
    throw new KnowledgeContentsError(`知识包资料清单不可读：${error instanceof Error ? error.message : String(error)}`)
  }
  if (!isRecord(raw)) throw new KnowledgeContentsError('知识包资料清单格式无效')
  const value = isRecord(raw['contents']) ? raw['contents'] : raw
  const documents = documentsAt(value['documents'])
  let sdk: KnowledgeSdk | undefined
  if (value['sdk'] !== undefined) {
    if (!isRecord(value['sdk'])) throw new KnowledgeContentsError('知识包 SDK 信息无效')
    const version = text(value['sdk']['version'])
    const root = text(value['sdk']['root'])
    if (version === undefined || root === undefined || !isProjectSkillRelativePath(root)) {
      throw new KnowledgeContentsError('知识包 SDK 信息无效')
    }
    const prefix = `${root.replace(/\/+$/u, '')}/`
    const files = manifest.files.filter(file => file.path.startsWith(prefix))
    if (files.length === 0) throw new KnowledgeContentsError('知识包 SDK 根目录没有随包文件')
    sdk = { version, root }
  }
  return { documents, ...(sdk === undefined ? {} : { sdk }), devicePacks: devicePacksAt(value['devicePacks']) }
}
