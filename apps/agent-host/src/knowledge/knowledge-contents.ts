/** 知识包内资料清单的只读投影：数据手册、参考手册、SDK 和随包器件 Pack。 */
import { existsSync, lstatSync, readFileSync } from 'node:fs'
import { join, posix } from 'node:path'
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
  readonly libraries?: readonly string[]
  readonly toolchains?: readonly string[]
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

function sdkOptions(value: unknown, field: string): readonly string[] | undefined {
  if (value === undefined) return undefined
  if (!Array.isArray(value) || value.some(option => text(option) === undefined)) {
    throw new KnowledgeContentsError(`知识包 SDK ${field} 无效`)
  }
  return value
}

function sdkAt(value: unknown, manifest: ProjectSkillManifest): KnowledgeSdk | undefined {
  if (value === undefined) return undefined
  if (!isRecord(value)) throw new KnowledgeContentsError('知识包 SDK 信息无效')
  const version = text(value['version'])
  const root = text(value['root'])
  if (version === undefined || root === undefined || !isProjectSkillRelativePath(root)) {
    throw new KnowledgeContentsError('知识包 SDK 信息无效')
  }
  if (!manifest.files.some(file => file.path.startsWith(`${root}/`))) {
    throw new KnowledgeContentsError('知识包 SDK 根目录没有随包文件')
  }
  const libraries = sdkOptions(value['libraries'], 'libraries')
  const toolchains = sdkOptions(value['toolchains'], 'toolchains')
  return { version, root, ...(libraries === undefined ? {} : { libraries }), ...(toolchains === undefined ? {} : { toolchains }) }
}

function legacyContents(manifest: ProjectSkillManifest): KnowledgeContents {
  const sources = manifest.sources ?? []
  const sdkSources = sources.filter(source => source['kind'] === 'sdk')
  if (sdkSources.length > 1) throw new KnowledgeContentsError('知识包声明了多个 SDK')
  const sdkSource = sdkSources[0]
  const sdk = sdkSource === undefined ? undefined
    : sdkAt({ version: sdkSource['version'], root: sdkSource['path'] }, manifest)

  const documents = sources.flatMap((source): KnowledgeDocument[] => {
    const kind = source['kind']
    const path = text(source['path'])
    const version = text(source['version'])
    if ((kind !== 'datasheet' && kind !== 'reference') || !path?.startsWith('references/sources/originals/')
      || version === undefined) return []
    return [{ kind: kind === 'reference' ? 'reference-manual' : kind, title: posix.basename(path), version }]
  })
  const devicePacks = sdk === undefined ? [] : manifest.files.flatMap(({ path }) => {
    const prefix = `${sdk.root}/Packs/`
    if (!path.startsWith(prefix)) return []
    const packPath = path.slice(prefix.length)
    const match = /^MDK\/([^/]+)\.(\d+\.\d+\.\d+)\.pack$/u.exec(packPath)
      ?? /^IAR\/([^/]+?)[_-][vV]?(\d+\.\d+\.\d+)\.zip$/u.exec(packPath)
    return match?.[1] === undefined || match[2] === undefined ? [] : [{ id: match[1], version: match[2] }]
  })
  return { documents, ...(sdk === undefined ? {} : { sdk }), devicePacks }
}

/**
 * 读取知识包内 `references/sources/manifest.json` 的 contents。
 * 旧包从根清单 sources 和 files 读取相同资料，包内文件保持原样。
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
  if (raw['contents'] === undefined && isRecord(raw['sources']) && raw['sdk'] === undefined) {
    return legacyContents(manifest)
  }
  const value = isRecord(raw['contents']) ? raw['contents'] : raw
  const documents = documentsAt(value['documents'])
  const sdk = sdkAt(value['sdk'], manifest)
  return { documents, ...(sdk === undefined ? {} : { sdk }), devicePacks: devicePacksAt(value['devicePacks']) }
}
