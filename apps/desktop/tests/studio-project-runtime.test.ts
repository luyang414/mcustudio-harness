import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { afterAll, afterEach, expect, it, vi } from 'vitest'
import { KnowledgeSkillStore, TemplateStore, defaultKnowledgeReviewFile, projectSkillDigest } from '@mcustudio/desktop-host/knowledge'
import { buildPuyaKnowledgeSource, buildPuyaTemplateSource } from '../../agent-host/tests/fixtures/studio-resources.ts'
import { codingFixture } from '../../agent-host/tests/coding-fixture.ts'
import { inspectProjectHook, projectHookFiles, setProjectHookEnabled } from '../../agent-host/src/project-hooks.js'
import { extractStudioArchive } from '../src/knowledge-archive.ts'
import { createStudioProjectRuntime } from '../src/studio-project-runtime.ts'
import { readStudioInstalledAssets } from '../src/studio-installed-assets.ts'
import { VendorCatalogRegistry, VendorSourceStore, type VendorCatalogView } from '../src/vendor-sources/index.ts'

const localRelease = process.env.MCU_STUDIO_ASSETS_LOCAL_RELEASE
const fixture = codingFixture()

function emptyRegistry(home: string): VendorCatalogRegistry {
  return new VendorCatalogRegistry(new VendorSourceStore(home))
}

function staticRegistry(home: string, entries: VendorCatalogView['entries']): VendorCatalogRegistry {
  const registry = new VendorCatalogRegistry(new VendorSourceStore(home))
  const view: VendorCatalogView = { sources: [], entries }
  vi.spyOn(registry, 'refresh').mockResolvedValue(view)
  vi.spyOn(registry, 'snapshot').mockReturnValue(view)
  vi.spyOn(registry, 'find').mockImplementation(async input => view.entries.find(entry => entry.kind === input.kind
    && entry.version === input.version && entry.contentFingerprint === input.contentFingerprint
    && (input.assetId === undefined || entry.assetId === input.assetId)
    && (input.skillId === undefined || (entry.skillId ?? entry.assetId) === input.skillId)
    && (input.sourceId === undefined || entry.sourceIds.includes(input.sourceId))))
  return registry
}

function projectContext(request: unknown): string {
  const [, context] = request as [unknown, { messages: { role: string; sections?: Record<string, string> }[] }]
  return context.messages.filter(message => message.role === 'system').map(message => message.sections?.['project_context'] ?? '').join('\n')
}
const roots: string[] = []
afterEach(() => vi.unstubAllEnvs())
afterAll(() => {
  for (const value of roots.splice(0)) rmSync(value, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
})

it('空厂商源返回空目录，不读取后台环境变量', async () => {
  const home = mkdtempSync(join(tmpdir(), 'studio-catalog-empty-'))
  roots.push(home)
  const runtime = createStudioProjectRuntime({ home, knowledgeDir: join(home, 'knowledge') }, { vendorCatalog: emptyRegistry(home) })
  expect(await runtime.catalog()).toEqual({ sources: [], entries: [] })
})

it('卸载只移除已确认的本机模板版本', async () => {
  const home = mkdtempSync(join(tmpdir(), 'studio-remove-template-'))
  const oldSource = buildPuyaTemplateSource()
  const newSource = buildPuyaTemplateSource(true)
  roots.push(home, oldSource, newSource)
  const templateStore = new TemplateStore({ root: join(home, 'project-templates') })
  const old = templateStore.install(oldSource)
  const current = templateStore.install(newSource)
  const paths = { home, knowledgeDir: join(home, 'knowledge') }
  const runtime = createStudioProjectRuntime(paths, { templateStore })
  expect(readStudioInstalledAssets(paths).templates).toEqual(expect.arrayContaining([
    expect.objectContaining({ templateId: old.templateId, version: old.version }),
  ]))
  const pin = { templateId: old.templateId, version: old.version, contentFingerprint: old.contentFingerprint }
  const removal = runtime.prepareTemplateRemoval(pin)
  expect(removal.title).toBe('普冉模板')
  expect(templateStore.get(old.templateId, old.version)).toBeDefined()
  removal.remove()
  expect(readStudioInstalledAssets(paths).templates?.map(row => row.version)).toEqual([current.version])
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

it('创建设备模板默认跳过审阅，显式启用后要求可信记录', async () => {
  const home = mkdtempSync(join(tmpdir(), 'studio-review-mode-'))
  const templateSource = buildPuyaTemplateSource()
  const knowledgeSource = buildPuyaKnowledgeSource()
  roots.push(home, templateSource, knowledgeSource)
  const knowledgeDir = join(home, 'knowledge')
  const templateStore = new TemplateStore({ root: join(home, 'project-templates') })
  const template = templateStore.install(templateSource)
  const knowledge = new KnowledgeSkillStore({ root: knowledgeDir }).install(knowledgeSource)
  const plan = vi.fn(async () => ({ status: 'failed' }))
  const generator = { plan, create: vi.fn(), verify: vi.fn(), import: vi.fn() }
  const options = { templateStore, generator, reviewFile: join(home, 'missing-reviews.json') }
  const request = {
    parentDirectory: home, projectName: 'demo', library: 'HAL', toolchain: 'MDK-ARM',
    part: 'PY32F072R1BT7-E', package: 'LQFP64', series: 'PY32F072E',
    template: { templateId: template.templateId, version: template.version, contentFingerprint: template.contentFingerprint },
    knowledge: { skillId: knowledge.skillId, version: knowledge.version, contentFingerprint: knowledge.contentFingerprint },
  } as const
  const context = { windowId: 1, frameId: 1 }
  vi.stubEnv('MCU_REQUIRE_GENERATOR_REVIEW', undefined)
  await createStudioProjectRuntime({ home, knowledgeDir }, options).host.preview(request, context)
  expect(plan).toHaveBeenCalledTimes(1)
  vi.stubEnv('MCU_REQUIRE_GENERATOR_REVIEW', '1')
  await expect(createStudioProjectRuntime({ home, knowledgeDir }, options).host.preview(request, context))
    .resolves.toMatchObject({ status: 'failed', message: expect.stringContaining('审阅') })
  expect(plan).toHaveBeenCalledTimes(1)
})

it.each(['catalog', 'local', 'different-fingerprint', 'changed-output', 'failed-verify'] as const)(
  '仅在发布目录和已校验的生成文件一致时启用工程检查器 (%s)', async scenario => {
    const home = mkdtempSync(join(tmpdir(), 'studio-generated-hook-'))
    const templateSource = buildPuyaTemplateSource()
    const knowledgeSource = buildPuyaKnowledgeSource()
    roots.push(home, templateSource, knowledgeSource)
    const projectRoot = join(home, 'new-project')
    const knowledgeDir = join(home, 'knowledge')
    const templateStore = new TemplateStore({ root: join(home, 'project-templates') })
    const { settings, script } = projectHookFiles
    const hookFiles = [{ target: settings, content: JSON.stringify({ hooks: { PostToolUse: [{ matcher: 'Write|Edit', hooks: [{
      type: 'command', command: 'node', args: ['${CLAUDE_PROJECT_DIR}/' + script], timeout: 5,
    }] }] } }) }, { target: script, content: 'console.log("{}");' }]
    const manifestPath = join(templateSource, 'template.json')
    const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'))
    const files = hookFiles.map(({ target, content }) => {
      const path = `assets/${target}`
      mkdirSync(dirname(join(templateSource, path)), { recursive: true })
      writeFileSync(join(templateSource, path), content)
      manifest.files.push({ path, sha256: createHash('sha256').update(content).digest('hex'), bytes: Buffer.byteLength(content) })
      return { target, kind: 'file', role: 'project-auxiliary', source: { base: 'template', path }, includeInProject: false }
    })
    delete manifest.contentFingerprint
    manifest.contentFingerprint = projectSkillDigest(manifest)
    writeFileSync(manifestPath, JSON.stringify(manifest))
    const template = templateStore.install(templateSource)
    const knowledge = new KnowledgeSkillStore({ root: knowledgeDir }).install(knowledgeSource)
    const templatePin = { templateId: template.templateId, version: template.version, contentFingerprint: template.contentFingerprint }
    vi.stubEnv('MCU_REQUIRE_GENERATOR_REVIEW', undefined)
    const entries = scenario === 'local' ? [] : [{
      ...templatePin, assetId: template.templateId, kind: 'project-template' as const, title: 'Puya', vendor: 'puya',
      templateKind: 'starter' as const, distribution: 'distributable' as const, supports: template.manifest.supports,
      tags: [],
      contentFingerprint: scenario === 'different-fingerprint' ? 'sha256:' + 'c'.repeat(64) : template.contentFingerprint,
      archive: { url: 'https://studio.example.test/template.7z', sha256: 'sha256:' + 'd'.repeat(64), bytes: 10, archiveFormat: '7z' as const },
      sourceIds: ['test'],
    }]
    const registry = staticRegistry(home, entries)
    const result = { status: 'ok', projectRoot, planHash: 'sha256:' + 'a'.repeat(64), files,
      projectDescriptor: { schemaVersion: 1, hardware: { part: 'PY32F072R1BT7-E', packageName: 'LQFP64' } } }
    const generator = {
      plan: vi.fn(async () => result),
      create: vi.fn(async () => {
        for (const { target, content } of hookFiles) {
          const path = join(projectRoot, target)
          mkdirSync(dirname(path), { recursive: true })
          writeFileSync(path, content + (scenario === 'changed-output' && target === script ? '\n// changed' : ''))
        }
        return result
      }),
      verify: vi.fn(async () => ({ ...result, ...(scenario === 'failed-verify' ? { status: 'verify_failed' } : {}) })),
      import: vi.fn(),
    }
    try {
      const runtime = createStudioProjectRuntime({ home, knowledgeDir }, { templateStore, generator, vendorCatalog: registry })
      const catalog = await runtime.catalog()
      expect(catalog?.entries.some(row => row.kind === 'project-template')).toBe(scenario !== 'local')
      const context = { windowId: 1, frameId: 1 }
      const preview = await runtime.host.preview({
        parentDirectory: home, projectName: 'new-project', template: templatePin,
        knowledge: { skillId: knowledge.skillId, version: knowledge.version, contentFingerprint: knowledge.contentFingerprint },
        part: 'PY32F072R1BT7-E', package: 'LQFP64', series: 'PY32F072E', library: 'HAL', toolchain: 'MDK-ARM',
      }, context)
      if (preview.status !== 'ok') throw new Error(preview.message)
      const creation = await runtime.host.create(preview.preview.previewId, context)
      expect(creation.status).toBe(scenario === 'failed-verify' ? 'failed' : 'ok')
      if (scenario === 'failed-verify') {
        expect(inspectProjectHook(projectRoot, home)?.state).not.toBe('enabled')
      } else if (scenario === 'catalog') {
        const hook = inspectProjectHook(projectRoot, home)
        expect(hook?.state).toBe('enabled')
        setProjectHookEnabled(projectRoot, home, hook!.revision!, false)
        await runtime.host.create(preview.preview.previewId, context)
        expect(inspectProjectHook(projectRoot, home)?.state).toBe('disabled')
      } else {
        expect(inspectProjectHook(projectRoot, home)?.state).toBe('disabled')
      }
    } finally {
      vi.unstubAllGlobals()
    }
  },
)
