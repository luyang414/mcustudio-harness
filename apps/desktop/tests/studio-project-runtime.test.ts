import { mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest'
import { KnowledgeSkillStore, TemplateStore, defaultKnowledgeReviewFile } from '@agent-desktop/desktop-host/knowledge'
import { buildPuyaTemplateSource } from '../../agent-host/tests/fixtures/studio-resources.ts'
import { codingFixture } from '../../agent-host/tests/coding-fixture.ts'
import { extractStudioArchive } from '../src/knowledge-archive.ts'
import { createStudioProjectRuntime } from '../src/studio-project-runtime.ts'

const testApi = process.env.MCU_STUDIO_ASSETS_TEST_API
const localRelease = process.env.MCU_STUDIO_ASSETS_LOCAL_RELEASE
const fixture = codingFixture()

function projectContext(request: unknown): string {
  const [, context] = request as [unknown, { messages: { role: string; sections?: Record<string, string> }[] }]
  return context.messages.filter(message => message.role === 'system').map(message => message.sections?.['project_context'] ?? '').join('\n')
}
const roots: string[] = []
afterEach(() => vi.unstubAllEnvs())
afterAll(() => {
  for (const value of roots.splice(0)) rmSync(value, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
})

it('每次读取都查询账号后台的在线目录，并保留网关前缀', async () => {
  const home = mkdtempSync(join(tmpdir(), 'studio-catalog-api-'))
  roots.push(home)
  vi.stubEnv('MCU_ACCOUNT_API_BASE', 'https://studio.example.test/stage-api/')
  vi.stubEnv('MCU_STUDIO_ASSET_CATALOG_FILE', join(home, 'obsolete.json'))
  vi.stubEnv('MCU_STUDIO_ASSET_CATALOG_URL', 'https://obsolete.example.test/')
  const fetchMock = vi.fn(async () => Response.json({ code: 200, data: { format: 'studio-asset-catalog/1', entries: [] } }))
  vi.stubGlobal('fetch', fetchMock)
  try {
    const runtime = createStudioProjectRuntime({ home, knowledgeDir: join(home, 'knowledge') })
    expect(await runtime.catalog()).toEqual([])
    expect(await runtime.catalog()).toEqual([])
    expect(fetchMock).toHaveBeenCalledTimes(2)
    for (const call of [1, 2]) {
      expect(fetchMock).toHaveBeenNthCalledWith(call, new URL('https://studio.example.test/stage-api/app-api/studio-assets/v1/catalog?archiveFormats=7z%2Czip'), expect.anything())
    }
  } finally {
    vi.unstubAllGlobals()
  }
})

it('缺少账号后台地址且本机库为空时明确提示配置缺失', async () => {
  const home = mkdtempSync(join(tmpdir(), 'studio-catalog-unconfigured-'))
  roots.push(home)
  vi.stubEnv('MCU_ACCOUNT_API_BASE', '')
  const runtime = createStudioProjectRuntime({ home, knowledgeDir: join(home, 'knowledge') })
  await expect(runtime.catalog()).rejects.toThrow('未配置桌面资源目录')
})

it('卸载只移除已确认的本机模板版本', async () => {
  const home = mkdtempSync(join(tmpdir(), 'studio-remove-template-'))
  const oldSource = buildPuyaTemplateSource()
  const newSource = buildPuyaTemplateSource(true)
  roots.push(home, oldSource, newSource)
  vi.stubEnv('MCU_ACCOUNT_API_BASE', '')
  const templateStore = new TemplateStore({ root: join(home, 'project-templates') })
  const old = templateStore.install(oldSource)
  const current = templateStore.install(newSource)
  const runtime = createStudioProjectRuntime({ home, knowledgeDir: join(home, 'knowledge') }, { templateStore })
  expect(await runtime.catalog()).toEqual(expect.arrayContaining([
    expect.objectContaining({ kind: 'project-template', assetId: old.templateId, installed: true }),
  ]))
  const pin = { templateId: old.templateId, version: old.version, contentFingerprint: old.contentFingerprint }
  const removal = runtime.prepareTemplateRemoval(pin)
  expect(removal.title).toBe('普冉模板')
  expect(templateStore.get(old.templateId, old.version)).toBeDefined()
  expect(removal.remove().map(row => row.version)).toEqual([current.version])
  expect(templateStore.get(old.templateId, old.version)).toBeUndefined()
  expect(templateStore.get(current.templateId, current.version)?.contentFingerprint).toBe(current.contentFingerprint)
})

it.skipIf(localRelease === undefined)('本地 7z 模板和知识包经两条创建路径将工程规则接入首个请求', async () => {
  const release = resolve(localRelease!)
  const home = fixture.temp()
  const parent = fixture.temp()
  const knowledgeDir = join(home, 'knowledge')
  const stateRoot = join(home, 'state')
  symlinkSync(fixture.temp(), join(home, 'project-templates'), 'junction')
  const templateStore = new TemplateStore({ root: join(home, 'project-templates') })
  const knowledgeStore = new KnowledgeSkillStore({ root: knowledgeDir })
  const archive = (kind: string) => {
    const dir = join(release, kind)
    const files = readdirSync(dir).filter(name => name.endsWith('.7z'))
    expect(files).toHaveLength(1)
    return join(dir, files[0]!)
  }
  const staging = fixture.temp()
  const template = templateStore.install((await extractStudioArchive(archive('template'), join(staging, 'template'), 'project-template', '7z')).directory)
  const { skillId, version, contentFingerprint } = knowledgeStore.install((await extractStudioArchive(archive('knowledge'), join(staging, 'knowledge'), 'knowledge', '7z')).directory)
  const reviewFile = defaultKnowledgeReviewFile()
  vi.stubEnv('MCU_ACCOUNT_API_BASE', '')
  const runtime = createStudioProjectRuntime({ home, knowledgeDir }, { reviewFile, knowledgeStore, templateStore })
  const request = { part: 'PY32F072C1BT7-E', package: 'LQFP48', series: 'PY32F072E', library: 'HAL', toolchain: 'MDK-ARM' } as const
  const templatePin = { templateId: template.templateId, version: template.version, contentFingerprint: template.contentFingerprint }
  const context = { windowId: 1, frameId: 1 }
  const preview = await runtime.host.preview({ ...request, parentDirectory: parent, projectName: 'desktop-rules',
    template: templatePin, knowledge: { skillId, version, contentFingerprint } }, context)
  if (preview.status !== 'ok') throw new Error(preview.message)
  const created = await runtime.host.create(preview.preview.previewId, context)
  if (created.status !== 'ok') throw new Error(created.message)
  expect(created.warnings).not.toEqual(expect.arrayContaining([expect.stringContaining('AGENTS.md 授权未登记')]))
  expect(created.receipt.planHash).toBe(preview.preview.planHash)
  expect(created.receipt.files).toContain('AGENTS.md')

  const env = { MCU_PREFERENCE_DIR: home, MCU_STATE_ROOT: stateRoot, MCU_KNOWLEDGE_REVIEWS: reviewFile }
  const requests: unknown[] = []
  const { projectRoot } = created.receipt
  const rule = readFileSync(join(projectRoot, 'AGENTS.md'), 'utf8').split(/\r?\n/u)[0]!
  const service = await fixture.open(projectRoot, [
    { toolCalls: [{ id: 'reference', name: 'read_skill', arguments: { name: template.skillName, path: 'ide/project/AGENTS.md' } }] },
    { text: 'ok' }, { text: 'ok' },
  ], { env, requests })
  await service.start()
  await service.prompt('检查工程')
  expect(projectContext(requests[0]).split(rule)).toHaveLength(2)
  expect(service.snapshot().coding?.toolCalls.find(call => call.id === 'reference')?.result).toContain(rule)
  writeFileSync(join(projectRoot, 'AGENTS.md'), 'LOCAL_RULE_OVERRIDE')
  await service.prompt('检查更新后的工程约定')
  const latest = projectContext(requests.at(-1))
  expect(latest.split('LOCAL_RULE_OVERRIDE')).toHaveLength(2)
  expect(latest).not.toContain(rule)

  const conversationRoot = fixture.temp()
  const conversationRequests: unknown[] = []
  const conversation = await fixture.open(conversationRoot, [
    { toolCalls: [{ id: 'plan', name: 'mcu_project', arguments: { ...request, templateId: template.templateId, action: 'plan' } }] },
    { toolCalls: [{ id: 'create', name: 'mcu_project', get arguments(): Record<string, unknown> {
      const plan = conversation.snapshot().coding?.toolCalls.find(call => call.id === 'plan')?.result
      const parsed = JSON.parse(plan ?? '{}') as { planHash?: string }
      return { action: 'create', planHash: parsed.planHash }
    } }] },
    { text: 'ok' }, { text: 'ok' },
  ], { env, requests: conversationRequests })
  await conversation.start()
  const turn = conversation.prompt('用普冉模板创建工程')
  try {
    const approval = await vi.waitFor(() => {
      const pending = conversation.snapshot().pending[0]
      expect(pending?.toolName).toBe('mcu_project')
      return pending!
    }, { timeout: 30_000 })
    expect(conversation.decide(approval.id, 'approved')).toBe(true)
  } finally {
    for (const pending of conversation.snapshot().pending) conversation.decide(pending.id, 'denied')
    await turn
  }
  expect(JSON.parse(conversation.snapshot().coding?.toolCalls.find(call => call.id === 'create')?.result ?? '{}'))
    .toMatchObject({ status: 'ok', configWritten: true, verification: { status: 'ok' } })
  await conversation.prompt('继续')
  expect(projectContext(conversationRequests.at(-1)).split(rule)).toHaveLength(2)
  expect(JSON.parse(readFileSync(join(home, 'project-resource-grants.json'), 'utf8')).workspaces).toEqual(
    [projectRoot, conversationRoot].map(root => ({ root, files: [{ path: 'AGENTS.md' }] })),
  )
}, 120_000)

describe.skipIf(testApi === undefined)('真实普冉后台到 Main 创建服务', () => {
  it('从空库读取后台目录，经 HTTP 获取固定资源并创建带回执的工程', async () => {
    if (testApi === undefined) return
    vi.stubEnv('MCU_ACCOUNT_API_BASE', testApi)
    const home = mkdtempSync(join(tmpdir(), 'studio-runtime-'))
    const parent = mkdtempSync(join(tmpdir(), 'studio-parent-'))
    roots.push(home, parent)
    const knowledgeStore = new KnowledgeSkillStore({ root: join(home, 'knowledge') })
    const templateStore = new TemplateStore({ root: join(home, 'project-templates') })
    const reviewFile = resolve('apps/agent-host/resources/knowledge-reviews.json')

    const runtime = createStudioProjectRuntime(
      { home, knowledgeDir: join(home, 'knowledge') },
      { reviewFile, templateStore, knowledgeStore },
    )
    const catalog = [...await runtime.catalog()].reverse()
    const template = catalog.find(row => row.kind === 'project-template' && row.assetId === 'puya'
      && row.supports?.some(support => support.part === 'PY32F072R1BT7-E'
        && support.packageName === 'LQFP64' && support.library === 'HAL'
        && support.toolchain === 'MDK-ARM' && support.sdkVersion === '1.1.2'))
    const knowledge = catalog.find(row => row.kind === 'knowledge' && row.assetId === 'puya.py32f072e'
      && row.contents?.sdk?.version === '1.1.2')
    if (template?.archive === undefined || knowledge?.archive === undefined || knowledge.skillId === undefined) {
      throw new Error('后台缺少支持 PY32F072R1BT7-E / HAL / MDK-ARM / SDK 1.1.2 的可下载资源')
    }
    expect(template.installed).toBeUndefined()
    expect(knowledge.installed).toBeUndefined()
    const knowledgeId = knowledge.skillId
    const preview = await runtime.host.preview({
      parentDirectory: parent, projectName: 'runtime-fixture',
      template: { templateId: template.assetId, version: template.version, contentFingerprint: template.contentFingerprint },
      knowledge: { skillId: knowledgeId, version: knowledge.version, contentFingerprint: knowledge.contentFingerprint },
      part: 'PY32F072R1BT7-E', package: 'LQFP64', series: 'PY32F072E', library: 'HAL', toolchain: 'MDK-ARM',
    }, { windowId: 1, frameId: 1 })
    if (preview.status !== 'ok') throw new Error(preview.message)
    expect(preview.preview.files.length).toBeGreaterThan(0)
    const created = await runtime.host.create(preview.preview.previewId, { windowId: 1, frameId: 1 })
    if (created.status !== 'ok') throw new Error(created.message)
    expect(created.receipt.projectRoot).toBe(join(parent, 'runtime-fixture'))
    expect(created.receipt.knowledge.skillId).toBe(knowledgeId)
    expect(created.receipt.template.templateId).toBe(template.assetId)
    expect(created.receipt).toMatchObject({ part: 'PY32F072R1BT7-E', package: 'LQFP64' })
    expect(await runtime.catalog()).toEqual(expect.arrayContaining([
      expect.objectContaining({ kind: 'project-template', assetId: template.assetId, installed: true }),
      expect.objectContaining({ kind: 'knowledge', skillId: knowledgeId, installed: true }),
    ]))
    const receipt = await runtime.host.readReceipt(created.receipt.projectRoot)
    expect(receipt).toMatchObject({ projectRoot: created.receipt.projectRoot, planHash: created.receipt.planHash })
    expect(JSON.parse(readFileSync(join(created.receipt.projectRoot, 'mcustudio.json'), 'utf8'))).toMatchObject({
      schemaVersion: 1,
      projectTemplate: { id: template.assetId, version: template.version },
      knowledgeSkills: [{ skillId: knowledgeId, version: knowledge.version }],
    })
  }, 180_000)
})
