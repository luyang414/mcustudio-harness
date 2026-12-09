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
} from '@mcustudio/desktop-host/knowledge'
import { prepareKnowledgeSkillInstall, type DownloadedKnowledgeSkill, type PreparedKnowledgeSkillInstall } from './knowledge-install.js'
import type { KnowledgeSkillInstallPreview } from './knowledge-skills-contract.js'

export interface PreparedKnowledgePackage extends PreparedKnowledgeSkillInstall {
  readonly preview: Omit<KnowledgeSkillInstallPreview, 'token' | 'source'>
  readonly directory: string
  readonly sdk?: { readonly version: string; readonly root: string }
}

export function resolveInstalledTemplate(
  store: TemplateStore,
  pin: { readonly id: string; readonly version: string; readonly contentFingerprint: string },
): InstalledTemplate {
  return store.resolve(pin.id, pin.version, pin.contentFingerprint)
}

/** 包装知识包的验包动作，并暴露包内唯一 SDK 根目录。 */
export function prepareKnowledgePackage(
  store: Pick<KnowledgeSkillStore, 'inspect' | 'install' | 'manifest' | 'directory'>,
  sourceDirectory: string,
  downloaded?: DownloadedKnowledgeSkill,
): PreparedKnowledgePackage {
  const prepared = prepareKnowledgeSkillInstall(store, sourceDirectory, downloaded)
  const contents = prepared.preview.contents
  return {
    ...prepared,
    directory: sourceDirectory,
    ...(contents?.sdk === undefined ? {} : {
      sdk: {
        version: contents.sdk.version,
        root: join(sourceDirectory, ...contents.sdk.root.split('/')),
      },
    }),
  }
}

export type { InstalledKnowledgeSkill }
