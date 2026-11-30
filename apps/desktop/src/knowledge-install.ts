import type { InstalledKnowledgeSkill, KnowledgeSkillStore } from '@agent-desktop/desktop-host/knowledge'
import type { KnowledgeSkillInstallPreview } from './knowledge-skills-contract.js'

export interface PreparedKnowledgeSkillInstall {
  readonly preview: Omit<KnowledgeSkillInstallPreview, 'token' | 'source'>
  readonly install: () => InstalledKnowledgeSkill
}

/** Inspect a local package and bind the returned install action to that inspection. */
export function prepareKnowledgeSkillInstall(
  store: Pick<KnowledgeSkillStore, 'inspect' | 'install'>,
  sourceDirectory: string,
): PreparedKnowledgeSkillInstall {
  const inspection = store.inspect(sourceDirectory)
  const { manifest } = inspection
  const { kind, series, part, parts } = manifest.target
  const targetParts = Array.isArray(parts) ? parts.filter((value): value is string => typeof value === 'string') : []
  if (typeof part === 'string' && targetParts.length === 0) targetParts.push(part)
  const target = [kind, series ?? part].filter((value): value is string => typeof value === 'string' && value !== '').join(' · ')
  return {
    preview: {
      title: manifest.title,
      skillId: manifest.skill_id,
      version: manifest.version,
      packageId: manifest.package_id,
      ...(target === '' ? {} : { target }),
      ...(targetParts.length === 0 ? {} : { parts: targetParts }),
      capabilities: manifest.capabilities,
    },
    install: () => store.install(inspection.directory, { expectedInspection: inspection }),
  }
}
