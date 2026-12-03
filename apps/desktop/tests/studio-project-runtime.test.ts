import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest'
import { KnowledgeSkillStore, projectSkillDigest, TemplateStore } from '@agent-desktop/desktop-host/knowledge'
import { buildPuyaKnowledgeSource, buildPuyaTemplateSource } from '../../agent-host/tests/fixtures/studio-resources.ts'
import { inspectProjectHook, projectHookFiles, setProjectHookEnabled } from '../../agent-host/src/project-hooks.js'
import { createStudioProjectRuntime } from '../src/studio-project-runtime.ts'

const testApi = process.env.MCU_STUDIO_ASSETS_TEST_API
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

it('目录请求超时后自动重试，后续成功即返回', async () => {
  const home = mkdtempSync(join(tmpdir(), 'studio-catalog-retry-'))
  roots.push(home)
  vi.stubEnv('MCU_ACCOUNT_API_BASE', 'https://studio.example.test/stage-api/')
  let calls = 0
  const fetchMock = vi.fn(async () => {
    calls += 1
    if (calls < 3) throw new DOMException('资源下载长时间无进度', 'TimeoutError')
    return Response.json({ code: 200, data: { format: 'studio-asset-catalog/1', entries: [] } })
  })
  vi.stubGlobal('fetch', fetchMock)
  try {
    const runtime = createStudioProjectRuntime({ home, knowledgeDir: join(home, 'knowledge') })
    expect(await runtime.catalog()).toEqual([])
    expect(fetchMock).toHaveBeenCalledTimes(3)
  } finally {
    vi.unstubAllGlobals()
  }
})

it('目录请求持续超时重试 3 次后仍失败', async () => {
  const home = mkdtempSync(join(tmpdir(), 'studio-catalog-fail-'))
  roots.push(home)
  vi.stubEnv('MCU_ACCOUNT_API_BASE', 'https://studio.example.test/stage-api/')
  const fetchMock = vi.fn(async () => { throw new DOMException('资源下载长时间无进度', 'TimeoutError') })
  vi.stubGlobal('fetch', fetchMock)
  try {
    const runtime = createStudioProjectRuntime({ home, knowledgeDir: join(home, 'knowledge') })
    await expect(runtime.catalog()).rejects.toThrow(/读取知识库目录超时/u)
    // 初次 + 3 次重试 = 4 次请求
    expect(fetchMock).toHaveBeenCalledTimes(4)
  } finally {
    vi.unstubAllGlobals()
  }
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
  const pin = { templateId: old.templateId, version: old.version, contentFingerprint: old.contentFingerprint }
  const removal = runtime.prepareTemplateRemoval(pin)
  expect(removal.title).toBe('普冉模板')
  expect(templateStore.get(old.templateId, old.version)).toBeDefined()
  expect(removal.remove().map(row => row.version)).toEqual([current.version])
  expect(templateStore.get(old.templateId, old.version)).toBeUndefined()
  expect(templateStore.get(current.templateId, current.version)?.contentFingerprint).toBe(current.contentFingerprint)
})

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
    const endpoint = 'https://studio.example.test/stage-api'
    vi.stubEnv('MCU_ACCOUNT_API_BASE', endpoint)
    vi.stubEnv('MCU_REQUIRE_GENERATOR_REVIEW', undefined)
    const entries = scenario === 'local' ? [] : [{
      ...templatePin, assetId: template.templateId, kind: 'project-template', title: 'Puya', vendor: 'puya',
      templateKind: 'starter', distribution: 'distributable', supports: template.manifest.supports,
      contentFingerprint: scenario === 'different-fingerprint' ? 'sha256:' + 'c'.repeat(64) : template.contentFingerprint,
      archive: { url: `${endpoint}/app-api/studio-assets/v1/releases/9/archive`, sha256: 'sha256:' + 'd'.repeat(64), bytes: 10, archiveFormat: '7z' },
    }]
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({ code: 200, data: { format: 'studio-asset-catalog/1', entries } })))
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
      const runtime = createStudioProjectRuntime({ home, knowledgeDir }, { templateStore, generator })
      const catalog = await runtime.catalog()
      expect(catalog.find(row => row.kind === 'project-template')?.archive !== undefined).toBe(scenario !== 'local')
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
    if (Object.values(projectHookFiles).every(path => created.receipt.files.includes(path))) {
      expect(inspectProjectHook(created.receipt.projectRoot, home)?.state).toBe('enabled')
    }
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
