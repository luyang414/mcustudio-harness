/** 测试夹具：把供应商目录整理成 template-manifest/1 模板和带包内 SDK 的知识包。 */
import { createHash } from 'node:crypto'
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { KnowledgeSkillStore, TemplateStore, projectSkillDigest } from '../../src/knowledge/index.ts'

const PUYA_TEMPLATE = join(import.meta.dirname, 'project-templates-puya')
const SERIES_PROFILE = 'references/knowledge/project/profiles/PY32F072E.json'
const PUYA_SKILL = join(import.meta.dirname, 'project-template-skill-puya.md')
export const STUDIO_TEST_RULE = 'Use the active target for project changes.'
export const STUDIO_TEST_PLAN_HASH = `sha256:${'a'.repeat(64)}`

function sha256(content: string | Buffer): string {
  return createHash('sha256').update(content).digest('hex')
}

function write(root: string, path: string, content: string): void {
  const target = join(root, ...path.split('/'))
  mkdirSync(dirname(target), { recursive: true })
  writeFileSync(target, content, 'utf8')
}

export function buildPuyaTemplateSource(
  seriesProfileInKnowledge = false,
  { useTestGenerator = false, sdkVersions = ['1.1.2'] }: { useTestGenerator?: boolean; sdkVersions?: readonly string[] } = {},
): string {
  const root = mkdtempSync(join(tmpdir(), 'template-puya-'))
  cpSync(PUYA_TEMPLATE, root, { recursive: true })
  const skill = readFileSync(PUYA_SKILL, 'utf8')
  const rules = `# Engineering rules\n${STUDIO_TEST_RULE}\n`
  const rulesPath = 'ide/project/AGENTS.md'
  write(root, 'SKILL.md', skill)
  write(root, rulesPath, rules)
  const old = JSON.parse(readFileSync(join(root, 'template.json'), 'utf8')) as {
    generator: Record<string, unknown>
    files: { path: string; sha256: string; bytes: number }[]
  }
  delete (old as Record<string, unknown>)['content_fingerprint']
  delete (old as Record<string, unknown>)['origin']
  const files = old.files.filter(file => file.path !== 'SKILL.md' && (!useTestGenerator || file.path !== 'project-generate.mjs')
    && (!seriesProfileInKnowledge || !file.path.startsWith('references/knowledge/')))
  if (seriesProfileInKnowledge) {
    rmSync(join(root, 'references', 'knowledge'), { recursive: true })
    Object.assign(old.generator, { dataSource: 'knowledge', profiles: ['PY32F072E', 'PY32F420'] })
  }
  files.push({ path: 'SKILL.md', sha256: sha256(skill), bytes: Buffer.byteLength(skill) })
  files.push({ path: rulesPath, sha256: sha256(rules), bytes: Buffer.byteLength(rules) })
  if (useTestGenerator) {
    const path = 'project-generate.mjs'
    const source = `import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
const [command, , raw] = process.argv.slice(2)
const { projectRoot, part, package: packageName } = JSON.parse(raw)
const rules = ${JSON.stringify(rules)}
const files = [{ target: 'AGENTS.md', kind: 'file' }, { target: 'CLAUDE.md', kind: 'file' }]
if (command === 'create') {
  mkdirSync(projectRoot, { recursive: true })
  writeFileSync(join(projectRoot, 'AGENTS.md'), rules)
  writeFileSync(join(projectRoot, 'CLAUDE.md'), '@AGENTS.md')
}
console.log(JSON.stringify({ status: 'ok', projectRoot, planHash: '${STUDIO_TEST_PLAN_HASH}', files,
  inputs: [{ target: 'AGENTS.md', sha256: 'sha256:${sha256(rules)}' }],
  projectDescriptor: { schemaVersion: 1, hardware: { part, packageName } }
}))
`
    write(root, path, source)
    files.push({ path, sha256: sha256(source), bytes: Buffer.byteLength(source) })
    old.generator['entrySha256'] = `sha256:${sha256(source)}`
  }
  for (const name of ['NOTICE.md', 'LICENSE-BSD-3-Clause.txt']) {
    const content = readFileSync(join(root, name))
    files.push({ path: name, sha256: sha256(content), bytes: content.length })
  }
  const manifest: Record<string, unknown> = {
    format: 'template-manifest/1',
    templateId: 'puya',
    version: seriesProfileInKnowledge ? '0.2.0' : '0.1.0',
    vendor: 'puya',
    title: '普冉模板',
    templateKind: 'starter',
    supports: sdkVersions.map(sdkVersion => ({
      series: 'PY32F072E', part: 'PY32F072R1BT7-E', packageName: 'LQFP64',
      library: 'HAL', toolchain: 'MDK-ARM', sdkVersion, devicePack: 'Puya.PY32F0xx_DFP.1.2.6',
    })),
    skill: { entry: 'SKILL.md', references: [rulesPath] },
    generator: old.generator,
    files,
    license: 'BSD-3-Clause',
    distribution: 'distributable',
  }
  manifest['contentFingerprint'] = projectSkillDigest(manifest)
  writeFileSync(join(root, 'template.json'), JSON.stringify(manifest, null, 2), 'utf8')
  return root
}

export function buildPuyaKnowledgeSource(legacyContents = false, seriesProfileInKnowledge = false, profile?: string): string {
  const root = mkdtempSync(join(tmpdir(), 'knowledge-puya-'))
  const skill = '---\nname: kb-mcu-puya-py32f072e\ndescription: Demo PY32F072E knowledge.\n---\n# Demo\n'
  const sdkSource = {
    kind: 'sdk', version: '1.1.2', original: 'sdk/PY32F072E_Firmware_V1.1.2',
  }
  const datasheet = { kind: 'datasheet', version: '1.2', original: 'originals/PY32F072E.pdf' }
  const sdkPath = `references/sources/${sdkSource.original}`
  const datasheetPath = `references/sources/${datasheet.original}`
  const contents = JSON.stringify(legacyContents ? {
    series: 'PY32F072E', sources: { 'sdk-v1.1.2': sdkSource, 'datasheet-v1.2': datasheet },
  } : {
    contents: {
      documents: [
        { kind: 'datasheet', title: 'PY32F072E 数据手册', version: '1.2' },
        { kind: 'reference-manual', title: 'PY32F072E 参考手册', version: '0.2' },
      ],
      sdk: { version: '1.1.2', root: sdkPath, libraries: ['HAL', 'LL'], toolchains: ['MDK-ARM', 'IAR'] },
      devicePacks: [],
    },
  }, null, 2)
  const fixtureFiles = {
    'SKILL.md': skill,
    'references/sources/manifest.json': contents,
    [`${sdkPath}/version.txt`]: '1.1.2\n',
    ...(seriesProfileInKnowledge ? { [SERIES_PROFILE]: profile ?? readFileSync(join(PUYA_TEMPLATE, SERIES_PROFILE), 'utf8') } : {}),
    ...(legacyContents ? {
      [datasheetPath]: 'datasheet',
      [`${sdkPath}/Packs/MDK/Puya.PY32F0xx_DFP.1.2.7.pack`]: 'device pack',
    } : {}),
  }
  const files = Object.entries(fixtureFiles).map(([path, content]) => {
    write(root, path, content)
    return { path, sha256: sha256(content), bytes: Buffer.byteLength(content) }
  })
  const sdkTree = files.filter(file => file.path.startsWith(`${sdkPath}/`))
    .map(file => `${file.path.slice(sdkPath.length + 1)}\t${file.bytes}\t${file.sha256}\n`).sort().join('')
  const manifest: Record<string, unknown> = {
    format: 'mcustudio-knowledge-skill/0.1',
    skill_id: 'kb-mcu-puya-py32f072e',
    package_id: 'puya.py32f072e',
    version: '0.1.23',
    title: 'PY32F072E 知识包',
    domain: 'mcu',
    vendor: 'puya',
    subject: 'py32f072e',
    target: { kind: 'mcu-series', vendor: 'puya', series: 'PY32F072E', parts: ['PY32F072R1BT7-E'] },
    entry: 'SKILL.md',
    capabilities: ['usart'],
    license: 'Vendor terms',
    distribution: 'local_only',
    sources: [
      { source_id: 'py32f072e-contents', kind: 'reference', version: '1', path: 'references/sources/manifest.json',
        sha256: `sha256:${sha256(contents)}`, license: 'Vendor terms', distribution: 'local_only' },
      { source_id: 'py32f072e-sdk', ...sdkSource, path: sdkPath, sha256: `sha256-tree:${sha256(sdkTree)}`,
        license: 'Vendor terms', distribution: 'local_only' },
      ...(legacyContents ? [{ source_id: 'py32f072e-datasheet', ...datasheet, path: datasheetPath,
        sha256: `sha256:${sha256('datasheet')}`, license: 'Vendor terms', distribution: 'local_only' }] : []),
    ],
    files,
  }
  manifest.content_fingerprint = projectSkillDigest(manifest)
  writeFileSync(join(root, 'manifest.json'), JSON.stringify(manifest, null, 2), 'utf8')
  return root
}

export function installStudioResources(
  preferences: string,
  seriesProfileInKnowledge = false,
  { useTestGenerator, profile }: { useTestGenerator?: boolean; profile?: string } = {},
) {
  const templateStore = new TemplateStore({ root: join(preferences, 'project-templates') })
  const templateSource = buildPuyaTemplateSource(seriesProfileInKnowledge, { useTestGenerator: useTestGenerator ?? false })
  const knowledgeSource = buildPuyaKnowledgeSource(false, seriesProfileInKnowledge, profile)
  const knowledgeStore = new KnowledgeSkillStore({ root: join(preferences, 'knowledge') })
  const { template, knowledge } = (() => {
    try { return { template: templateStore.install(templateSource), knowledge: knowledgeStore.install(knowledgeSource) } }
    finally {
      rmSync(templateSource, { recursive: true, force: true })
      rmSync(knowledgeSource, { recursive: true, force: true })
    }
  })()
  const reviewFile = join(preferences, 'knowledge-reviews.json')
  writeFileSync(reviewFile, JSON.stringify({
    format: 'mcu-desktop-knowledge-reviews/0.1',
    reviews: [{
      skill_id: template.templateId,
      version: template.version,
      content_fingerprint: template.contentFingerprint,
      generator_sha256: template.entry.sha256.replace(/^sha256:/u, ''),
      reviewed_at: '2026-12-01T00:00:00.000Z',
      reviewer: 'test',
      scope: 'generator',
    }],
  }, null, 2), 'utf8')
  return { reviewFile, template, knowledge }
}
