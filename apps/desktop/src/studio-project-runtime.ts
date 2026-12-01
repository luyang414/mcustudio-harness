/**
 * 把会话 3 的资源库、会话 4 的 Main 创建服务和会话 1 的资源目录接到一起。
 * 生产环境使用 HTTPS 目录；本地联调可用 `MCU_STUDIO_ASSET_CATALOG_FILE` 与
 * `MCU_STUDIO_ASSET_ALLOW_FILE=1`，发布产物路径不进入默认配置。
 */
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import {
  KnowledgeSkillStore,
  TemplateStore,
  defaultKnowledgeReviewFile,
  publishNewProjectConfig,
  readKnowledgeContents,
  readKnowledgeReviews,
  reviewedForGenerator,
  syncProjectKnowledgeReference,
} from '@agent-desktop/desktop-host/knowledge'
import type { ProjectCreationKnowledgeInfo, ProjectCreationKnowledgePin, ProjectCreationTemplatePin } from '@agent-desktop/desktop-protocol'
import type { AppPaths } from './app-paths.js'
import { extractKnowledgeZip, extractTemplateZip } from './knowledge-zip.js'
import { prepareKnowledgePackage } from './studio-project-resources.js'
import {
  fetchStudioAssetArchive,
  fetchStudioAssetCatalog,
  mergeStudioAssetRows,
  parseStudioAssetCatalog,
  type StudioAssetCatalogEntry,
  type StudioAssetRow,
} from './studio-assets.js'
import {
  ProjectCreationService,
  readProjectCreationReceipt,
  type CreationKnowledgeResource,
  type CreationTemplateResource,
  type ProjectCreationConfigWriter,
  type ProjectCreationResources,
  type ProjectCreationServiceOptions,
} from './project-creation.js'
import type { ProjectCreationHost } from './project-creation-ipc.js'

export interface StudioProjectRuntimeOptions {
  readonly reviewFile?: string
  readonly catalogUrl?: string
  readonly catalogFile?: string
  readonly knowledgeStore?: KnowledgeSkillStore
  readonly templateStore?: TemplateStore
  readonly generator?: ProjectCreationServiceOptions['generator']
}

export interface StudioProjectRuntime {
  readonly host: ProjectCreationHost
  readonly catalog: () => Promise<readonly StudioAssetRow[]>
  readonly knowledgeArchive: (pin: ProjectCreationKnowledgePin) => Promise<{
    readonly temporary: string
    readonly file: string
    readonly entry: StudioAssetCatalogEntry
  }>
}

function reviewFileOf(options: StudioProjectRuntimeOptions): string {
  return options.reviewFile ?? process.env.MCU_KNOWLEDGE_REVIEWS ?? defaultKnowledgeReviewFile()
}

function knowledgeInfo(preview: {
  readonly skillId: string
  readonly title?: string
  readonly license?: string
  readonly distribution?: 'local_only' | 'distributable'
  readonly contents?: unknown
}, pin: ProjectCreationKnowledgePin): ProjectCreationKnowledgeInfo {
  return {
    ...pin,
    ...(preview.title === undefined ? {} : { title: preview.title }),
    ...(preview.license === undefined ? {} : { license: preview.license }),
    ...(preview.distribution === undefined ? {} : { distribution: preview.distribution }),
    ...(preview.contents === undefined ? {} : { contents: preview.contents as never }),
  }
}

function localTemplateRows(store: TemplateStore) {
  return store.list().map(template => ({
    templateId: template.templateId,
    version: template.version,
    contentFingerprint: template.contentFingerprint,
    ...(template.manifest.title === undefined ? {} : { title: template.manifest.title }),
    vendor: template.manifest.vendor,
    templateKind: template.manifest.templateKind,
    supports: template.manifest.supports,
  }))
}

function localKnowledgeRows(store: KnowledgeSkillStore) {
  return store.list().flatMap(entry => {
    try {
      const manifest = store.manifest(entry)
      let contents
      try {
        contents = readKnowledgeContents(store.directory(entry), manifest)
      } catch {
        contents = undefined
      }
      return [{
        skillId: entry.skillId,
        version: entry.version,
        contentFingerprint: entry.contentFingerprint,
        title: manifest.title,
        vendor: manifest.vendor,
        ...(manifest.license === undefined ? {} : { license: manifest.license }),
        ...(manifest.distribution === undefined ? {} : { distribution: manifest.distribution }),
        target: manifest.target,
        ...(contents === undefined ? {} : { contents }),
      }]
    } catch {
      return []
    }
  })
}

export function createStudioProjectRuntime(
  paths: Pick<AppPaths, 'home' | 'knowledgeDir'>,
  options: StudioProjectRuntimeOptions = {},
): StudioProjectRuntime {
  const templateStore = options.templateStore ?? new TemplateStore({ root: join(paths.home, 'project-templates') })
  const knowledgeStore = options.knowledgeStore ?? new KnowledgeSkillStore({ root: paths.knowledgeDir })
  const reviewFile = reviewFileOf(options)

  async function entries(): Promise<readonly StudioAssetCatalogEntry[]> {
    const file = options.catalogFile ?? process.env.MCU_STUDIO_ASSET_CATALOG_FILE
    if (file !== undefined && file.trim() !== '') {
      const value = JSON.parse(readFileSync(file, 'utf8')) as unknown
      const data = value !== null && typeof value === 'object' && !Array.isArray(value)
        ? (value as Record<string, unknown>)['data'] ?? value
        : value
      return parseStudioAssetCatalog(data)
    }
    const raw = options.catalogUrl ?? process.env.MCU_STUDIO_ASSET_CATALOG_URL
    if (raw === undefined || raw.trim() === '') return []
    return fetchStudioAssetCatalog(new URL(raw))
  }

  function catalogBase(): URL {
    const raw = options.catalogUrl ?? process.env.MCU_STUDIO_ASSET_CATALOG_URL
    if (raw !== undefined && raw.trim() !== '') return new URL(raw)
    const file = options.catalogFile ?? process.env.MCU_STUDIO_ASSET_CATALOG_FILE
    if (file !== undefined && file.trim() !== '') return pathToFileURL(file)
    throw new Error('未配置桌面资源目录')
  }

  let cachedEntries: readonly StudioAssetCatalogEntry[] | undefined

  async function loadEntries(): Promise<readonly StudioAssetCatalogEntry[]> {
    if (cachedEntries === undefined) cachedEntries = await entries()
    return cachedEntries
  }

  async function ensureTemplate(pin: ProjectCreationTemplatePin): Promise<void> {
    try {
      templateStore.resolve(pin.templateId, pin.version, pin.contentFingerprint)
      return
    } catch { /* Download the fixed release if it is not installed. */ }
    const catalog = await loadEntries()
    const release = catalog.find(entry => entry.kind === 'project-template' && entry.assetId === pin.templateId
      && entry.version === pin.version && entry.contentFingerprint === pin.contentFingerprint)
    if (release === undefined) throw new Error('模板未安装，且资源目录中没有固定版本。')
    const temporary = mkdtempSync(join(tmpdir(), 'studio-template-'))
    try {
      const zip = join(temporary, 'template.zip')
      await fetchStudioAssetArchive(catalogBase(), release, zip)
      const extracted = extractTemplateZip(zip, join(temporary, 'content'))
      templateStore.install(extracted.directory)
    } finally {
      rmSync(temporary, { recursive: true, force: true })
    }
  }

  async function prepareKnowledge(pin: ProjectCreationKnowledgePin): Promise<CreationKnowledgeResource> {
    const installed = knowledgeStore.get(pin.skillId, pin.version)
    if (installed !== undefined) {
      if (installed.contentFingerprint !== pin.contentFingerprint) throw new Error('已安装知识包指纹与请求不一致。')
      const prepared = prepareKnowledgePackage(knowledgeStore, knowledgeStore.directory(installed))
      if (prepared.sdk === undefined) throw new Error('知识包没有包内 SDK。')
      return { pin, preview: knowledgeInfo(prepared.preview, pin), sdk: prepared.sdk,
        install: () => { prepared.install() } }
    }
    const catalog = await loadEntries()
    const release = catalog.find(entry => entry.kind === 'knowledge' && (entry.skillId ?? entry.assetId) === pin.skillId
      && entry.version === pin.version && entry.contentFingerprint === pin.contentFingerprint)
    if (release === undefined) throw new Error('知识包未安装，且资源目录中没有固定版本。')
    const temporary = mkdtempSync(join(tmpdir(), 'studio-knowledge-'))
    try {
      const zip = join(temporary, 'knowledge.zip')
      await fetchStudioAssetArchive(catalogBase(), release, zip)
      const extracted = extractKnowledgeZip(zip, join(temporary, 'content'))
      const prepared = prepareKnowledgePackage(knowledgeStore, extracted.directory, {
        skillId: release.skillId ?? release.assetId, version: release.version,
        contentFingerprint: release.contentFingerprint,
        archiveSha256: release.archive.sha256.replace(/^sha256:/u, ''),
        distribution: release.distribution,
      })
      if (prepared.sdk === undefined) throw new Error('知识包没有包内 SDK。')
      let disposed = false
      return {
        pin, preview: knowledgeInfo(prepared.preview, pin), sdk: prepared.sdk,
        install: () => { prepared.install() },
        dispose: () => {
          if (disposed) return
          disposed = true
          rmSync(temporary, { recursive: true, force: true })
        },
      }
    } catch (error) {
      rmSync(temporary, { recursive: true, force: true })
      throw error
    }
  }

  function verifyTemplate(pin: ProjectCreationTemplatePin): void {
    const template = templateStore.resolve(pin.templateId, pin.version, pin.contentFingerprint)
    const review = reviewedForGenerator(readKnowledgeReviews(reviewFile), {
      skillId: template.templateId, version: template.version,
      contentFingerprint: template.contentFingerprint,
      generatorSha256: template.entry.sha256.replace(/^sha256:/u, ''),
    })
    if (review === undefined) throw new Error('模板未通过应用受信审阅记录。')
  }

  const resources: ProjectCreationResources = {
    resolveTemplate(pin) {
      const template = templateStore.resolve(pin.templateId, pin.version, pin.contentFingerprint)
      return {
        pin: { templateId: template.templateId, version: template.version, contentFingerprint: template.contentFingerprint },
        ...(template.manifest.title === undefined ? {} : { title: template.manifest.title }),
        skillName: template.skillName,
        directory: template.directory,
        generatorManifest: template.generatorManifest,
      } satisfies CreationTemplateResource
    },
    prepareKnowledge,
    verifyTemplate,
  }

  const config: ProjectCreationConfigWriter = {
    publish({ projectRoot, config: value, assertCurrent }) {
      publishNewProjectConfig(projectRoot, `${JSON.stringify(value, null, 2)}\n`, assertCurrent)
    },
    registerReference({ projectRoot }) {
      syncProjectKnowledgeReference(knowledgeStore, projectRoot)
    },
    reconcileReference({ projectRoot }) {
      syncProjectKnowledgeReference(knowledgeStore, projectRoot)
    },
  }

  const service = new ProjectCreationService({ resources, config, ...(options.generator === undefined ? {} : { generator: options.generator }) })
  const host: ProjectCreationHost = {
    async preview(input, context) {
      try {
        await ensureTemplate(input.template)
      } catch (error) {
        return { status: 'failed', stage: 'preview', message: error instanceof Error ? error.message : String(error) }
      }
      return service.preview(input, context)
    },
    create: (previewId, context) => service.create(previewId, context),
    cancelPreview: (previewId, context) => service.cancelPreview(previewId, context),
    readReceipt: async projectRoot => readProjectCreationReceipt(projectRoot),
  }

  return {
    host,
    catalog: async () => mergeStudioAssetRows(await loadEntries(), {
      templates: localTemplateRows(templateStore),
      knowledge: localKnowledgeRows(knowledgeStore),
    }),
    async knowledgeArchive(pin) {
      const catalog = await loadEntries()
      const release = catalog.find(entry => entry.kind === 'knowledge' && (entry.skillId ?? entry.assetId) === pin.skillId
        && entry.version === pin.version && entry.contentFingerprint === pin.contentFingerprint)
      if (release === undefined) throw new Error('资源目录中没有该知识包版本。')
      const temporary = mkdtempSync(join(tmpdir(), 'studio-knowledge-download-'))
      try {
        const file = join(temporary, 'knowledge.zip')
        await fetchStudioAssetArchive(catalogBase(), release, file)
        return { temporary, file, entry: release }
      } catch (error) {
        rmSync(temporary, { recursive: true, force: true })
        throw error
      }
    },
  }
}
