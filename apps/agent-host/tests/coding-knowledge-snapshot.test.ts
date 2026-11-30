import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { codingFixture } from './coding-fixture.ts'
import { sessionFileFor } from '../src/coding-session-catalog.ts'
import { KnowledgeSkillStore, projectSkillDigest } from '../src/knowledge/index.ts'

const fixture = codingFixture()

function writeProject(root: string, part: string, packageName: string, skills: unknown[], clock?: unknown): void {
  writeFileSync(join(root, 'mcustudio.json'), JSON.stringify({
    schemaVersion: 1,
    hardware: { part, packageName },
    knowledgeSkills: skills,
    ...(clock === undefined ? {} : { clock }),
  }, null, 2), 'utf8')
}

function writeReview(file: string, skill: { skillId: string; version: string; contentFingerprint: string; querySha256?: string }): void {
  writeFileSync(file, JSON.stringify({
    format: 'mcu-desktop-knowledge-reviews/0.1',
    reviews: [{
      skill_id: skill.skillId,
      version: skill.version,
      content_fingerprint: skill.contentFingerprint,
      query_sha256: skill.querySha256,
      reviewed_at: '2026-11-29T00:00:00.000Z',
      reviewer: 'test',
      scope: 'query',
    }],
  }, null, 2), 'utf8')
}

function customData(root: string, sessionId: string, customType: string): Record<string, unknown> | undefined {
  const file = sessionFileFor(join(root, '.mcu-desktop', 'agent'), sessionId)
  const lines = readFileSync(file, 'utf8').split(/\r?\n/u).filter(Boolean)
  for (let index = lines.length - 1; index >= 0; index -= 1) {
    const entry = JSON.parse(lines[index]!) as Record<string, unknown>
    if (entry['type'] === 'custom' && entry['customType'] === customType) {
      return typeof entry['data'] === 'object' && entry['data'] !== null
        ? entry['data'] as Record<string, unknown> : {}
    }
  }
  return undefined
}

const pin = {
  skillId: 'kb-mcu-puya-py32f072e',
  version: '0.1.0',
  contentFingerprint: 'sha256:' + 'a'.repeat(64),
}

function sha256(content: string): string {
  return createHash('sha256').update(content, 'utf8').digest('hex')
}

function buildSkill(): string {
  const root = fixture.temp()
  mkdirSync(join(root, 'references'))
  const skill = ['---', 'name: kb-mcu-demo-demo', 'description: Demo MCU knowledge skill.', '---', '', '# Demo'].join('\n')
  const notes = '# Notes\n'
  writeFileSync(join(root, 'SKILL.md'), skill, 'utf8')
  writeFileSync(join(root, 'references', 'notes.md'), notes, 'utf8')
  const files = [
    { path: 'SKILL.md', sha256: sha256(skill), bytes: Buffer.byteLength(skill) },
    { path: 'references/notes.md', sha256: sha256(notes), bytes: Buffer.byteLength(notes) },
  ]
  const manifest: Record<string, unknown> = {
    format: 'mcustudio-knowledge-skill/0.1',
    skill_id: 'kb-mcu-demo-demo',
    package_id: 'demo.mcu',
    version: '0.1.0',
    title: 'Demo MCU',
    domain: 'mcu',
    vendor: 'demo',
    subject: 'demo',
    target: { kind: 'mcu-series', vendor: 'demo', series: 'DEMO', parts: ['DEMO-1'] },
    entry: 'SKILL.md',
    capabilities: ['usart'],
    license: 'Demo license',
    distribution: 'local_only',
    files,
  }
  manifest.content_fingerprint = projectSkillDigest(manifest)
  writeFileSync(join(root, 'manifest.json'), JSON.stringify(manifest, null, 2), 'utf8')
  return root
}

function buildQuerySkill(queryOverride?: string): string {
  const root = fixture.temp()
  mkdirSync(join(root, 'references', 'knowledge'), { recursive: true })
  const skill = ['---', 'name: kb-mcu-demo-demo', 'description: Demo MCU knowledge skill.', '---', '', '# Demo'].join('\n')
  const data = JSON.stringify({ id: 'demo.mcu', version: '0.1.0' }, null, 2)
  const query = queryOverride ?? [
    "const fs = require('node:fs')",
    "const path = require('node:path')",
    'exports.query = (root, request) => {',
    "  const manifest = JSON.parse(fs.readFileSync(path.join(root, 'manifest.json'), 'utf8'))",
    '  return { status: "ok", packageId: manifest.id, packageVersion: manifest.version, device: request.device, package: request.package, data: { value: 7 } }',
    '}',
  ].join('\n')
  writeFileSync(join(root, 'SKILL.md'), skill, 'utf8')
  writeFileSync(join(root, 'references', 'knowledge', 'manifest.json'), data, 'utf8')
  writeFileSync(join(root, 'query.cjs'), query, 'utf8')
  const files = [
    { path: 'SKILL.md', sha256: sha256(skill), bytes: Buffer.byteLength(skill) },
    { path: 'references/knowledge/manifest.json', sha256: sha256(data), bytes: Buffer.byteLength(data) },
    { path: 'query.cjs', sha256: sha256(query), bytes: Buffer.byteLength(query) },
  ]
  const manifest: Record<string, unknown> = {
    format: 'mcustudio-knowledge-skill/0.1',
    skill_id: 'kb-mcu-demo-demo',
    package_id: 'demo.mcu',
    version: '0.1.0',
    title: 'Demo MCU',
    domain: 'mcu',
    vendor: 'demo',
    subject: 'demo',
    target: { kind: 'mcu-series', vendor: 'demo', series: 'DEMO', parts: ['DEMO-1'] },
    entry: 'SKILL.md',
    query: {
      runtime: 'node',
      entry: 'query.cjs',
      protocol: 'vendor-query/1',
      binding: {
        format: 'vendor-query-binding/1',
        request: ['packageId', 'packageVersion', 'device', 'package'],
        response: ['packageId', 'packageVersion', 'device', 'package'],
      },
    },
    capabilities: ['usart'],
    license: 'Demo license',
    distribution: 'local_only',
    files,
  }
  manifest.content_fingerprint = projectSkillDigest(manifest)
  writeFileSync(join(root, 'manifest.json'), JSON.stringify(manifest, null, 2), 'utf8')
  return root
}

function buildSourceSkill(): string {
  const root = fixture.temp()
  mkdirSync(join(root, 'references', 'sources', 'sdk', 'PY32F072E_Firmware_V1.1.2', 'Drivers'), { recursive: true })
  mkdirSync(join(root, 'references', 'sources', 'originals'), { recursive: true })
  const skill = ['---', 'name: kb-mcu-demo-demo', 'description: Demo MCU knowledge skill.', '---', '', '# Demo'].join('\n')
  const manualPath = 'references/sources/originals/manual.txt'
  const manualText = 'ADC clock is PCLK divided by adcDiv. GPIO configuration uses MODER.\n'
  const manualSha = `sha256:${sha256(manualText)}`
  const chunks = [
    JSON.stringify({
      chunk_id: 'c1', ordinal: 0, source_id: 'manual', source_sha256: manualSha,
      section_slug: 'adc', title: 'ADC clock', text: 'The ADC clock is PCLK divided by adcDiv.',
    }),
    JSON.stringify({
      chunk_id: 'c2', ordinal: 1, source_id: 'manual', source_sha256: manualSha,
      section_slug: 'gpio', title: 'GPIO', text: 'GPIO configuration uses MODER.',
    }),
  ].join('\n') + '\n'
  const sdkPath = 'references/sources/sdk/PY32F072E_Firmware_V1.1.2/Drivers/adc.c'
  const sdkText = 'void ADC_Init(void) {\n  /* ADC clock from PCLK */\n}\n'
  writeFileSync(join(root, 'SKILL.md'), skill, 'utf8')
  writeFileSync(join(root, ...manualPath.split('/')), manualText, 'utf8')
  writeFileSync(join(root, 'references', 'sources', 'chunks.jsonl'), chunks, 'utf8')
  writeFileSync(join(root, ...sdkPath.split('/')), sdkText, 'utf8')
  const files = [
    { path: 'SKILL.md', sha256: sha256(skill), bytes: Buffer.byteLength(skill) },
    { path: 'references/sources/chunks.jsonl', sha256: sha256(chunks), bytes: Buffer.byteLength(chunks) },
    { path: manualPath, sha256: sha256(manualText), bytes: Buffer.byteLength(manualText) },
    { path: sdkPath, sha256: sha256(sdkText), bytes: Buffer.byteLength(sdkText) },
  ]
  const manifest: Record<string, unknown> = {
    format: 'mcustudio-knowledge-skill/0.1',
    skill_id: 'kb-mcu-demo-demo',
    package_id: 'demo.mcu',
    version: '0.1.0',
    title: 'Demo MCU',
    domain: 'mcu',
    vendor: 'demo',
    subject: 'demo',
    target: { kind: 'mcu-series', vendor: 'demo', series: 'DEMO', parts: ['DEMO-1'] },
    entry: 'SKILL.md',
    capabilities: ['adc'],
    license: 'Demo license',
    distribution: 'local_only',
    sources: [
      {
        source_id: 'manual', kind: 'datasheet', version: '1', path: manualPath, sha256: manualSha,
        license: 'Demo license', distribution: 'local_only', fingerprint: manualSha, original: 'originals/manual.txt',
      },
      {
        source_id: 'sdk', kind: 'sdk', version: '1', path: 'references/sources/sdk/PY32F072E_Firmware_V1.1.2',
        sha256: `sha256-tree:${sha256(`Drivers/adc.c\t${Buffer.byteLength(sdkText)}\t${sha256(sdkText)}\n`)}`,
        license: 'Demo license', distribution: 'local_only', fingerprint: `sha256-tree:${'c'.repeat(64)}`,
        original: 'sdk/PY32F072E_Firmware_V1.1.2',
      },
    ],
    files,
  }
  manifest.content_fingerprint = projectSkillDigest(manifest)
  writeFileSync(join(root, 'manifest.json'), JSON.stringify(manifest, null, 2), 'utf8')
  return root
}

function resultOf(service: { snapshot: () => { coding?: { messages: readonly { blocks: readonly { type: string; toolCallId?: string; result?: string }[] }[] } } }, id: string): string {
  for (const message of service.snapshot().coding?.messages ?? []) {
    for (const block of message.blocks) {
      if (block.type === 'tool-call' && block.toolCallId === id) return block.result ?? ''
    }
  }
  return ''
}

describe('Coding knowledge snapshot persistence', () => {
  it('keeps the startup blank in project-lock preview until it is claimed', async () => {
    const root = fixture.temp()
    writeProject(root, 'PY32F072C1BT7-E', 'LQFP48', [pin])
    const service = await fixture.open(root)
    await service.start()
    expect(service.snapshot().coding?.knowledgeBinding).toMatchObject({ status: 'preview', skills: [] })
    writeProject(root, 'PY32F072C1BU7-E', 'QFN48', [{ ...pin, version: '0.2.0' }])
    expect(service.snapshot().coding?.knowledgeBinding).toMatchObject({ status: 'preview', skills: [] })
  })

  it('projects the startup blank project-lock preview without a model binding', async () => {
    const root = fixture.temp()
    writeProject(root, 'PY32F072C1BT7-E', 'LQFP48', [pin])
    const service = await fixture.open(root, undefined, { model: null })
    await service.start()
    expect(service.snapshot().coding?.knowledgeBinding).toMatchObject({
      status: 'preview',
      sessionId: 'test-session',
      skills: [],
    })
  })

  it('captures the project lock when a new session is created', async () => {
    const root = fixture.temp()
    writeProject(root, 'PY32F072C1BT7-E', 'LQFP48', [pin])
    const service = await fixture.open(root)
    await service.start()
    const id = await service.createSession('snapshot')
    expect(id).toBeTruthy()
    await service.prompt('快照测试')
    expect(customData(root, id!, 'desktop.knowledge.snapshot')).toMatchObject({
      format: 'mcu-knowledge-snapshot/0.1',
      part: 'PY32F072C1BT7-E',
      packageName: 'LQFP48',
      skills: [pin],
    })
  })

  it('captures the current project lock when the startup blank is submitted directly', async () => {
    const root = fixture.temp()
    writeProject(root, 'PY32F072C1BT7-E', 'LQFP48', [pin])
    const service = await fixture.open(root)
    await service.start()
    const id = service.snapshot().coding?.sessionId
    expect(id).toBeTruthy()
    writeProject(root, 'PY32F072C1BU7-E', 'QFN48', [pin])
    await service.prompt('直接发送')
    expect(customData(root, id!, 'desktop.knowledge.snapshot')).toMatchObject({
      part: 'PY32F072C1BU7-E',
      packageName: 'QFN48',
      skills: [pin],
    })
  })

  it('captures the current project lock when the startup blank session is first submitted', async () => {
    const root = fixture.temp()
    writeProject(root, 'PY32F072C1BT7-E', 'LQFP48', [pin])
    const service = await fixture.open(root)
    await service.start()
    const id = await service.createSession(undefined, undefined, true)
    expect(id).toBeTruthy()
    writeProject(root, 'PY32F072C1BU7-E', 'QFN48', [pin])
    await service.prompt('领取空白会话')
    expect(customData(root, id!, 'desktop.knowledge.snapshot')).toMatchObject({
      part: 'PY32F072C1BU7-E',
      packageName: 'QFN48',
      skills: [pin],
    })
  })

  it('locks an explicit new session at creation and keeps that binding after a restart', async () => {
    const root = fixture.temp()
    writeProject(root, 'PY32F072C1BT7-E', 'LQFP48', [pin])
    const service = await fixture.open(root)
    await service.start()
    const id = await service.createSession('explicit')
    expect(id).toBeTruthy()
    expect(service.snapshot().coding?.knowledgeBinding).toMatchObject({
      status: 'snapshot',
      part: 'PY32F072C1BT7-E',
      packageName: 'LQFP48',
      skills: [pin],
    })
    writeProject(root, 'PY32F072C1BU7-E', 'QFN48', [{ ...pin, version: '0.2.0' }])
    await service.dispose()
    const reopened = await fixture.open(root, undefined, { sessionId: id! })
    await reopened.start()
    expect(reopened.snapshot().coding?.knowledgeBinding).toMatchObject({
      status: 'snapshot',
      part: 'PY32F072C1BT7-E',
      packageName: 'LQFP48',
      skills: [pin],
    })
  })

  it('persists an empty snapshot on first submit and never adopts a later project lock', async () => {
    const root = fixture.temp()
    const service = await fixture.open(root)
    await service.start()
    const id = await service.createSession('empty')
    expect(id).toBeTruthy()
    await service.prompt('没有知识包')
    expect(customData(root, id!, 'desktop.knowledge.snapshot')).toMatchObject({ skills: [] })
    expect(service.snapshot().coding?.knowledgeBinding).toMatchObject({ status: 'snapshot', skills: [] })
    writeProject(root, 'PY32F072C1BT7-E', 'LQFP48', [pin])
    expect(await service.setPermissionMode('read-only')).toBe(true)
    expect(service.snapshot().coding?.knowledgeBinding).toMatchObject({ status: 'snapshot', skills: [] })
  })

  it('keeps the old session snapshot when the project lock changes', async () => {
    const root = fixture.temp()
    writeProject(root, 'PY32F072C1BT7-E', 'LQFP48', [pin])
    const service = await fixture.open(root)
    await service.start()
    const first = await service.createSession('first')
    await service.prompt('第一轮')
    const nextPin = { ...pin, version: '0.2.0' }
    writeProject(root, 'PY32F072C1BU7-E', 'QFN48', [nextPin])
    const second = await service.createSession('second')
    await service.prompt('第二轮')
    expect(customData(root, first!, 'desktop.knowledge.snapshot')).toMatchObject({
      part: 'PY32F072C1BT7-E',
      skills: [pin],
    })
    expect(customData(root, second!, 'desktop.knowledge.snapshot')).toMatchObject({
      part: 'PY32F072C1BU7-E',
      skills: [nextPin],
    })
  })

  it('loads the pinned skill into the session catalog', async () => {
    const root = fixture.temp()
    const preference = fixture.temp()
    const store = new KnowledgeSkillStore({ root: join(preference, 'knowledge') })
    const installed = store.install(buildSkill())
    writeProject(root, 'DEMO-1', 'LQFP48', [{
      skillId: installed.skillId,
      version: installed.version,
      contentFingerprint: installed.contentFingerprint,
    }])
    const service = await fixture.open(root, undefined, { env: { MCU_PREFERENCE_DIR: preference } })
    await service.start()
    const id = await service.createSession('skill catalog')
    expect(id).toBeTruthy()
    await service.prompt('读取 Skill 目录')
    const coding = service.snapshot().coding!
    const catalog = await service.codingQuery({
      kind: 'skills',
      context: { hostInstanceId: 'fixture', workspaceId: coding.workspaceId, sessionId: coding.sessionId },
    }, [])
    expect(catalog.kind).toBe('skills')
    if (catalog.kind !== 'skills') throw new Error('skill catalog unavailable')
    expect(catalog.skills.map(skill => skill.name)).toContain('kb-mcu-demo-demo')
  })

  it('restores the pinned skill catalog from the persisted snapshot', async () => {
    const root = fixture.temp()
    const preference = fixture.temp()
    const store = new KnowledgeSkillStore({ root: join(preference, 'knowledge') })
    const installed = store.install(buildSkill())
    writeProject(root, 'DEMO-1', 'LQFP48', [{
      skillId: installed.skillId,
      version: installed.version,
      contentFingerprint: installed.contentFingerprint,
    }])
    const first = await fixture.open(root, undefined, { env: { MCU_PREFERENCE_DIR: preference } })
    await first.start()
    const id = await first.createSession('restore')
    expect(id).toBeTruthy()
    await first.prompt('写入快照')
    await first.dispose()

    const reopened = await fixture.open(root, undefined, { env: { MCU_PREFERENCE_DIR: preference }, sessionId: id! })
    await reopened.start()
    const coding = reopened.snapshot().coding!
    const catalog = await reopened.codingQuery({
      kind: 'skills',
      context: { hostInstanceId: 'fixture', workspaceId: coding.workspaceId, sessionId: coding.sessionId },
    }, [])
    expect(catalog.kind).toBe('skills')
    if (catalog.kind !== 'skills') throw new Error('skill catalog unavailable')
    expect(catalog.skills.map(skill => skill.name)).toContain('kb-mcu-demo-demo')
  })

  it('executes knowledge_query for a reviewed and authorized pinned skill', async () => {
    const root = fixture.temp()
    const preference = fixture.temp()
    const store = new KnowledgeSkillStore({ root: join(preference, 'knowledge') })
    const installed = store.install(buildQuerySkill(), { executeAuthorized: true })
    const reviewFile = join(preference, 'knowledge-reviews.json')
    writeFileSync(reviewFile, JSON.stringify({
      format: 'mcu-desktop-knowledge-reviews/0.1',
      reviews: [{
        skill_id: installed.skillId,
        version: installed.version,
        content_fingerprint: installed.contentFingerprint,
        query_sha256: installed.querySha256,
        reviewed_at: '2026-11-29T00:00:00.000Z',
        reviewer: 'test',
        scope: 'query',
      }],
    }, null, 2), 'utf8')
    writeProject(root, 'DEMO-1', 'LQFP48', [{
      skillId: installed.skillId,
      version: installed.version,
      contentFingerprint: installed.contentFingerprint,
    }])
    const request = {
      packageId: 'demo.mcu',
      packageVersion: '0.1.0',
      device: 'DEMO-1',
      package: 'LQFP48',
      action: 'demo',
    }
    const service = await fixture.open(root, [
      { toolCalls: [{ id: 'query-1', name: 'knowledge_query', arguments: { skill: installed.skillId, request } }] },
      { text: 'done' },
    ] as never, { env: { MCU_PREFERENCE_DIR: preference, MCU_KNOWLEDGE_REVIEWS: reviewFile } })
    await service.start()
    const id = await service.createSession('query')
    expect(id).toBeTruthy()
    await service.prompt('查询验证事实')
    expect(resultOf(service, 'query-1')).toContain('"value": 7')
  })

  it('uses current project clock values in bound queries while preserving measurements and explicit inputs', async () => {
    const root = fixture.temp()
    const preference = fixture.temp()
    const store = new KnowledgeSkillStore({ root: join(preference, 'knowledge') })
    const installed = store.install(buildQuerySkill(`exports.query = (_root, request) => ({
      status: 'ok', packageId: request.packageId, packageVersion: request.packageVersion,
      device: request.device, package: request.package, data: { clock: request.clock },
    })`), { executeAuthorized: true })
    const reviewFile = join(preference, 'knowledge-reviews.json')
    writeReview(reviewFile, installed)
    const pin = { skillId: installed.skillId, version: installed.version, contentFingerprint: installed.contentFingerprint }
    const target = { part: 'DEMO-1', packageName: 'LQFP48' }
    const clock = { format: 'mcu-clock-config/1', ...target, values: { HSI_SRC: 8_000_000 } }
    writeProject(root, target.part, target.packageName, [pin], clock)
    const request = { packageId: 'demo.mcu', packageVersion: '0.1.0', device: target.part, package: target.packageName, action: 'rcc' }
    const service = await fixture.open(root, [
      { toolCalls: [{ id: 'project-clock', name: 'knowledge_query', arguments: { skill: installed.skillId, request } }] },
      { text: 'done' },
    ] as never, { env: { MCU_PREFERENCE_DIR: preference, MCU_KNOWLEDGE_REVIEWS: reviewFile } })
    await service.start()
    await service.createSession('clock')
    await service.prompt('查询当前工程 RCC 频率')
    expect(resultOf(service, 'project-clock')).toContain('"HSI_SRC": 8000000')

    const { workspaceId, sessionId } = service.snapshot().coding!
    const context = { workspaceId, sessionId, hostInstanceId: 'test' }
    writeProject(root, target.part, target.packageName, [pin], { ...clock, values: { HSI_SRC: 16_000_000 } })
    const preview = (request: Record<string, unknown>) => service.knowledge({ kind: 'preview', context, pin, request })
    const measured = { pclkHz: 9_000_000 }
    await expect(preview({ action: 'verify', clock: { measured } })).resolves.toMatchObject({
      receipt: { data: { clock: { values: { HSI_SRC: 16_000_000 }, measured } } },
    })
    const values = { HSI_SRC: 24_000_000 }
    await expect(preview({ action: 'resolve', clock: { values } })).resolves.toMatchObject({ receipt: { data: { clock: { values } } } })
    const clockPayload = { receipt: { data: { clock: expect.anything() } } }
    await expect(preview({ action: 'rcc', includeFrequency: false })).resolves.not.toMatchObject(clockPayload)
    writeProject(root, target.part, target.packageName, [pin], { ...clock, packageName: 'QFN48' })
    await expect(preview({ action: 'rcc' })).resolves.not.toMatchObject(clockPayload)
  })

  it('previews the current project pin with the shared executor and gates it against the active session', async () => {
    const root = fixture.temp()
    const preference = fixture.temp()
    const store = new KnowledgeSkillStore({ root: join(preference, 'knowledge') })
    const installed = store.install(buildQuerySkill(), { executeAuthorized: true })
    const reviewFile = join(preference, 'knowledge-reviews.json')
    writeReview(reviewFile, installed)
    const pin = { skillId: installed.skillId, version: installed.version, contentFingerprint: installed.contentFingerprint }
    writeProject(root, 'DEMO-1', 'LQFP48', [pin])
    const service = await fixture.open(root, [], { env: { MCU_PREFERENCE_DIR: preference, MCU_KNOWLEDGE_REVIEWS: reviewFile } })
    await service.start()
    await service.createSession('preview')
    const { workspaceId, sessionId } = service.snapshot().coding!
    const context = { workspaceId, sessionId, hostInstanceId: 'test' }
    const request = { kind: 'preview' as const, context, pin, request: { action: 'demo' } }
    await expect(service.knowledge(request)).resolves.toMatchObject({
      kind: 'preview', pin, matchesSession: true,
      receipt: { packageId: 'demo.mcu', packageVersion: '0.1.0', device: 'DEMO-1', package: 'LQFP48', data: { value: 7 } },
    })
    writeProject(root, 'DEMO-1', 'QFN48', [pin])
    await expect(service.knowledge(request)).resolves.toMatchObject({ matchesSession: false, receipt: { package: 'QFN48' } })
    await expect(service.knowledge({ ...request, request: { ...request.request, package: 'LQFP48' } })).rejects.toThrow(/target_mismatch/u)
    expect(await service.setPermissionMode('read-only')).toBe(true)
    await expect(service.knowledge(request)).rejects.toThrow(/permission/u)
    expect(await service.setPermissionMode('workspace-write')).toBe(true)
    store.setExecutionAuthorization(pin.skillId, pin.version, false)
    await expect(service.knowledge(request)).rejects.toThrow(/not_authorized/u)
    await expect(service.knowledge({ ...request, context: { ...context, sessionId: 'old' } })).rejects.toThrow(/context/u)
  })

  it('rejects knowledge_query without execution authorization', async () => {
    const root = fixture.temp()
    const preference = fixture.temp()
    const store = new KnowledgeSkillStore({ root: join(preference, 'knowledge') })
    const installed = store.install(buildQuerySkill())
    writeProject(root, 'DEMO-1', 'LQFP48', [{
      skillId: installed.skillId,
      version: installed.version,
      contentFingerprint: installed.contentFingerprint,
    }])
    const service = await fixture.open(root, [
      { toolCalls: [{ id: 'query-denied', name: 'knowledge_query', arguments: {
        skill: installed.skillId,
        request: { packageId: 'demo.mcu', packageVersion: '0.1.0', device: 'DEMO-1', package: 'LQFP48', action: 'demo' },
      } }] },
      { text: 'done' },
    ] as never, { env: { MCU_PREFERENCE_DIR: preference } })
    await service.start()
    await service.createSession('denied')
    await service.prompt('未授权查询')
    expect(resultOf(service, 'query-denied')).toMatch(/not_authorized/u)
  })

  it('rejects knowledge_query without a trusted review record', async () => {
    const root = fixture.temp()
    const preference = fixture.temp()
    const store = new KnowledgeSkillStore({ root: join(preference, 'knowledge') })
    const installed = store.install(buildQuerySkill(), { executeAuthorized: true })
    const reviewFile = join(preference, 'knowledge-reviews.json')
    writeFileSync(reviewFile, JSON.stringify({ format: 'mcu-desktop-knowledge-reviews/0.1', reviews: [] }), 'utf8')
    writeProject(root, 'DEMO-1', 'LQFP48', [{
      skillId: installed.skillId,
      version: installed.version,
      contentFingerprint: installed.contentFingerprint,
    }])
    const service = await fixture.open(root, [
      { toolCalls: [{ id: 'query-unreviewed', name: 'knowledge_query', arguments: {
        skill: installed.skillId,
        request: { packageId: 'demo.mcu', packageVersion: '0.1.0', device: 'DEMO-1', package: 'LQFP48', action: 'demo' },
      } }] },
      { text: 'done' },
    ] as never, { env: { MCU_PREFERENCE_DIR: preference, MCU_KNOWLEDGE_REVIEWS: reviewFile } })
    await service.start()
    await service.createSession('unreviewed')
    await service.prompt('未审阅查询')
    expect(resultOf(service, 'query-unreviewed')).toMatch(/not_reviewed/u)
  })

  it('rejects knowledge_query when the request target differs from the snapshot', async () => {
    const root = fixture.temp()
    const preference = fixture.temp()
    const store = new KnowledgeSkillStore({ root: join(preference, 'knowledge') })
    const installed = store.install(buildQuerySkill(), { executeAuthorized: true })
    const reviewFile = join(preference, 'knowledge-reviews.json')
    writeReview(reviewFile, installed)
    writeProject(root, 'DEMO-1', 'LQFP48', [{
      skillId: installed.skillId,
      version: installed.version,
      contentFingerprint: installed.contentFingerprint,
    }])
    const service = await fixture.open(root, [
      { toolCalls: [{ id: 'query-target', name: 'knowledge_query', arguments: {
        skill: installed.skillId,
        request: { packageId: 'demo.mcu', packageVersion: '0.1.0', device: 'OTHER', package: 'LQFP48', action: 'demo' },
      } }] },
      { text: 'done' },
    ] as never, { env: { MCU_PREFERENCE_DIR: preference, MCU_KNOWLEDGE_REVIEWS: reviewFile } })
    await service.start()
    await service.createSession('target')
    await service.prompt('错误料号查询')
    expect(resultOf(service, 'query-target')).toMatch(/target_mismatch/u)
  })

  it('rejects a knowledge_query receipt that changes identity fields', async () => {
    const root = fixture.temp()
    const preference = fixture.temp()
    const store = new KnowledgeSkillStore({ root: join(preference, 'knowledge') })
    const query = 'exports.query = (root, request) => ({ status: "ok", packageId: "demo.mcu", packageVersion: "0.1.0", device: "OTHER", package: request.package, data: {} })'
    const installed = store.install(buildQuerySkill(query), { executeAuthorized: true })
    const reviewFile = join(preference, 'knowledge-reviews.json')
    writeReview(reviewFile, installed)
    writeProject(root, 'DEMO-1', 'LQFP48', [{
      skillId: installed.skillId,
      version: installed.version,
      contentFingerprint: installed.contentFingerprint,
    }])
    const service = await fixture.open(root, [
      { toolCalls: [{ id: 'query-receipt', name: 'knowledge_query', arguments: {
        skill: installed.skillId,
        request: { packageId: 'demo.mcu', packageVersion: '0.1.0', device: 'DEMO-1', package: 'LQFP48', action: 'demo' },
      } }] },
      { text: 'done' },
    ] as never, { env: { MCU_PREFERENCE_DIR: preference, MCU_KNOWLEDGE_REVIEWS: reviewFile } })
    await service.start()
    await service.createSession('receipt')
    await service.prompt('回执身份查询')
    expect(resultOf(service, 'query-receipt')).toMatch(/receipt_invalid/u)
  })

  it('discards an in-flight knowledge_query after execution authorization is revoked', async () => {
    const root = fixture.temp()
    const preference = fixture.temp()
    const store = new KnowledgeSkillStore({ root: join(preference, 'knowledge') })
    const slow = [
      'exports.query = (root, request) => {',
      '  const end = Date.now() + 1500',
      '  while (Date.now() < end) {}',
      '  return { status: "ok", packageId: "demo.mcu", packageVersion: "0.1.0", device: request.device, package: request.package, data: { value: 7 } }',
      '}',
    ].join('\n')
    const installed = store.install(buildQuerySkill(slow), { executeAuthorized: true })
    const reviewFile = join(preference, 'knowledge-reviews.json')
    writeReview(reviewFile, installed)
    writeProject(root, 'DEMO-1', 'LQFP48', [{
      skillId: installed.skillId,
      version: installed.version,
      contentFingerprint: installed.contentFingerprint,
    }])
    const service = await fixture.open(root, [
      { toolCalls: [{ id: 'query-slow', name: 'knowledge_query', arguments: {
        skill: installed.skillId,
        request: { packageId: 'demo.mcu', packageVersion: '0.1.0', device: 'DEMO-1', package: 'LQFP48', action: 'demo' },
      } }] },
      { text: 'done' },
    ] as never, { env: { MCU_PREFERENCE_DIR: preference, MCU_KNOWLEDGE_REVIEWS: reviewFile } })
    await service.start()
    await service.createSession('revoke')
    const pending = service.prompt('慢查询')
    await new Promise(resolve => setTimeout(resolve, 350))
    store.setExecutionAuthorization(installed.skillId, installed.version, false)
    await pending
    expect(resultOf(service, 'query-slow')).toMatch(/revoked/u)
  })

  it('searches and reads verified sources in read-only mode', async () => {
    const root = fixture.temp()
    const preference = fixture.temp()
    const store = new KnowledgeSkillStore({ root: join(preference, 'knowledge') })
    const installed = store.install(buildSourceSkill())
    writeProject(root, 'DEMO-1', 'LQFP48', [{
      skillId: installed.skillId,
      version: installed.version,
      contentFingerprint: installed.contentFingerprint,
    }])
    const service = await fixture.open(root, [
      { toolCalls: [{ id: 'source-search', name: 'knowledge_source_search', arguments: {
        skill: installed.skillId, scope: 'manual', query: 'ADC clock',
      } }] },
      { toolCalls: [{ id: 'source-read', name: 'knowledge_source_read', arguments: {
        skill: installed.skillId, scope: 'manual', chunkId: 'c1', limit: 1000,
      } }] },
      { toolCalls: [{ id: 'source-evidence', name: 'knowledge_source_read', arguments: {
        skill: installed.skillId, evidenceRef: { source_id: 'manual', chunk_id: 'c1', section_slug: 'adc' },
      } }] },
      { text: 'done' },
    ] as never, { env: { MCU_PREFERENCE_DIR: preference } })
    await service.start()
    await service.createSession('sources')
    expect(await service.setPermissionMode('read-only')).toBe(true)
    await service.prompt('查手册原文')
    expect(resultOf(service, 'source-search')).toContain('"chunkId": "c1"')
    expect(resultOf(service, 'source-read')).toContain('ADC clock')
    expect(resultOf(service, 'source-evidence')).toContain('ADC clock')
  })

  it('verifies managed Skill references and applies document revocation to an open session', async () => {
    const root = fixture.temp()
    const preference = fixture.temp()
    const store = new KnowledgeSkillStore({ root: join(preference, 'knowledge') })
    const installed = store.install(buildSourceSkill())
    const { skillId, version, contentFingerprint } = installed
    writeProject(root, 'DEMO-1', 'LQFP48', [{ skillId, version, contentFingerprint }])
    const path = 'references/sources/originals/manual.txt'
    const service = await fixture.open(root, [
      { toolCalls: [{ id: 'approved', name: 'read_skill', arguments: { name: skillId, path } }] },
      { text: 'done' },
      { toolCalls: [{ id: 'modified', name: 'read_skill', arguments: { name: skillId, path } }] },
      { text: 'done' },
      { toolCalls: [
        { id: 'revoked-skill', name: 'read_skill', arguments: { name: skillId } },
        { id: 'revoked-search', name: 'skill_search', arguments: { query: skillId } },
        { id: 'revoked-source', name: 'knowledge_source_read', arguments: {
          skill: skillId, evidenceRef: { source_id: 'manual', chunk_id: 'c1' },
        } },
      ] },
      { text: 'done' },
    ] as never, { env: { MCU_PREFERENCE_DIR: preference } })
    await service.start()
    await service.createSession('docs')
    await service.prompt('读取已核对的文档')
    expect(resultOf(service, 'approved')).toContain('ADC clock is PCLK')
    writeFileSync(join(store.directory(installed), path), 'unverified text', 'utf8')
    await service.prompt('重新读取文档')
    expect(resultOf(service, 'modified')).toMatch(/source_tampered|changed after verification/u)
    store.setDocumentAuthorization(skillId, version, false, contentFingerprint)
    await service.prompt('撤权后搜索与读取')
    expect(resultOf(service, 'revoked-skill')).toContain('Skill unavailable')
    expect(resultOf(service, 'revoked-search')).not.toContain(skillId)
    expect(resultOf(service, 'revoked-source')).toContain('knowledge_documents_not_authorized')
    const { workspaceId, sessionId } = service.snapshot().coding!
    await expect(service.knowledge({ kind: 'source', binding: 'session', pin: { skillId, version, contentFingerprint },
      context: { workspaceId, sessionId, hostInstanceId: 'test' }, evidenceRef: { source_id: 'manual', chunk_id: 'c1' } }))
      .rejects.toThrow('knowledge_documents_not_authorized')
  })

  it('registers a session reference and removes it when the session is deleted', async () => {
    const root = fixture.temp()
    const preference = fixture.temp()
    const store = new KnowledgeSkillStore({ root: join(preference, 'knowledge') })
    const installed = store.install(buildSkill())
    writeProject(root, 'DEMO-1', 'LQFP48', [{
      skillId: installed.skillId,
      version: installed.version,
      contentFingerprint: installed.contentFingerprint,
    }])
    const service = await fixture.open(root, [{ text: 'done' }] as never, { env: { MCU_PREFERENCE_DIR: preference } })
    await service.start()
    const first = await service.createSession('reference')
    expect(first).toBeTruthy()
    const firstFile = sessionFileFor(join(root, '.mcu-desktop', 'agent'), first!)
    const references = JSON.parse(readFileSync(join(preference, 'knowledge', 'references.json'), 'utf8')) as {
      entries: { kind: string; target: string; status: string; pins: unknown[] }[]
    }
    // An explicit blank session already has a durable binding sidecar before its first message.
    expect(references.entries).toContainEqual(expect.objectContaining({
      kind: 'session', target: firstFile, status: 'confirmed',
      pins: [expect.objectContaining({ skillId: installed.skillId, version: installed.version })],
    }))
    expect(() => store.remove(installed.skillId, installed.version)).toThrow(/referenced/u)
    await service.prompt('确认会话引用')
    const confirmed = JSON.parse(readFileSync(join(preference, 'knowledge', 'references.json'), 'utf8')) as {
      entries: { kind: string; target: string; status: string }[]
    }
    expect(confirmed.entries).toContainEqual(expect.objectContaining({
      kind: 'session', target: firstFile, status: 'confirmed',
    }))

    expect(await service.createSession('second')).toBeTruthy()
    expect(await service.removeSession(first!)).toBe(true)
    const after = JSON.parse(readFileSync(join(preference, 'knowledge', 'references.json'), 'utf8')) as {
      entries: { kind: string; target: string }[]
    }
    expect(after.entries.some(entry => entry.kind === 'session' && entry.target === firstFile)).toBe(false)
  })

  it('guides read-only sessions to source tools instead of knowledge_query', async () => {
    const root = fixture.temp()
    const preference = fixture.temp()
    const store = new KnowledgeSkillStore({ root: join(preference, 'knowledge') })
    const installed = store.install(buildSkill())
    writeProject(root, 'DEMO-1', 'LQFP48', [{
      skillId: installed.skillId,
      version: installed.version,
      contentFingerprint: installed.contentFingerprint,
    }])
    const requests: unknown[] = []
    const service = await fixture.open(root, [{ text: 'done' }] as never, {
      env: { MCU_PREFERENCE_DIR: preference }, requests,
    })
    await service.start()
    await service.createSession('read-only-guidance')
    expect(await service.setPermissionMode('read-only')).toBe(true)
    await service.prompt('只读取证')
    expect(JSON.stringify(requests)).toContain('knowledge_query is unavailable')
  })

  it('does not save a session snapshot when the pending reference cannot be registered', async () => {
    const root = fixture.temp()
    const preference = fixture.temp()
    const store = new KnowledgeSkillStore({ root: join(preference, 'knowledge') })
    const installed = store.install(buildSkill())
    writeProject(root, 'DEMO-1', 'LQFP48', [{
      skillId: installed.skillId,
      version: installed.version,
      contentFingerprint: installed.contentFingerprint,
    }])
    const referencesFile = join(preference, 'knowledge', 'references.json')
    writeFileSync(referencesFile, '{broken', 'utf8')
    const service = await fixture.open(root, [{ text: 'done' }] as never, { env: { MCU_PREFERENCE_DIR: preference } })
    await service.start()
    const id = await service.createSession('blocked-reference')
    expect(id).toBeTruthy()
    expect(await service.prompt('不能登记引用')).toBe(false)
    const sessionFile = sessionFileFor(join(root, '.mcu-desktop', 'agent'), id!)
    expect(existsSync(sessionFile)).toBe(false)
    writeFileSync(referencesFile, JSON.stringify({ format: 'mcu-knowledge-references/0.1', revision: 0, entries: [] }), 'utf8')
    writeProject(root, 'DEMO-1', 'LQFP48', [])
    store.remove(installed.skillId, installed.version)
    expect(store.list()).toHaveLength(0)
  })

  it('updates knowledge_query guidance after execution authorization is revoked', async () => {
    const root = fixture.temp()
    const preference = fixture.temp()
    const store = new KnowledgeSkillStore({ root: join(preference, 'knowledge') })
    const installed = store.install(buildQuerySkill(), { executeAuthorized: true })
    const reviewFile = join(preference, 'knowledge-reviews.json')
    writeReview(reviewFile, installed)
    writeProject(root, 'DEMO-1', 'LQFP48', [{
      skillId: installed.skillId,
      version: installed.version,
      contentFingerprint: installed.contentFingerprint,
    }])
    const requests: unknown[] = []
    const service = await fixture.open(root, [{ text: 'first' }, { text: 'second' }] as never, {
      env: { MCU_PREFERENCE_DIR: preference, MCU_KNOWLEDGE_REVIEWS: reviewFile }, requests,
    })
    await service.start()
    await service.createSession('revoked-guidance')
    await service.prompt('first')
    expect(JSON.stringify(requests.at(-1))).toContain('and knowledge_query for contract facts')
    store.setExecutionAuthorization(installed.skillId, installed.version, false)
    await service.prompt('second')
    expect(JSON.stringify(requests.at(-1))).toContain('knowledge_query is unavailable')
  })

  it('accepts a first-message skill command from the newly pinned catalog', async () => {
    const root = fixture.temp()
    const preference = fixture.temp()
    const store = new KnowledgeSkillStore({ root: join(preference, 'knowledge') })
    const installed = store.install(buildSkill())
    writeProject(root, 'DEMO-1', 'LQFP48', [{
      skillId: installed.skillId,
      version: installed.version,
      contentFingerprint: installed.contentFingerprint,
    }])
    const service = await fixture.open(root, [{ text: 'done' }] as never, { env: { MCU_PREFERENCE_DIR: preference } })
    await service.start()
    await service.createSession('first-skill')
    expect(await service.prompt('/skill:kb-mcu-demo-demo')).toBe(true)
  })

  it('keeps the startup blank unbound after rejecting a missing skill command', async () => {
    const root = fixture.temp()
    const preference = fixture.temp()
    const store = new KnowledgeSkillStore({ root: join(preference, 'knowledge') })
    const installed = store.install(buildSkill())
    const lock = { skillId: installed.skillId, version: installed.version, contentFingerprint: installed.contentFingerprint }
    writeProject(root, 'PY32F072C1BT7-E', 'LQFP48', [lock])
    const requests: unknown[] = []
    const service = await fixture.open(root, [{ text: 'done' }], { env: { MCU_PREFERENCE_DIR: preference }, requests })
    await service.start()
    const id = service.snapshot().coding!.sessionId
    expect(await service.prompt('/skill:kb-mcu-demo-missing')).toBe(false)
    expect(requests).toHaveLength(0)
    expect(service.snapshot().coding?.knowledgeBinding?.status).toBe('preview')
    expect(store.references().filter(reference => reference.kind === 'session')).toEqual([])

    writeProject(root, 'PY32F072C1BU7-E', 'QFN48', [lock])
    expect(await service.prompt('Use the current hardware')).toBe(true)
    expect(customData(root, id, 'desktop.knowledge.snapshot')).toMatchObject({ packageName: 'QFN48', skills: [lock] })
  })

  it.each(['/skill:kb-mcu-demo-demo', '/kb-mcu-demo-demo'])('delivers startup submission %s with its attachment', async command => {
    const root = fixture.temp()
    const preference = fixture.temp()
    const store = new KnowledgeSkillStore({ root: join(preference, 'knowledge') })
    const installed = store.install(buildSkill())
    const requests: unknown[] = []
    const service = await fixture.open(root, [{ text: 'done' }], { env: { MCU_PREFERENCE_DIR: preference }, requests })
    await service.start()
    const id = service.snapshot().coding!.sessionId
    writeProject(root, 'PY32F072C1BU7-E', 'QFN48', [{
      skillId: installed.skillId, version: installed.version, contentFingerprint: installed.contentFingerprint,
    }])
    const receipt = await service.stageAttachment({ name: 'note.txt', data: Buffer.from('startup attachment body').toString('base64') })
    if (receipt.kind !== 'file') throw new Error('Expected a text attachment')
    const input = { requestId: 'first-skill', text: `${command} assess`, receipts: [receipt.receiptId] }
    expect(await service.submitRequest(input)).toEqual({ accepted: true })
    await expect.poll(() => service.snapshot().runState).toBe('idle')
    expect(requests).toHaveLength(1)
    expect(JSON.stringify(requests[0])).toContain('# Demo')
    expect(JSON.stringify(requests[0])).toContain('startup attachment body')
    expect(customData(root, id, 'desktop.knowledge.snapshot')).toMatchObject({ packageName: 'QFN48' })
    expect(await service.submitRequest(input)).toEqual({ accepted: true, duplicate: true })
  })

  it('allows a fresh desktop submission after reference registration is repaired', async () => {
    const root = fixture.temp()
    const preference = fixture.temp()
    const store = new KnowledgeSkillStore({ root: join(preference, 'knowledge') })
    const installed = store.install(buildSkill())
    writeProject(root, 'PY32F072C1BT7-E', 'LQFP48', [{
      skillId: installed.skillId, version: installed.version, contentFingerprint: installed.contentFingerprint,
    }])
    const referencesFile = join(preference, 'knowledge', 'references.json')
    writeFileSync(referencesFile, '{broken', 'utf8')
    const requests: unknown[] = []
    const service = await fixture.open(root, [{ text: 'done' }], { env: { MCU_PREFERENCE_DIR: preference }, requests })
    await service.start()
    const id = service.snapshot().coding!.sessionId
    expect(await service.submitRequest({ requestId: 'blocked', text: 'first' }))
      .toEqual({ accepted: false, submissionError: 'submission-unavailable' })
    expect(service.snapshot().coding?.queue?.recovery).toBeUndefined()
    expect(existsSync(sessionFileFor(join(root, '.mcu-desktop', 'agent'), id))).toBe(false)
    expect(requests).toHaveLength(0)

    writeFileSync(referencesFile, JSON.stringify({ format: 'mcu-knowledge-references/0.1', revision: 0, entries: [] }), 'utf8')
    expect(await service.submitRequest({ requestId: 'retried', text: 'retry' })).toEqual({ accepted: true })
    await expect.poll(() => requests).toHaveLength(1)
  })

  it('records an invalid lock as a snapshot error without blocking the session', async () => {
    const root = fixture.temp()
    writeFileSync(join(root, 'mcustudio.json'), JSON.stringify({
      schemaVersion: 1,
      hardware: { part: 'PY32F072C1BT7-E', packageName: 'LQFP48' },
      knowledgeSkills: {},
    }, null, 2), 'utf8')
    const service = await fixture.open(root)
    await service.start()
    const id = await service.createSession('broken')
    expect(id).toBeTruthy()
    await service.prompt('坏锁测试')
    expect(customData(root, id!, 'desktop.knowledge.snapshot')).toMatchObject({ skills: [] })
    expect(customData(root, id!, 'desktop.knowledge.snapshot-error')?.problem).toMatch(/knowledgeSkills must be an array/u)
  })
})
