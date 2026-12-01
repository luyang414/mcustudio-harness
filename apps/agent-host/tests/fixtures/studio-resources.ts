/** 测试夹具：把供应商目录整理成 template-manifest/1 模板和带包内 SDK 的知识包。 */
import { createHash } from 'node:crypto'
import { cpSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { KnowledgeSkillStore, TemplateStore, projectSkillDigest } from '../../src/knowledge/index.ts'

const PUYA_TEMPLATE = join(import.meta.dirname, 'project-templates-puya')
const PUYA_SKILL = join(import.meta.dirname, '..', '..', 'resources', 'embeddedskills', 'firmware-workflow', 'vendors', 'puya', 'SKILL.md')

function sha256(content: string | Buffer): string {
  return createHash('sha256').update(content).digest('hex')
}

function write(root: string, path: string, content: string): void {
  const target = join(root, ...path.split('/'))
  mkdirSync(dirname(target), { recursive: true })
  writeFileSync(target, content, 'utf8')
}

export function buildPuyaTemplateSource(): string {
  const root = mkdtempSync(join(tmpdir(), 'template-puya-'))
  cpSync(PUYA_TEMPLATE, root, { recursive: true })
  const skill = readFileSync(PUYA_SKILL, 'utf8')
  write(root, 'SKILL.md', skill)
  const old = JSON.parse(readFileSync(join(root, 'template.json'), 'utf8')) as {
    generator: Record<string, unknown>
    files: { path: string; sha256: string; bytes: number }[]
  }
  delete (old as Record<string, unknown>)['content_fingerprint']
  delete (old as Record<string, unknown>)['origin']
  const files = old.files.filter(file => file.path !== 'SKILL.md')
  files.push({ path: 'SKILL.md', sha256: sha256(skill), bytes: Buffer.byteLength(skill) })
  for (const name of ['NOTICE.md', 'LICENSE-BSD-3-Clause.txt']) {
    const content = readFileSync(join(root, name))
    files.push({ path: name, sha256: sha256(content), bytes: content.length })
  }
  const manifest: Record<string, unknown> = {
    format: 'template-manifest/1',
    templateId: 'puya',
    version: '0.1.0',
    vendor: 'puya',
    title: '普冉模板',
    templateKind: 'starter',
    supports: [{
      series: 'PY32F072E', part: 'PY32F072R1BT7-E', packageName: 'LQFP64',
      library: 'HAL', toolchain: 'MDK-ARM', sdkVersion: '1.1.2', devicePack: 'Puya.PY32F0xx_DFP.1.2.6',
    }],
    skill: { entry: 'SKILL.md', references: [] },
    generator: old.generator,
    files,
    license: 'BSD-3-Clause',
    distribution: 'distributable',
  }
  manifest['contentFingerprint'] = projectSkillDigest(manifest)
  writeFileSync(join(root, 'template.json'), JSON.stringify(manifest, null, 2), 'utf8')
  return root
}

export function buildPuyaKnowledgeSource(): string {
  const root = mkdtempSync(join(tmpdir(), 'knowledge-puya-'))
  const skill = '---\nname: kb-mcu-puya-py32f072e\ndescription: Demo PY32F072E knowledge.\n---\n# Demo\n'
  const contents = JSON.stringify({
    contents: {
      documents: [
        { kind: 'datasheet', title: 'PY32F072E 数据手册', version: '1.2' },
        { kind: 'reference-manual', title: 'PY32F072E 参考手册', version: '0.2' },
      ],
      sdk: { version: '1.1.2', root: 'references/sources/sdk/PY32F072E_Firmware_V1.1.2' },
      devicePacks: [],
    },
  }, null, 2)
  const sdk = '1.1.2\n'
  write(root, 'SKILL.md', skill)
  write(root, 'references/sources/manifest.json', contents)
  write(root, 'references/sources/sdk/PY32F072E_Firmware_V1.1.2/version.txt', sdk)
  const files = [
    { path: 'SKILL.md', sha256: sha256(skill), bytes: Buffer.byteLength(skill) },
    { path: 'references/sources/manifest.json', sha256: sha256(contents), bytes: Buffer.byteLength(contents) },
    { path: 'references/sources/sdk/PY32F072E_Firmware_V1.1.2/version.txt', sha256: sha256(sdk), bytes: Buffer.byteLength(sdk) },
  ]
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
      { source_id: 'py32f072e-sdk', kind: 'sdk', version: '1.1.2', path: 'references/sources/sdk/PY32F072E_Firmware_V1.1.2/version.txt',
        sha256: `sha256:${sha256(sdk)}`, license: 'Vendor terms', distribution: 'local_only' },
    ],
    files,
  }
  manifest.content_fingerprint = projectSkillDigest(manifest)
  writeFileSync(join(root, 'manifest.json'), JSON.stringify(manifest, null, 2), 'utf8')
  return root
}

export function installStudioResources(preferences: string): { readonly reviewFile: string; readonly template: ReturnType<TemplateStore['install']> } {
  const templateStore = new TemplateStore({ root: join(preferences, 'project-templates') })
  const template = templateStore.install(buildPuyaTemplateSource())
  const knowledgeStore = new KnowledgeSkillStore({ root: join(preferences, 'knowledge') })
  knowledgeStore.install(buildPuyaKnowledgeSource())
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
  return { reviewFile, template }
}
