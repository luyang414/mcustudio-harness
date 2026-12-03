import { readKnowledgeContents, type KnowledgeSkillManifest, type InstalledKnowledgeSkill, type KnowledgeSkillStore } from '@agent-desktop/desktop-host/knowledge'
import type { KnowledgeCatalogEntry } from './knowledge-catalog.js'
import type { KnowledgeSkillInstallPreview } from './knowledge-skills-contract.js'

export interface PreparedKnowledgeSkillInstall {
  readonly manifest: KnowledgeSkillManifest
  readonly preview: Omit<KnowledgeSkillInstallPreview, 'token' | 'source'>
  readonly install: () => InstalledKnowledgeSkill
}

export interface DownloadedKnowledgeSkill {
  readonly archiveSha256: string
  readonly release: Pick<KnowledgeCatalogEntry, 'skillId' | 'version' | 'contentFingerprint' | 'sha256'>
  readonly distribution?: 'local_only' | 'distributable'
}

/** Inspect a local package and bind the returned install action to that inspection. */
export function prepareKnowledgeSkillInstall(
  store: Pick<KnowledgeSkillStore, 'inspect' | 'install'>,
  sourceDirectory: string,
  downloaded?: DownloadedKnowledgeSkill,
): PreparedKnowledgeSkillInstall {
  const inspection = store.inspect(sourceDirectory)
  const { manifest } = inspection
  if (downloaded !== undefined) {
    const { release, archiveSha256, distribution = 'distributable' } = downloaded
    if (manifest.skill_id !== release.skillId || manifest.version !== release.version
      || inspection.contentFingerprint !== release.contentFingerprint || manifest.distribution !== distribution
      || 'sha256:' + archiveSha256 !== release.sha256) throw new Error('知识包身份、许可或摘要与发布目录不符')
  }
  const { kind, series, part, parts } = manifest.target
  const targetParts = Array.isArray(parts) ? parts.filter((value): value is string => typeof value === 'string') : []
  if (typeof part === 'string' && targetParts.length === 0) targetParts.push(part)
  const target = [kind, series ?? part].filter((value): value is string => typeof value === 'string' && value !== '').join(' · ')
  const contents = readKnowledgeContents(inspection.directory, manifest)
  return {
    manifest,
    preview: {
      title: manifest.title,
      skillId: manifest.skill_id,
      version: manifest.version,
      contentFingerprint: inspection.contentFingerprint,
      packageId: manifest.package_id,
      ...(target === '' ? {} : { target }),
      ...(targetParts.length === 0 ? {} : { parts: targetParts }),
      capabilities: manifest.capabilities,
      ...(manifest.license === undefined ? {} : { license: manifest.license }),
      ...(manifest.distribution === undefined ? {} : { distribution: manifest.distribution }),
      ...(contents === undefined ? {} : { contents }),
    },
    install: () => store.install(inspection.directory, { expectedInspection: inspection }),
  }
}
