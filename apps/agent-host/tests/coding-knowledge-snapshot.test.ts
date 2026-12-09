import { createHash } from 'node:crypto'
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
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
    clock,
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

function buildSkill(version = '0.1.0', vendor = 'demo', subject = 'demo'): string {
  const root = fixture.temp()
  mkdirSync(join(root, 'references'))
  const skillId = `kb-mcu-${vendor}-${subject}`
  const skill = ['---', `name: ${skillId}`, 'description: Demo MCU knowledge skill.', '---', '', '# Demo'].join('\n')
  const notes = '# Notes\n'
  writeFileSync(join(root, 'SKILL.md'), skill, 'utf8')
  writeFileSync(join(root, 'references', 'notes.md'), notes, 'utf8')
  const files = [
    { path: 'SKILL.md', sha256: sha256(skill), bytes: Buffer.byteLength(skill) },
    { path: 'references/notes.md', sha256: sha256(notes), bytes: Buffer.byteLength(notes) },
  ]
  const manifest: Record<string, unknown> = {
    format: 'mcustudio-knowledge-skill/0.1',
    skill_id: skillId,
    package_id: 'demo.mcu',
    version,
    title: 'Demo MCU',
    domain: 'mcu',
    vendor,
    subject,
    target: { kind: 'mcu-series', vendor, series: 'DEMO', parts: ['DEMO-1'] },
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
      section_slug: 'adc', section_path: '16.3.4', title: 'ADC clock', text: 'The ADC clock is PCLK divided by adcDiv.',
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

  it('uses the project lock on the first turn without writing a session snapshot', async () => {
    const root = fixture.temp()
    const preference = fixture.temp()
    const store = new KnowledgeSkillStore({ root: join(preference, 'knowledge') })
    const installed = store.install(buildSkill())
    const installedPin = { skillId: installed.skillId, version: installed.version, contentFingerprint: installed.contentFingerprint }
    writeProject(root, 'DEMO-1', 'LQFP48', [installedPin])
    const service = await fixture.open(root, undefined, { env: { MCU_PREFERENCE_DIR: preference } })
    await service.start()
    const id = await service.createSession('project-lock')
    expect(id).toBeTruthy()
    expect(await service.prompt('使用工程锁')).toBe(true)
    expect(service.snapshot().coding?.knowledgeBinding).toMatchObject({
      status: 'snapshot',
      part: 'DEMO-1',
      packageName: 'LQFP48',
      skills: [installedPin],
    })
    expect(customData(root, id!, 'desktop.knowledge.snapshot')).toBeUndefined()
  })

  it('accepts a conversation with a missing pinned version and reports the knowledge gap', async () => {
    const root = fixture.temp()
    const preference = fixture.temp()
    const store = new KnowledgeSkillStore({ root: join(preference, 'knowledge') })
    const installed = store.install(buildSkill())
    writeProject(root, 'DEMO-1', 'LQFP48', [{ skillId: installed.skillId, version: '0.0.1', contentFingerprint: installed.contentFingerprint }])
    const service = await fixture.open(root, undefined, { env: { MCU_PREFERENCE_DIR: preference } })
    await service.start()
    expect(await service.createSession('stale-knowledge')).toBeTruthy()
    expect(await service.prompt('hi')).toBe(true)
    expect(service.snapshot().coding?.knowledgeBinding).toMatchObject({
      status: 'snapshot',
      problem: expect.stringContaining('0.0.1'),
    })
    expect(service.snapshot().coding?.queue?.recovery).toBeUndefined()
  })

  it('adopts a changed project lock on the next turn', async () => {
    const root = fixture.temp()
    const preference = fixture.temp()
    const store = new KnowledgeSkillStore({ root: join(preference, 'knowledge') })
    const first = store.install(buildSkill())
    const second = store.install(buildSkill('0.2.0'))
    const firstPin = { skillId: first.skillId, version: first.version, contentFingerprint: first.contentFingerprint }
    const secondPin = { skillId: second.skillId, version: second.version, contentFingerprint: second.contentFingerprint }
    writeProject(root, 'DEMO-1', 'LQFP48', [firstPin])
    const requests: unknown[] = []
    const service = await fixture.open(root, undefined, { env: { MCU_PREFERENCE_DIR: preference }, requests })
    await service.start()
    const id = await service.createSession('shared-version')
    expect(await service.prompt('第一轮')).toBe(true)
    writeProject(root, 'DEMO-1', 'LQFP64', [secondPin])
    expect(await service.prompt('第二轮')).toBe(true)
    expect(service.snapshot().coding?.knowledgeBinding).toMatchObject({
      status: 'snapshot',
      part: 'DEMO-1',
      packageName: 'LQFP64',
      skills: [secondPin],
    })
    const request = JSON.stringify(requests.at(-1))
    expect(request).toContain('device=DEMO-1; package=LQFP64')
    expect(request).toContain('from `mcustudio.json` `hardware`')
    expect(request).toContain('`projectCreation` records the original selection')
    expect(request).toContain('reread the live file or inspect the actual build target')
    expect(customData(root, id!, 'desktop.knowledge.snapshot')).toBeUndefined()
  })

  it('adopts a project lock that appears after an empty first turn', async () => {
    const root = fixture.temp()
    const preference = fixture.temp()
    const store = new KnowledgeSkillStore({ root: join(preference, 'knowledge') })
    const service = await fixture.open(root, undefined, { env: { MCU_PREFERENCE_DIR: preference } })
    await service.start()
    await service.createSession('empty-then-locked')
    expect(await service.prompt('没有知识包')).toBe(true)
    expect(service.snapshot().coding?.knowledgeBinding).toMatchObject({ status: 'snapshot', skills: [] })
    const installed = store.install(buildSkill())
    const installedPin = { skillId: installed.skillId, version: installed.version, contentFingerprint: installed.contentFingerprint }
    writeProject(root, 'DEMO-1', 'LQFP48', [installedPin])
    expect(await service.prompt('现在有知识包')).toBe(true)
    expect(service.snapshot().coding?.knowledgeBinding).toMatchObject({
      status: 'snapshot',
      part: 'DEMO-1',
      packageName: 'LQFP48',
      skills: [installedPin],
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

  it('restores the project skill catalog after a restart', async () => {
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

  it('reopens a saved session after its locked knowledge package is uninstalled', async () => {
    const root = fixture.temp()
    const preference = fixture.temp()
    const store = new KnowledgeSkillStore({ root: join(preference, 'knowledge') })
    const installed = store.install(buildSkill())
    const installedPin = {
      skillId: installed.skillId,
      version: installed.version,
      contentFingerprint: installed.contentFingerprint,
    }
    writeProject(root, 'DEMO-1', 'LQFP48', [installedPin])
    const first = await fixture.open(root, undefined, { env: { MCU_PREFERENCE_DIR: preference } })
    await first.start()
    const id = await first.createSession('uninstalled knowledge')
    expect(id).toBeTruthy()
    await first.prompt('写入知识快照')
    await first.dispose()

    const referencesFile = join(preference, 'knowledge', 'references.json')
    const references = JSON.parse(readFileSync(referencesFile, 'utf8')) as {
      entries: { kind: string; target: string }[]
    }
    for (const entry of references.entries.filter(item => item.kind === 'project')) store.removeReference(entry.target, 'project')
    expect(() => store.remove(installedPin.skillId, installedPin.version)).not.toThrow()

    const reopened = await fixture.open(root, undefined, { env: { MCU_PREFERENCE_DIR: preference }, sessionId: id! })
    await reopened.start()
    expect(reopened.snapshot().session.status).toBe('ready')
    expect(reopened.snapshot().coding?.knowledgeBinding).toMatchObject({
      skills: [installedPin], problem: expect.stringContaining(installedPin.skillId),
    })
  })

  it('offers source reads without a query tool for a sources-only package', async () => {
    const root = fixture.temp()
    const preference = fixture.temp()
    const store = new KnowledgeSkillStore({ root: join(preference, 'knowledge') })
    const sources = store.install(buildSourceSkill())
    writeProject(root, 'DEMO-1', 'LQFP48', [sources])
    const requests: unknown[] = []
    const service = await fixture.open(root, [
      { toolCalls: [{ id: 'source-skill', name: 'read_skill', arguments: { name: sources.skillId } }] },
      { text: 'done' },
    ], { env: { MCU_PREFERENCE_DIR: preference }, requests })
    await service.start()
    await service.prompt('读取已绑定资料')
    expect(resultOf(service, 'source-skill')).toContain('# Demo')
    expect(JSON.stringify(requests[0])).not.toContain('"name":"knowledge_query"')
    expect(JSON.stringify(requests[0])).toContain('No pinned package provides a query script')
    const { workspaceId, sessionId } = service.snapshot().coding!
    await expect(service.knowledge({ kind: 'preview', context: { workspaceId, sessionId, hostInstanceId: 'test' },
      pin: sources, request: { action: 'demo' } })).rejects.toThrow(/knowledge_query_not_supported/u)
  })

  it('offers queries only for the package with a query script in a mixed binding', async () => {
    const root = fixture.temp()
    const preference = fixture.temp()
    const store = new KnowledgeSkillStore({ root: join(preference, 'knowledge') })
    const query = store.install(buildQuerySkill())
    const sources = store.install(buildSkill('0.1.0', 'demo', 'sources'))
    writeProject(root, 'DEMO-1', 'LQFP48', [query, sources])
    const request = { packageId: 'demo.mcu', packageVersion: '0.1.0', device: 'DEMO-1', package: 'LQFP48', action: 'demo' }
    const requests: unknown[] = []
    const service = await fixture.open(root, [
      { toolCalls: [{ id: 'query-sources', name: 'knowledge_query', arguments: { skill: sources.skillId, request } }] },
      { toolCalls: [{ id: 'query-backed', name: 'knowledge_query', arguments: { skill: query.skillId, request } }] },
      { text: 'done' },
    ], { env: { MCU_PREFERENCE_DIR: preference }, requests })
    await service.start()
    await service.prompt('查询已绑定知识')
    expect(JSON.stringify(requests[0])).toContain(`Query-enabled packages: ${query.skillId}@${query.version}`)
    expect(JSON.stringify(requests[0])).toContain(`Sources-only packages: ${sources.skillId}@${sources.version}`)
    expect(resultOf(service, 'query-sources')).toContain(`knowledge_query_not_supported: ${sources.skillId}@${sources.version}`)
    expect(resultOf(service, 'query-backed')).toContain('"value": 7')
  })

  it('executes knowledge_query for a pinned skill without a separate authorization or review', async () => {
    const root = fixture.temp()
    const preference = fixture.temp()
    const store = new KnowledgeSkillStore({ root: join(preference, 'knowledge') })
    const installed = store.install(buildQuerySkill())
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
    ] as never, { env: { MCU_PREFERENCE_DIR: preference } })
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
    })`))
    const pin = { skillId: installed.skillId, version: installed.version, contentFingerprint: installed.contentFingerprint }
    const target = { part: 'DEMO-1', packageName: 'LQFP48' }
    const clock = { format: 'mcu-clock-config/1', ...target, values: { HSI_SRC: 8_000_000 } }
    writeProject(root, target.part, target.packageName, [pin], clock)
    const request = { packageId: 'demo.mcu', packageVersion: '0.1.0', device: target.part, package: target.packageName, action: 'rcc' }
    const service = await fixture.open(root, [
      { toolCalls: [{ id: 'project-clock', name: 'knowledge_query', arguments: { skill: installed.skillId, request } }] },
      { text: 'done' },
    ] as never, { env: { MCU_PREFERENCE_DIR: preference } })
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
    const installed = store.install(buildQuerySkill())
    const pin = { skillId: installed.skillId, version: installed.version, contentFingerprint: installed.contentFingerprint }
    writeProject(root, 'DEMO-1', 'LQFP48', [pin])
    const service = await fixture.open(root, [], { env: { MCU_PREFERENCE_DIR: preference } })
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
    await expect(service.knowledge({ ...request, context: { ...context, sessionId: 'old' } })).rejects.toThrow(/context/u)
  })

  it('rejects knowledge_query when the request target differs from the snapshot', async () => {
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
      { toolCalls: [{ id: 'query-target', name: 'knowledge_query', arguments: {
        skill: installed.skillId,
        request: { packageId: 'demo.mcu', packageVersion: '0.1.0', device: 'OTHER', package: 'LQFP48', action: 'demo' },
      } }] },
      { text: 'done' },
    ] as never, { env: { MCU_PREFERENCE_DIR: preference } })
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
    const installed = store.install(buildQuerySkill(query))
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
    ] as never, { env: { MCU_PREFERENCE_DIR: preference } })
    await service.start()
    await service.createSession('receipt')
    await service.prompt('回执身份查询')
    expect(resultOf(service, 'query-receipt')).toMatch(/receipt_invalid/u)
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
    const mount = `knowledge://${installed.skillId}`
    const sdk = `${mount}/sdk/PY32F072E_Firmware_V1.1.2/Drivers/adc.c`
    writeFileSync(join(root, 'local.txt'), 'workspace file', 'utf8')
    const requests: unknown[] = []
    const service = await fixture.open(root, [
      { toolCalls: [{ id: 'source-search', name: 'search_files', arguments: {
        path: `${mount}/manual`, pattern: 'ADC clock',
      } }] },
      { toolCalls: [{ id: 'source-read', name: 'read_file', arguments: {
        path: `${mount}/manual/c1.md`,
      } }] },
      { toolCalls: [{ id: 'source-find', name: 'find_files', arguments: {
        path: `${mount}/sdk`, pattern: '**/*.c',
      } }] },
      { toolCalls: [{ id: 'source-sdk', name: 'read_file', arguments: { path: sdk, offset: 2, limit: 1 } }] },
      { toolCalls: [{ id: 'source-sdk-search', name: 'search_files', arguments: {
        path: sdk, glob: '*.c', pattern: 'ADC clock', ignoreCase: false,
      } }] },
      { toolCalls: [{ id: 'source-other-chunk', name: 'search_files', arguments: {
        path: `${mount}/manual/c2.md`, pattern: 'ADC clock',
      } }] },
      { toolCalls: [{ id: 'source-bad-path', name: 'read_file', arguments: {
        path: `${mount}/sdk/../SKILL.md`,
      } }] },
      { toolCalls: [{ id: 'source-unbound', name: 'find_files', arguments: {
        path: 'knowledge://kb-mcu-other-other/sdk', pattern: '*.c',
      } }] },
      { toolCalls: [{ id: 'workspace-read', name: 'read_file', arguments: { path: 'local.txt' } }] },
      { text: 'done' },
    ] as never, { env: { MCU_PREFERENCE_DIR: preference }, requests })
    await service.start()
    await service.createSession('sources')
    expect(await service.setPermissionMode('read-only')).toBe(true)
    await service.prompt('查手册原文')
    expect(resultOf(service, 'source-search')).toContain(`${mount}/manual/c1.md:1`)
    expect(resultOf(service, 'source-read')).toContain('16.3.4 ADC clock')
    expect(resultOf(service, 'source-read')).toContain('1: The ADC clock is PCLK divided by adcDiv.')
    expect(resultOf(service, 'source-find')).toContain(sdk)
    expect(resultOf(service, 'source-sdk')).toContain('2:   /* ADC clock from PCLK */')
    expect(resultOf(service, 'source-sdk')).toContain('offset=3')
    expect(resultOf(service, 'source-sdk-search')).toContain(`${sdk}:2`)
    expect(resultOf(service, 'source-other-chunk')).toContain('No matches')
    expect(resultOf(service, 'source-bad-path')).toContain('Invalid knowledge path')
    expect(resultOf(service, 'source-unbound')).toContain('not in this session')
    expect(resultOf(service, 'workspace-read')).toContain('workspace file')
    expect(JSON.stringify(requests)).not.toMatch(/"name":"knowledge_source_(search|read)"/u)
  })

  it('writes an intact SDK file from the active knowledge snapshot through write_file', async () => {
    const root = fixture.temp()
    const preference = fixture.temp()
    const store = new KnowledgeSkillStore({ root: join(preference, 'knowledge') })
    const installed = store.install(buildSourceSkill())
    const { skillId, version, contentFingerprint } = installed
    writeProject(root, 'DEMO-1', 'LQFP48', [{ skillId, version, contentFingerprint }])
    const base = `knowledge://${skillId}`
    const sdk = 'sdk/PY32F072E_Firmware_V1.1.2/Drivers/adc.c'
    const original = join(store.directory(installed), 'references', 'sources', sdk)
    const service = await fixture.open(root, [
      { toolCalls: [
        { id: 'manual-copy', name: 'write_file', arguments: { path: 'manual.txt', sourcePath: `${base}/manual/c1.md` } },
        { id: 'outside-copy', name: 'write_file', arguments: { path: 'invalid.c', sourcePath: `${base}/sdk/../SKILL.md` } },
        { id: 'unbound-copy', name: 'write_file', arguments: { path: 'unbound.c', sourcePath: `knowledge://kb-mcu-unbound/${sdk}` } },
        { id: 'both-inputs', name: 'write_file', arguments: { path: 'ambiguous.c', content: 'replacement', sourcePath: `${base}/${sdk}` } },
        { id: 'sdk-copy', name: 'write_file', arguments: { path: 'Drivers/adc.c', sourcePath: `${base}/${sdk}` } },
      ] },
      { text: 'done' },
      { toolCalls: [{ id: 'changed-sdk-copy', name: 'write_file', arguments: { path: 'Drivers/adc.c', sourcePath: `${base}/${sdk}` } }] },
      { text: 'done' },
    ] as never, { env: { MCU_PREFERENCE_DIR: preference } })
    await service.start()
    await service.createSession('SDK copy')
    await service.prompt('接入 ADC 驱动')
    const expected = readFileSync(original)
    expect(resultOf(service, 'sdk-copy')).toContain('wrote Drivers/adc.c')
    expect(readFileSync(join(root, 'Drivers', 'adc.c'))).toEqual(expected)
    expect(resultOf(service, 'manual-copy')).toContain('SDK')
    expect(resultOf(service, 'outside-copy')).toContain('Invalid knowledge path')
    expect(resultOf(service, 'unbound-copy')).toContain('not in this session')
    expect(resultOf(service, 'both-inputs')).toContain('exactly one')
    writeFileSync(original, 'changed SDK bytes')
    await service.prompt('重新复制驱动')
    expect(resultOf(service, 'changed-sdk-copy')).toMatch(/changed after verification|tampered/u)
    expect(readFileSync(join(root, 'Drivers', 'adc.c'))).toEqual(expected)
  })

  it('verifies managed Skill references and rejects content changed after verification', async () => {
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
    ] as never, { env: { MCU_PREFERENCE_DIR: preference } })
    await service.start()
    await service.createSession('docs')
    await service.prompt('读取已核对的文档')
    expect(resultOf(service, 'approved')).toContain('ADC clock is PCLK')
    writeFileSync(join(store.directory(installed), path), 'unverified text', 'utf8')
    await service.prompt('重新读取文档')
    expect(resultOf(service, 'modified')).toMatch(/source_tampered|changed after verification/u)
  })

  it('queues a skill command for the catalog captured by the next turn', async () => {
    const root = fixture.temp()
    const preference = fixture.temp()
    const store = new KnowledgeSkillStore({ root: join(preference, 'knowledge') })
    const first = store.install(buildSkill())
    const second = store.install(buildSkill('0.2.0', 'other', 'demo'))
    const firstPin = { skillId: first.skillId, version: first.version, contentFingerprint: first.contentFingerprint }
    const secondPin = { skillId: second.skillId, version: second.version, contentFingerprint: second.contentFingerprint }
    writeProject(root, 'DEMO-1', 'LQFP48', [firstPin])
    let release!: () => void
    const gate = new Promise<void>(resolve => { release = resolve })
    const requests: unknown[] = []
    const service = await fixture.open(root, [
      { text: 'first', waitBeforeFinish: gate },
      { text: 'second' },
    ] as never, { env: { MCU_PREFERENCE_DIR: preference }, requests })
    await service.start()
    await service.createSession('queued-skill-lock')
    expect(await service.submitRequest({ requestId: 'running', text: '开始' })).toMatchObject({ accepted: true })
    try {
      await expect.poll(() => requests).toHaveLength(1)
      writeProject(root, 'DEMO-1', 'LQFP48', [secondPin])
      expect(await service.submitRequest({
        requestId: 'queued-skill', text: `/skill:${second.skillId}`, delivery: 'queue',
      })).toMatchObject({ accepted: true })
      expect(service.snapshot().coding?.queue?.items).toEqual([expect.objectContaining({ requestId: 'queued-skill' })])
    } finally { release() }
    await expect.poll(() => requests).toHaveLength(2)
    await expect.poll(() => service.activeTasks()).toHaveLength(0)
    expect(JSON.stringify(requests[1])).toContain('# Demo')
    expect(service.snapshot().coding?.messages.some(row => row.requestId === 'queued-skill')).toBe(true)
  })

  it('withdraws query tools when the project lock becomes empty', async () => {
    const root = fixture.temp()
    const preference = fixture.temp()
    const store = new KnowledgeSkillStore({ root: join(preference, 'knowledge') })
    const installed = store.install(buildQuerySkill())
    const installedPin = { skillId: installed.skillId, version: installed.version, contentFingerprint: installed.contentFingerprint }
    writeProject(root, 'DEMO-1', 'LQFP48', [installedPin])
    const request = {
      packageId: 'demo.mcu', packageVersion: '0.1.0', device: 'DEMO-1', package: 'LQFP48', action: 'demo',
    }
    const service = await fixture.open(root, [
      { toolCalls: [{ id: 'locked-query', name: 'knowledge_query', arguments: { skill: installed.skillId, request } }] },
      { text: 'locked' },
      { toolCalls: [{ id: 'unlocked-query', name: 'knowledge_query', arguments: { skill: installed.skillId, request } }] },
      { text: 'unlocked' },
    ] as never, { env: { MCU_PREFERENCE_DIR: preference } })
    await service.start()
    await service.createSession('unlock')
    expect(await service.prompt('先使用锁定版本')).toBe(true)
    expect(resultOf(service, 'locked-query')).toContain('"value": 7')

    writeProject(root, 'DEMO-1', 'LQFP48', [])
    expect(await service.prompt('解除锁定后不再使用旧版本')).toBe(true)
    expect(resultOf(service, 'unlocked-query')).not.toContain('"value": 7')
    expect(service.snapshot().coding?.knowledgeBinding).toMatchObject({ status: 'snapshot', skills: [] })
  })

  it('withdraws old query tools when the project lock becomes invalid', async () => {
    const root = fixture.temp()
    const preference = fixture.temp()
    const store = new KnowledgeSkillStore({ root: join(preference, 'knowledge') })
    const installed = store.install(buildQuerySkill())
    const installedPin = { skillId: installed.skillId, version: installed.version, contentFingerprint: installed.contentFingerprint }
    writeProject(root, 'DEMO-1', 'LQFP48', [installedPin])
    const request = {
      packageId: 'demo.mcu', packageVersion: '0.1.0', device: 'DEMO-1', package: 'LQFP48', action: 'demo',
    }
    const service = await fixture.open(root, [
      { toolCalls: [{ id: 'valid-query', name: 'knowledge_query', arguments: { skill: installed.skillId, request } }] },
      { text: 'valid' },
      { toolCalls: [{ id: 'invalid-query', name: 'knowledge_query', arguments: { skill: installed.skillId, request } }] },
      { text: 'invalid' },
    ] as never, { env: { MCU_PREFERENCE_DIR: preference } })
    await service.start()
    await service.createSession('invalid-lock')
    expect(await service.prompt('先使用有效锁定')).toBe(true)
    expect(resultOf(service, 'valid-query')).toContain('"value": 7')

    writeFileSync(join(root, 'mcustudio.json'), JSON.stringify({
      schemaVersion: 1,
      hardware: { part: 'DEMO-1', packageName: 'LQFP48' },
      knowledgeSkills: {},
    }, null, 2), 'utf8')
    expect(await service.prompt('无效锁不再使用旧版本')).toBe(true)
    expect(resultOf(service, 'invalid-query')).not.toContain('"value": 7')
    expect(service.snapshot().coding?.knowledgeBinding).toMatchObject({
      status: 'snapshot', skills: [], problem: expect.stringContaining('knowledgeSkills'),
    })
  })

  it('does not pick up a clock added after the turn captured its knowledge inputs', async () => {
    const root = fixture.temp()
    const preference = fixture.temp()
    const store = new KnowledgeSkillStore({ root: join(preference, 'knowledge') })
    const installed = store.install(buildQuerySkill(`exports.query = (_root, request) => ({
      status: 'ok', packageId: request.packageId, packageVersion: request.packageVersion,
      device: request.device, package: request.package, data: { clock: request.clock },
    })`))
    const pin = { skillId: installed.skillId, version: installed.version, contentFingerprint: installed.contentFingerprint }
    writeProject(root, 'DEMO-1', 'LQFP48', [pin])
    const request = { packageId: 'demo.mcu', packageVersion: '0.1.0', device: 'DEMO-1', package: 'LQFP48', action: 'rcc' }
    const config = {
      schemaVersion: 1,
      hardware: { part: 'DEMO-1', packageName: 'LQFP48' },
      knowledgeSkills: [pin],
      clock: { format: 'mcu-clock-config/1', part: 'DEMO-1', packageName: 'LQFP48', values: { HSI_SRC: 16_000_000 } },
    }
    const service = await fixture.open(root, [
      { toolCalls: [{ id: 'write-clock', name: 'write_file', arguments: { path: 'mcustudio.json', content: JSON.stringify(config, null, 2) } }] },
      { toolCalls: [{ id: 'clock-query', name: 'knowledge_query', arguments: { skill: installed.skillId, request } }] },
      { text: 'done' },
    ] as never, { env: { MCU_PREFERENCE_DIR: preference } })
    await service.start()
    await service.createSession('turn-clock')
    expect(await service.prompt('轮内新增时钟配置')).toBe(true)
    expect(resultOf(service, 'write-clock')).toContain('wrote mcustudio.json')
    expect(resultOf(service, 'clock-query')).not.toContain('HSI_SRC')
  })

  it('keeps background jobs alive when the project lock switches versions', async () => {
    const root = fixture.temp()
    const preference = fixture.temp()
    const store = new KnowledgeSkillStore({ root: join(preference, 'knowledge') })
    const first = store.install(buildSkill())
    const second = store.install(buildSkill('0.2.0'))
    const firstPin = { skillId: first.skillId, version: first.version, contentFingerprint: first.contentFingerprint }
    const secondPin = { skillId: second.skillId, version: second.version, contentFingerprint: second.contentFingerprint }
    writeProject(root, 'DEMO-1', 'LQFP48', [firstPin])
    writeFileSync(join(root, 'idle.cjs'), 'setInterval(() => undefined, 1000)\n', 'utf8')
    const service = await fixture.open(root, [
      { toolCalls: [{ id: 'start-job', name: 'exec_command', arguments: { command: 'node', args: ['idle.cjs'], run_in_background: true } }] },
      { text: 'started' },
      { toolCalls: [{ id: 'jobs-after-switch', name: 'job_list', arguments: {} }] },
      { text: 'done' },
    ] as never, { env: { MCU_PREFERENCE_DIR: preference } })
    await service.start()
    await service.createSession('jobs')
    expect(await service.setPermissionMode('danger-full-access')).toBe(true)
    expect(await service.prompt('启动后台任务')).toBe(true)
    const started = resultOf(service, 'start-job')
    const jobId = JSON.parse(started)?.jobId as string | undefined
    expect(jobId).toBeTruthy()

    writeProject(root, 'DEMO-1', 'LQFP48', [secondPin])
    expect(await service.prompt('切换知识版本')).toBe(true)
    expect(resultOf(service, 'jobs-after-switch')).toContain(jobId!)
  })

  it('delivers a new session message when a pinned package is missing and restores it after reinstall', async () => {
    const root = fixture.temp()
    const preference = fixture.temp()
    const store = new KnowledgeSkillStore({ root: join(preference, 'knowledge') })
    const source = buildSkill()
    const installed = store.install(source)
    const installedPin = { skillId: installed.skillId, version: installed.version, contentFingerprint: installed.contentFingerprint }
    const missingPin = { skillId: 'kb-mcu-missing-demo', version: '0.1.0', contentFingerprint: `sha256:${'b'.repeat(64)}` }
    writeProject(root, 'DEMO-1', 'LQFP48', [installedPin, missingPin])
    const requests: unknown[] = []
    const service = await fixture.open(root, [{ text: 'done' }, { text: 'missing' }, { text: 'restored' }], {
      env: { MCU_PREFERENCE_DIR: preference }, requests,
    })
    await service.start()
    await service.createSession('missing-knowledge')
    const input = { requestId: 'missing-pin', text: '第二个知识包缺失' }
    expect(await service.submitRequest(input)).toEqual({ accepted: true })
    await expect.poll(() => service.snapshot().runState).toBe('idle')
    expect(await service.submitRequest(input)).toEqual({ accepted: true, duplicate: true })
    expect(requests).toHaveLength(1)
    expect(JSON.stringify(requests[0])).toContain('Pinned knowledge skills: kb-mcu-demo-demo@0.1.0.')
    expect(service.snapshot().coding?.knowledgeBinding).toMatchObject({
      skills: [installedPin, missingPin], problem: expect.stringContaining(missingPin.skillId),
    })

    const referencesFile = join(preference, 'knowledge', 'references.json')
    const references = JSON.parse(readFileSync(referencesFile, 'utf8')) as {
      entries: { kind: string; target: string }[]
    }
    for (const entry of references.entries.filter(item => item.kind === 'project')) store.removeReference(entry.target, 'project')
    expect(() => store.remove(installedPin.skillId, installedPin.version)).not.toThrow()
    expect(await service.prompt('两个知识包均缺失')).toBe(true)
    expect(JSON.stringify(requests[1])).not.toContain('Pinned knowledge skills:')
    expect(service.snapshot().coding?.knowledgeBinding?.problem).toContain(installedPin.skillId)

    store.install(source)
    expect(await service.prompt('恢复第一个知识包')).toBe(true)
    expect(JSON.stringify(requests[2])).toContain('Pinned knowledge skills: kb-mcu-demo-demo@0.1.0.')
    expect(service.snapshot().coding?.knowledgeBinding?.problem).toContain(missingPin.skillId)
    expect(service.snapshot().coding?.knowledgeBinding?.problem).not.toContain(installedPin.skillId)
  })

  it('reads legacy session snapshot evidence without using it for new turns', async () => {
    const root = fixture.temp()
    const preference = fixture.temp()
    const store = new KnowledgeSkillStore({ root: join(preference, 'knowledge') })
    const installed = store.install(buildSourceSkill())
    const installedPin = { skillId: installed.skillId, version: installed.version, contentFingerprint: installed.contentFingerprint }
    writeProject(root, 'DEMO-1', 'LQFP48', [])
    const service = await fixture.open(root, [{ text: 'done' }] as never, { env: { MCU_PREFERENCE_DIR: preference } })
    await service.start()
    const id = await service.createSession('legacy-snapshot')
    expect(id).toBeTruthy()
    await service.prompt('创建旧会话')
    const sessionFile = sessionFileFor(join(root, '.mcu-desktop', 'agent'), id!)
    appendFileSync(sessionFile, `${JSON.stringify({
      type: 'custom',
      customType: 'desktop.knowledge.snapshot',
      data: {
        format: 'mcu-knowledge-snapshot/0.1',
        capturedAt: new Date().toISOString(),
        part: 'DEMO-1',
        packageName: 'LQFP48',
        targets: [],
        skills: [installedPin],
      },
      id: 'legacy-snapshot',
      parentId: null,
      timestamp: new Date().toISOString(),
    })}\n`)
    await service.dispose()

    const reopened = await fixture.open(root, [{ text: 'done' }] as never, { env: { MCU_PREFERENCE_DIR: preference }, sessionId: id! })
    await reopened.start()
    expect(await reopened.prompt('继续会话')).toBe(true)
    const coding = reopened.snapshot().coding!
    expect(coding.knowledgeBinding).toMatchObject({ status: 'snapshot', skills: [] })
    await expect(reopened.knowledge({
      kind: 'source',
      binding: 'session',
      pin: installedPin,
      context: { workspaceId: coding.workspaceId, sessionId: coding.sessionId, hostInstanceId: 'test' },
      evidenceRef: { source_id: 'manual', chunk_id: 'c1' },
    })).resolves.toMatchObject({
      kind: 'source',
      pin: installedPin,
      text: expect.stringContaining('ADC clock'),
    })
  })

  it('registers only the project reference for a knowledge lock', async () => {
    const root = fixture.temp()
    const preference = fixture.temp()
    const store = new KnowledgeSkillStore({ root: join(preference, 'knowledge') })
    const installed = store.install(buildSkill())
    writeProject(root, 'DEMO-1', 'LQFP48', [{
      skillId: installed.skillId,
      version: installed.version,
      contentFingerprint: installed.contentFingerprint,
    }])
    const service = await fixture.open(root, [{ text: 'done' }, { text: 'done again' }] as never,
      { env: { MCU_PREFERENCE_DIR: preference } })
    await service.start()
    const first = await service.createSession('reference')
    expect(first).toBeTruthy()
    await service.prompt('使用工程引用')
    const references = JSON.parse(readFileSync(join(preference, 'knowledge', 'references.json'), 'utf8')) as {
      entries: { kind: string; target: string; status: string; pins: unknown[] }[]
    }
    expect(references.entries.some(entry => entry.kind === 'session')).toBe(false)
    expect(references.entries).toContainEqual(expect.objectContaining({
      kind: 'project', status: 'confirmed',
      pins: [expect.objectContaining({ skillId: installed.skillId, version: installed.version })],
    }))
    expect(() => store.remove(installed.skillId, installed.version)).toThrow(/referenced/u)
    expect(await service.createSession('second')).toBeTruthy()
    expect(await service.removeSession(first!)).toBe(true)
    const after = JSON.parse(readFileSync(join(preference, 'knowledge', 'references.json'), 'utf8')) as {
      entries: { kind: string; target: string }[]
    }
    expect(after.entries.some(entry => entry.kind === 'session')).toBe(false)
  })

  it('guides read-only sessions to source tools instead of knowledge_query', async () => {
    const root = fixture.temp()
    const preference = fixture.temp()
    const store = new KnowledgeSkillStore({ root: join(preference, 'knowledge') })
    const installed = store.install(buildQuerySkill())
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
    expect(JSON.stringify(requests[0])).not.toContain('"name":"knowledge_query"')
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
    expect(service.snapshot().coding?.knowledgeBinding).toMatchObject({ packageName: 'QFN48', skills: [lock] })
    expect(customData(root, id, 'desktop.knowledge.snapshot')).toBeUndefined()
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
    expect(service.snapshot().coding?.knowledgeBinding).toMatchObject({ packageName: 'QFN48' })
    expect(customData(root, id, 'desktop.knowledge.snapshot')).toBeUndefined()
    expect(await service.submitRequest(input)).toEqual({ accepted: true, duplicate: true })
  })

  it('does not write a session snapshot when the project lock is invalid and does not block the session', async () => {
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
    expect(await service.prompt('坏锁测试')).toBe(true)
    expect(service.snapshot().coding?.knowledgeBinding).toMatchObject({ status: 'snapshot', skills: [] })
    expect(customData(root, id!, 'desktop.knowledge.snapshot')).toBeUndefined()
    expect(customData(root, id!, 'desktop.knowledge.snapshot-error')).toBeUndefined()
  })
})
