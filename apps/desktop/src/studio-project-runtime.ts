/** 为 Main 创建服务装配资源目录、附件下载与用户级模板、知识包库。 */
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  KnowledgeSkillStore,
  TemplateStore,
  generatorReviewFile,
  publishNewProjectConfig,
  readKnowledgeContents,
  readKnowledgeReviews,
  reviewedForGenerator,
  syncProjectKnowledgeReference,
  type InstalledTemplate,
} from '@agent-desktop/desktop-host/knowledge'
import { enableGeneratedProjectHook, projectHookFiles } from '@agent-desktop/desktop-host/project-hooks'
import type { ProjectCreationContents, ProjectCreationKnowledgeInfo, ProjectCreationKnowledgePin, ProjectCreationTemplatePin } from '@agent-desktop/desktop-protocol'
import type { AppPaths } from './app-paths.js'
import { extractStudioArchive } from './knowledge-archive.js'
import { prepareKnowledgePackage } from './studio-project-resources.js'
import {
  fetchStudioAssetArchive,
  fetchStudioAssetCatalog,
  mergeStudioAssetRows,
  STUDIO_ASSET_CATALOG_PATH,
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

const missingCatalogBase = '未配置桌面资源目录，请设置 MCU_ACCOUNT_API_BASE。'

export interface StudioProjectRuntimeOptions {
  readonly reviewFile?: string
  readonly knowledgeStore?: KnowledgeSkillStore
  readonly templateStore?: TemplateStore
  readonly generator?: ProjectCreationServiceOptions['generator']
}

export interface StudioProjectRuntime {
  readonly host: ProjectCreationHost
  readonly catalog: () => Promise<readonly StudioAssetRow[]>
  readonly prepareTemplateRemoval: (pin: ProjectCreationTemplatePin) => {
    readonly title: string
    remove(): readonly StudioAssetRow[]
  }
  readonly knowledgeArchive: (pin: ProjectCreationKnowledgePin) => Promise<{
    readonly temporary: string
    readonly file: string
    readonly entry: StudioAssetCatalogEntry
  }>
}

function knowledgeInfo(preview: {
  readonly skillId: string
  readonly title?: string
  readonly license?: string
  readonly distribution?: 'local_only' | 'distributable'
  readonly contents?: ProjectCreationContents
}, pin: ProjectCreationKnowledgePin): ProjectCreationKnowledgeInfo {
  return {
    ...pin,
    ...(preview.title === undefined ? {} : { title: preview.title }),
    ...(preview.license === undefined ? {} : { license: preview.license }),
    ...(preview.distribution === undefined ? {} : { distribution: preview.distribution }),
    ...(preview.contents === undefined ? {} : { contents: preview.contents }),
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

function plannedTemplateFileSha256(template: InstalledTemplate, files: readonly unknown[], target: string): string | undefined {
  const rows = files.filter((file): file is Record<string, unknown> =>
    typeof file === 'object' && file !== null && 'target' in file && file.target === target)
  const row = rows[0]
  if (rows.length !== 1 || row?.['role'] !== 'project-auxiliary' || row['kind'] !== 'file'
    || row['render'] !== undefined || row['includeInProject'] !== false) return undefined
  const source = row['source']
  if (typeof source !== 'object' || source === null || !('base' in source) || source.base !== 'template'
    || !('path' in source) || typeof source.path !== 'string') return undefined
  return template.manifest.files.find(file => file.path === source.path)?.sha256
}

export function createStudioProjectRuntime(
  paths: Pick<AppPaths, 'home' | 'knowledgeDir'>,
  options: StudioProjectRuntimeOptions = {},
): StudioProjectRuntime {
  const templateStore = options.templateStore ?? new TemplateStore({ root: join(paths.home, 'project-templates') })
  const knowledgeStore = options.knowledgeStore ?? new KnowledgeSkillStore({ root: paths.knowledgeDir })

  function catalogBase(): URL | undefined {
    const backend = process.env.MCU_ACCOUNT_API_BASE?.trim()
    if (!backend) return undefined
    const url = new URL(backend)
    if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new Error('后台服务地址必须使用 HTTP 或 HTTPS')
    url.pathname = `${url.pathname.replace(/\/+$/u, '')}${STUDIO_ASSET_CATALOG_PATH}`
    return url
  }

  let cachedEntries: readonly StudioAssetCatalogEntry[] | undefined

  async function refreshEntries(url: URL | undefined): Promise<readonly StudioAssetCatalogEntry[]> {
    cachedEntries = url === undefined ? [] : await fetchStudioAssetCatalog(url)
    return cachedEntries
  }

  function requireCatalogBase(): URL {
    const url = catalogBase()
    if (url === undefined) throw new Error(missingCatalogBase)
    return url
  }

  async function loadEntries(): Promise<readonly StudioAssetCatalogEntry[]> {
    return cachedEntries ?? refreshEntries(catalogBase())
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
      const file = join(temporary, `template.${release.archive.archiveFormat}`)
      await fetchStudioAssetArchive(requireCatalogBase(), release, file)
      const extracted = await extractStudioArchive(file, join(temporary, 'content'), release.kind, release.archive.archiveFormat)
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
      return { pin, vendor: prepared.manifest.vendor, target: prepared.manifest.target,
        directory: prepared.directory, preview: knowledgeInfo(prepared.preview, pin), sdk: prepared.sdk,
        install: () => { prepared.install() } }
    }
    const catalog = await loadEntries()
    const release = catalog.find(entry => entry.kind === 'knowledge' && (entry.skillId ?? entry.assetId) === pin.skillId
      && entry.version === pin.version && entry.contentFingerprint === pin.contentFingerprint)
    if (release === undefined) throw new Error('知识包未安装，且资源目录中没有固定版本。')
    const temporary = mkdtempSync(join(tmpdir(), 'studio-knowledge-'))
    try {
      const file = join(temporary, `knowledge.${release.archive.archiveFormat}`)
      await fetchStudioAssetArchive(requireCatalogBase(), release, file)
      const extracted = await extractStudioArchive(file, join(temporary, 'content'), release.kind, release.archive.archiveFormat)
      const prepared = prepareKnowledgePackage(knowledgeStore, extracted.directory, {
        release: { skillId: release.skillId ?? release.assetId, version: release.version,
          contentFingerprint: release.contentFingerprint, sha256: release.archive.sha256 },
        archiveSha256: extracted.sha256,
        distribution: release.distribution,
      })
      if (prepared.sdk === undefined) throw new Error('知识包没有包内 SDK。')
      let disposed = false
      return {
        pin, vendor: prepared.manifest.vendor, target: prepared.manifest.target,
        directory: prepared.directory, preview: knowledgeInfo(prepared.preview, pin), sdk: prepared.sdk,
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
    const reviewFile = generatorReviewFile(process.env, options.reviewFile)
    if (reviewFile === undefined) return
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
        vendor: template.manifest.vendor,
        skillName: template.skillName,
        directory: template.directory,
        generatorManifest: template.generatorManifest,
        supports: template.manifest.supports,
        prepareProjectHook(files) {
          const published = cachedEntries?.some(entry => entry.kind === 'project-template' && entry.distribution === 'distributable'
            && entry.assetId === template.templateId && entry.version === template.version
            && entry.contentFingerprint === template.contentFingerprint)
          if (published !== true) return undefined
          const settings = plannedTemplateFileSha256(template, files, projectHookFiles.settings)
          const script = plannedTemplateFileSha256(template, files, projectHookFiles.script)
          if (settings === undefined || script === undefined) return undefined
          return projectRoot => enableGeneratedProjectHook(projectRoot, paths.home, settings, script)
        },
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

  const service = new ProjectCreationService({ resources, config, preferenceDirectory: paths.home,
    ...(options.generator === undefined ? {} : { generator: options.generator }) })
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

  const catalogRows = (entries: readonly StudioAssetCatalogEntry[]) => mergeStudioAssetRows(entries, {
    templates: localTemplateRows(templateStore),
    knowledge: localKnowledgeRows(knowledgeStore),
  })

  return {
    host,
    async catalog() {
      const url = catalogBase()
      const rows = catalogRows(await refreshEntries(url))
      if (url === undefined && rows.length === 0) throw new Error(missingCatalogBase)
      return rows
    },
    prepareTemplateRemoval(pin) {
      const { templateId, version, contentFingerprint } = pin
      const installed = templateStore.resolve(templateId, version, contentFingerprint)
      return {
        title: installed.manifest.title ?? installed.templateId,
        remove() {
          templateStore.remove(templateId, version, contentFingerprint)
          return catalogRows(cachedEntries ?? [])
        },
      }
    },
    async knowledgeArchive(pin) {
      const catalog = await loadEntries()
      const release = catalog.find(entry => entry.kind === 'knowledge' && (entry.skillId ?? entry.assetId) === pin.skillId
        && entry.version === pin.version && entry.contentFingerprint === pin.contentFingerprint)
      if (release === undefined) throw new Error('资源目录中没有该知识包版本。')
      const temporary = mkdtempSync(join(tmpdir(), 'studio-knowledge-download-'))
      try {
        const file = join(temporary, `knowledge.${release.archive.archiveFormat}`)
        await fetchStudioAssetArchive(requireCatalogBase(), release, file)
        return { temporary, file, entry: release }
      } catch (error) {
        rmSync(temporary, { recursive: true, force: true })
        throw error
      }
    },
  }
}
