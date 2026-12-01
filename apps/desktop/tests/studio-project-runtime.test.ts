import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { KnowledgeSkillStore, TemplateStore } from '@agent-desktop/desktop-host/knowledge'
import { createStudioProjectRuntime } from '../src/studio-project-runtime.ts'
import { extractKnowledgeZip, extractTemplateZip } from '../src/knowledge-zip.ts'

const root = process.env.MCU_STUDIO_ASSETS_ROOT
const artifacts = root === undefined ? undefined : {
  template: join(root, 'template', 'puya-0.1.0.zip'),
  knowledge: join(root, 'knowledge', 'kb-mcu-puya-py32f072e-0.1.23.zip'),
  reviews: join(root, 'knowledge-reviews.fragment.json'),
  catalog: join(root, 'catalog.json'),
}
const roots: string[] = []
afterAll(() => {
  for (const value of roots.splice(0)) rmSync(value, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
})

describe.skipIf(artifacts === undefined)('真实普冉发布产物到 Main 创建服务', () => {
  it('安装固定模板/知识包后可预览、生成、校验并写回执', async () => {
    if (artifacts === undefined) return
    const home = mkdtempSync(join(tmpdir(), 'studio-runtime-'))
    const parent = mkdtempSync(join(tmpdir(), 'studio-parent-'))
    roots.push(home, parent)
    const knowledgeStore = new KnowledgeSkillStore({ root: join(home, 'knowledge') })
    const templateStore = new TemplateStore({ root: join(home, 'project-templates') })
    const templateDir = extractTemplateZip(artifacts.template, join(home, 'template-content')).directory
    const knowledgeDir = extractKnowledgeZip(artifacts.knowledge, join(home, 'knowledge-content')).directory
    const template = templateStore.install(templateDir)
    const skill = knowledgeStore.install(knowledgeDir)
    const reviewFile = join(home, 'reviews.json')
    const fragment = JSON.parse(readFileSync(artifacts.reviews, 'utf8')) as { reviews: unknown[] }
    const existing = JSON.parse(readFileSync('apps/agent-host/resources/knowledge-reviews.json', 'utf8')) as { format: string; reviews: unknown[] }
    const key = (row: unknown) => {
      const value = row as Record<string, unknown>
      return [value['skill_id'], value['version'], value['content_fingerprint'], value['query_sha256'] ?? '', value['generator_sha256'] ?? ''].join('|')
    }
    const reviews = [...existing.reviews]
    const seen = new Set(reviews.map(key))
    for (const row of fragment.reviews) if (!seen.has(key(row))) { reviews.push(row); seen.add(key(row)) }
    writeFileSync(reviewFile, JSON.stringify({ format: existing.format, reviews }, null, 2), 'utf8')

    const runtime = createStudioProjectRuntime(
      { home, knowledgeDir: join(home, 'knowledge') },
      { reviewFile, catalogFile: artifacts.catalog },
    )
    const catalog = await runtime.catalog()
    expect(catalog).toEqual(expect.arrayContaining([
      expect.objectContaining({ kind: 'project-template', assetId: template.templateId, installed: true }),
      expect.objectContaining({ kind: 'knowledge', skillId: skill.skillId, installed: true }),
    ]))
    const preview = await runtime.host.preview({
      parentDirectory: parent, projectName: 'runtime-fixture',
      template: { templateId: template.templateId, version: template.version, contentFingerprint: template.contentFingerprint },
      knowledge: { skillId: skill.skillId, version: skill.version, contentFingerprint: skill.contentFingerprint },
      part: 'PY32F072R1BT7-E', package: 'LQFP64', series: 'PY32F072E', library: 'HAL', toolchain: 'MDK-ARM',
    }, { windowId: 1, frameId: 1 })
    expect(preview.status).toBe('ok')
    if (preview.status !== 'ok') throw new Error(preview.message)
    expect(preview.preview.files.length).toBeGreaterThan(0)
    const created = await runtime.host.create(preview.preview.previewId, { windowId: 1, frameId: 1 })
    expect(created.status).toBe('ok')
    if (created.status !== 'ok') throw new Error(created.message)
    expect(created.receipt.projectRoot).toBe(join(parent, 'runtime-fixture'))
    expect(created.receipt.knowledge.skillId).toBe(skill.skillId)
    expect(created.receipt.template.templateId).toBe(template.templateId)
    const receipt = await runtime.host.readReceipt(created.receipt.projectRoot)
    expect(receipt).toMatchObject({ projectRoot: created.receipt.projectRoot, planHash: created.receipt.planHash })
    expect(JSON.parse(readFileSync(join(created.receipt.projectRoot, 'mcustudio.json'), 'utf8'))).toMatchObject({
      schemaVersion: 1,
      projectTemplate: { id: template.templateId, version: template.version },
      knowledgeSkills: [{ skillId: skill.skillId, version: skill.version }],
    })
  }, 180_000)
})
