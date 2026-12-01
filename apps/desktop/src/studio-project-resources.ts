/**
 * 会话 4 的 Main 创建服务接口：解析固定模板版本，准备并校验固定知识包版本。
 * 这里不注册 IPC、不持有 previewId；调用方负责窗口绑定、确认与暂存清理。
 */
import { join } from 'node:path'
import {
  TemplateStore,
  type InstalledKnowledgeSkill,
  type InstalledTemplate,
  type KnowledgeSkillStore,
  type ProjectGeneratorManifest,
} from '@agent-desktop/desktop-host/knowledge'
import { prepareKnowledgeSkillInstall, type PreparedKnowledgeSkillInstall } from './knowledge-install.js'
import { extractTemplateZip } from './knowledge-zip.js'
import type { KnowledgeCatalogEntry } from './knowledge-catalog.js'
import type { KnowledgeSkillInstallPreview } from './knowledge-skills-contract.js'

export interface KnowledgePackageRelease {
  readonly skillId: string
  readonly version: string
  readonly contentFingerprint: string
  readonly archiveSha256: string
  readonly distribution?: 'local_only' | 'distributable'
}

export interface PreparedKnowledgePackage extends PreparedKnowledgeSkillInstall {
  readonly preview: Omit<KnowledgeSkillInstallPreview, 'token' | 'source'>
  readonly sdk?: { readonly version: string; readonly root: string }
}

export function resolveInstalledTemplate(
  store: TemplateStore,
  pin: { readonly id: string; readonly version: string; readonly contentFingerprint: string },
): InstalledTemplate {
  return store.resolve(pin.id, pin.version, pin.contentFingerprint)
}

/** 只返回生成器需要的清单投影；审阅记录由调用方在 plan/create 前复核。 */
export function generatorManifestOf(
  store: TemplateStore,
  pin: { readonly id: string; readonly version: string; readonly contentFingerprint: string },
): ProjectGeneratorManifest {
  return store.resolve(pin.id, pin.version, pin.contentFingerprint).generatorManifest
}

/** 包装知识包的验包动作，并暴露包内唯一 SDK 根目录。 */
export function prepareKnowledgePackage(
  store: Pick<KnowledgeSkillStore, 'inspect' | 'install' | 'manifest' | 'directory'>,
  sourceDirectory: string,
  release?: KnowledgePackageRelease,
): PreparedKnowledgePackage {
  const prepared = prepareKnowledgeSkillInstall(store, sourceDirectory)
  const preview = prepared.preview
  if (release !== undefined) {
    if (preview.skillId !== release.skillId || preview.version !== release.version
      || preview.contentFingerprint !== release.contentFingerprint
      || (release.distribution !== undefined && release.distribution !== 'distributable')) {
      throw new Error('知识包身份、许可或摘要与发布目录不符')
    }
    if (preview.distribution !== 'distributable') throw new Error('知识包不允许分发')
  }
  const contents = preview.contents
  return {
    ...prepared,
    ...(contents?.sdk === undefined ? {} : {
      sdk: {
        version: contents.sdk.version,
        root: join(sourceDirectory, ...contents.sdk.root.split('/')),
      },
    }),
  }
}

/** 解包模板 ZIP 并按清单登记到用户级模板库。调用方负责归档 SHA-256 校验。 */
export function extractAndInstallTemplate(
  store: TemplateStore,
  zipFile: string,
  destination: string,
): InstalledTemplate {
  return store.install(extractTemplateZip(zipFile, destination).directory)
}

/** 兼容旧 `knowledge-catalog` 下载路径的包装。 */
export function prepareDownloadedKnowledgePackage(
  store: Pick<KnowledgeSkillStore, 'inspect' | 'install' | 'manifest' | 'directory'>,
  sourceDirectory: string,
  downloaded: { readonly archiveSha256: string; readonly release: KnowledgeCatalogEntry },
): PreparedKnowledgePackage {
  return prepareKnowledgeSkillInstall(store, sourceDirectory, downloaded)
}

export type { InstalledKnowledgeSkill }
