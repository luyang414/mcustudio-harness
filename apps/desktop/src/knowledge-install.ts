import type { InstalledKnowledgeSkill, KnowledgeSkillStore } from '@agent-desktop/desktop-host/knowledge'

/** Native desktop confirmation and its matching, verified installation. */
export function prepareKnowledgeSkillInstall(store: Pick<KnowledgeSkillStore, 'inspect' | 'install'>, sourceDirectory: string, zipSha256?: string): {
  readonly detail: string
  readonly install: () => InstalledKnowledgeSkill
} {
  const inspection = store.inspect(sourceDirectory)
  const { manifest, coverage } = inspection
  const { kind, vendor, series, part, parts } = manifest.target
  const targetParts = Array.isArray(parts) ? parts.join(', ') : typeof part === 'string' ? part : undefined
  const target = [kind, vendor, series].filter(value => typeof value === 'string').join(' · ')
  const coverageDetails = coverage === undefined ? [] : [
    ...coverage.items.flatMap(item => [
      [item.ipType, item.status, item.parts.join(', '), item.scope].join(' · '),
      ...item.gaps.map(gap => `  · ${gap}`),
    ]),
    ...coverage.gaps.map(gap => `  · ${gap}`),
  ]
  const detail = [
    `${manifest.title} · ${manifest.version}`,
    `${manifest.skill_id} / ${manifest.package_id}`,
    `内容指纹  ${inspection.contentFingerprint}`,
    `目标  ${target}`,
    ...(targetParts === undefined ? [] : [`料号  ${targetParts}`]),
    `覆盖外设  ${manifest.capabilities.join(', ')}`,
    ...coverageDetails,
    `许可与分发  ${manifest.license} · ${manifest.distribution}`,
    ...(manifest.distribution === 'local_only' ? ['仅限本机使用，请勿再分发。'] : []),
    zipSha256 === undefined ? '来源  本地目录' : `ZIP SHA-256  ${zipSha256}`,
    ...(inspection.querySha256 === undefined ? [] : [`query.cjs SHA-256  ${inspection.querySha256}`]),
  ].join('\n')
  return {
    detail,
    install: () => store.install(inspection.directory, { expectedInspection: inspection }),
  }
}
