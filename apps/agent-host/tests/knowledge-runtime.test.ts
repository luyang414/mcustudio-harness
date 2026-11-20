import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import {
  KnowledgeRuntime,
  readKnowledgeSettings,
  type KnowledgeHistoryRecord,
  type RequestArguments,
} from '../src/knowledge/index.ts'
import { catalogFixture, designFixture, knowledgeEnv } from './knowledge-fixture.ts'

/**
 * 真实固定入口 + 真实设计原型包：验证四种操作的进程边界、协议封装、上下文生命周期、
 * 分页、跨会话与历史重放。Pi 与会话层在 coding-knowledge 中覆盖。
 */
const design = designFixture()
const skip = design.available ? false : design.reason
const roots: string[] = []

function temp(): string {
  const root = mkdtempSync(join(tmpdir(), 'kb-runtime-'))
  roots.push(root)
  return root
}

afterAll(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
})

interface Harness {
  readonly runtime: KnowledgeRuntime
  readonly root: string
  readonly fixture: ReturnType<typeof catalogFixture>
  readonly sessionId: { value: string }
}

function harness(extraEnv: NodeJS.ProcessEnv = {}, options: { readonly verifiedRoutes?: boolean } = {}): Harness {
  const root = temp()
  const fixture = catalogFixture(root, options)
  // 用户级宿主目录必须在工作区外（与 Main 注入的 userData 一致）。
  const preferences = mkdtempSync(join(tmpdir(), 'kb-runtime-prefs-'))
  roots.push(preferences)
  mkdirSync(preferences, { recursive: true })
  const env = knowledgeEnv(root, { MCU_PREFERENCE_DIR: preferences, MCU_KNOWLEDGE_CATALOG: fixture.catalogFile, ...extraEnv })
  const settings = readKnowledgeSettings(root, env)
  if (settings === undefined) throw new Error('knowledge settings were not enabled')
  const sessionId = { value: 'session-a' }
  const runtime = new KnowledgeRuntime({
    workspaceRoot: root,
    workspaceId: 'workspace-test',
    settings,
    sessionId: () => sessionId.value,
    turnId: () => 'turn-1',
  })
  return { runtime, root, fixture, sessionId }
}

async function openContext(h: Harness, profile?: string): Promise<string> {
  const receipt = await h.runtime.invoke({
    operation: 'context',
    source: 'catalog',
    target: h.fixture.contextTarget,
    hardware_ref: h.fixture.release.package,
    ...(profile === undefined ? {} : { assessment_profile: profile }),
  })
  return (receipt.data as { context_ref: string }).context_ref
}

describe.skipIf(skip)('知识 Host 模块（真实固定入口子进程）', () => {
  it('context 建立目录模式绑定并返回固定版本、目标与执行档案', async () => {
    const h = harness()
    const receipt = await h.runtime.invoke({
      operation: 'context', source: 'catalog', target: h.fixture.contextTarget, hardware_ref: h.fixture.release.package,
    })
    const data = receipt.data as Record<string, unknown>
    expect(data['context_ref']).toMatch(/^ctx_[a-f0-9]{32}$/u)
    expect(data['source']).toBe('catalog')
    expect(data['assessment_profile']).toBe('hardware_config')
    expect(data['target']).toMatchObject(h.fixture.contextTarget)
    expect(data['release']).toMatchObject({ id: h.fixture.release.id, package: h.fixture.release.package })
    expect((data['execution_profile'] as Record<string, unknown>)['engine_version']).toBeTypeOf('string')
    expect(data).not.toHaveProperty('project_revision')
  })

  it('同会话重复建立上下文复用同一句柄（热路径）', async () => {
    const h = harness()
    const first = await openContext(h)
    const second = await openContext(h)
    expect(second).toBe(first)
  })

  it('目录登记基础快照变化后不复用旧句柄，旧句柄按 context_stale 拒绝', async () => {
    const h = harness()
    const first = await openContext(h)
    const clock = await h.runtime.invoke({ operation: 'facts', context_ref: first, instance_ref: 'puya:usart1', section: 'clocks' })
    expect(JSON.stringify(clock.data)).toContain('8000000')

    const catalog = JSON.parse(readFileSync(h.fixture.catalogFile, 'utf8')) as { packages: { base: Record<string, unknown> }[] }
    delete catalog.packages[0]!.base['clock_inputs']
    writeFileSync(h.fixture.catalogFile, `${JSON.stringify(catalog, null, 2)}\n`, 'utf8')

    const second = await openContext(h)
    expect(second).not.toBe(first)
    const clocks = await h.runtime.invoke({ operation: 'facts', context_ref: second, instance_ref: 'puya:usart1', section: 'clocks' })
    expect(clocks.data).toMatchObject({ status: 'unknown', reason: 'clock_path_incomplete' })
    await expect(h.runtime.invoke({ operation: 'facts', context_ref: first, instance_ref: 'puya:usart1', section: 'clocks' }))
      .rejects.toMatchObject({ code: 'context_stale' })
  })

  it('facts 返回 USART1 的 LQFP64 引脚 42/43 与 8 MHz 工作时钟，并只能回查已发出的证据', async () => {
    const h = harness()
    const contextRef = await openContext(h)
    const pins = await h.runtime.invoke({ operation: 'facts', context_ref: contextRef, instance_ref: 'puya:usart1', section: 'pins' })
    const pinsData = pins.data as { projection: Record<string, unknown>; evidence_refs: { kind: string; ref: string }[]; status: string }
    expect(['known', 'unknown']).toContain(pinsData.status)
    const pinsText = JSON.stringify(pinsData.projection)
    expect(pinsText).toContain('"pad_bonds"')
    expect(pinsText).toContain('42')
    expect(pinsText).toContain('43')
    expect(pinsData.evidence_refs.length).toBeGreaterThan(0)

    const clocks = await h.runtime.invoke({ operation: 'facts', context_ref: contextRef, instance_ref: 'puya:usart1', section: 'clocks' })
    expect(JSON.stringify(clocks.data)).toContain('8000000')

    const knowledgeRef = pinsData.evidence_refs.find(ref => ref.kind === 'knowledge')
    expect(knowledgeRef).toBeDefined()
    const evidence = await h.runtime.invoke({ operation: 'evidence', context_ref: contextRef, evidence_ref: knowledgeRef! })
    const evidenceData = evidence.data as Record<string, unknown>
    expect(evidenceData['context_ref']).toBe(contextRef)
    expect(evidenceData['locator']).toBeTypeOf('string')
    expect(['available', 'missing']).toContain(evidenceData['original_status'])

    await expect(h.runtime.invoke({ operation: 'evidence', context_ref: contextRef, evidence_ref: { kind: 'project', ref: 'fixture:never-issued' } }))
      .rejects.toMatchObject({ code: 'evidence_out_of_scope' })
  })

  it('assess 用 8 MHz 时钟与 7000 ppm 容差得到 BRR 69，并保留内层结论', async () => {
    const h = harness({}, { verifiedRoutes: true })
    const contextRef = await openContext(h)
    const receipt = await h.runtime.invoke({
      operation: 'assess',
      context_ref: contextRef,
      instance_ref: 'puya:usart1',
      assessment_profile: 'hardware_config',
      assessment_scope: 'package',
      proposal: h.fixture.proposal as RequestArguments['proposal'],
    })
    const data = receipt.data as { result: Record<string, unknown>; snapshot_ref: { id: string }; execution_profile: Record<string, unknown> }
    expect(['known', 'unknown']).toContain(String(data.result['status']))
    expect(JSON.stringify(data.result)).toContain('69')
    expect(data.snapshot_ref.id).toMatch(/^snap:/u)
    expect(data.execution_profile['engine_version']).toBeTypeOf('string')
  })

  it('两个配置提议得到不同 snapshot_ref，同一上下文可复用', async () => {
    const h = harness()
    const contextRef = await openContext(h)
    const proposal = (baud: number): RequestArguments => ({
      operation: 'assess', context_ref: contextRef, instance_ref: 'puya:usart1',
      assessment_profile: 'hardware_config', assessment_scope: 'package',
      proposal: { ...h.fixture.proposal, baud_rate_bps: baud },
    })
    const first = await h.runtime.invoke(proposal(115200))
    const second = await h.runtime.invoke(proposal(9600))
    const firstRef = (first.data as { snapshot_ref: { id: string } }).snapshot_ref.id
    const secondRef = (second.data as { snapshot_ref: { id: string } }).snapshot_ref.id
    expect(firstRef).not.toBe(secondRef)
    expect((first.data as { context_ref: string }).context_ref).toBe(contextRef)
    expect((second.data as { context_ref: string }).context_ref).toBe(contextRef)
  })

  it('分页游标绑定上下文与页大小，过期/错绑游标被拒绝', async () => {
    const h = harness()
    const contextRef = await openContext(h)
    const first = await h.runtime.invoke({ operation: 'facts', context_ref: contextRef, instance_ref: 'puya:usart1', section: 'pins', limit: 1 })
    const firstData = first.data as { next_cursor?: string; projection: Record<string, unknown> }
    expect(firstData.next_cursor).toMatch(/^page_[a-f0-9]{32}$/u)
    const second = await h.runtime.invoke({ operation: 'facts', context_ref: contextRef, instance_ref: 'puya:usart1', section: 'pins', cursor: firstData.next_cursor })
    expect(JSON.stringify((second.data as { projection: unknown }).projection)).not.toBe(JSON.stringify(firstData.projection))

    await expect(h.runtime.invoke({ operation: 'facts', context_ref: contextRef, instance_ref: 'puya:usart1', section: 'pins', cursor: firstData.next_cursor, limit: 2 }))
      .rejects.toMatchObject({ code: 'cursor_invalid' })

    await expect(h.runtime.invoke({ operation: 'facts', context_ref: contextRef, instance_ref: 'puya:usart1', section: 'pins', cursor: `page_${'0'.repeat(32)}` }))
      .rejects.toMatchObject({ code: 'cursor_invalid' })

    // 过期分页：原上下文失效后，新上下文不认识旧游标。
    h.runtime.invalidateSession('session-a', 'context replaced')
    const otherRef = await openContext(h)
    expect(otherRef).not.toBe(contextRef)
    await expect(h.runtime.invoke({ operation: 'facts', context_ref: otherRef, instance_ref: 'puya:usart1', section: 'pins', cursor: firstData.next_cursor }))
      .rejects.toMatchObject({ code: 'cursor_invalid' })
  })

  it('跨会话句柄返回 context_unavailable，失效句柄返回 context_stale', async () => {
    const h = harness()
    const contextRef = await openContext(h)
    h.sessionId.value = 'session-b'
    await expect(h.runtime.invoke({ operation: 'facts', context_ref: contextRef, instance_ref: 'puya:usart1', section: 'pins' }))
      .rejects.toMatchObject({ code: 'context_unavailable' })
    h.sessionId.value = 'session-a'
    const ownContext = await openContext(h)
    h.runtime.invalidateSession('session-a', 'turn cancelled')
    await expect(h.runtime.invoke({ operation: 'facts', context_ref: ownContext, instance_ref: 'puya:usart1', section: 'pins' }))
      .rejects.toMatchObject({ code: 'context_stale' })
  })

  it('跨实例句柄不可用：另一个 Host 实例不认识本实例记录的上下文', async () => {
    const h = harness()
    const contextRef = await openContext(h)
    const otherPrefs = mkdtempSync(join(tmpdir(), 'kb-runtime-prefs-'))
    roots.push(otherPrefs)
    const settings = readKnowledgeSettings(h.root, knowledgeEnv(h.root, { MCU_PREFERENCE_DIR: otherPrefs, MCU_KNOWLEDGE_CATALOG: h.fixture.catalogFile }))
    if (settings === undefined) throw new Error('settings missing')
    const other = new KnowledgeRuntime({
      workspaceRoot: h.root,
      workspaceId: 'workspace-other',
      settings,
      sessionId: () => 'session-a',
      turnId: () => 'turn-1',
    })
    await expect(other.invoke({ operation: 'facts', context_ref: contextRef, instance_ref: 'puya:usart1', section: 'pins' }))
      .rejects.toMatchObject({ code: 'context_unavailable' })
  })

  it('协议面拒绝额外字段、越界页大小与伪造资产引用', async () => {
    const h = harness()
    const contextRef = await openContext(h)
    await expect(h.runtime.invoke({ operation: 'facts', context_ref: contextRef, instance_ref: 'puya:usart1', section: 'pins', path: 'C:/secrets' }))
      .rejects.toMatchObject({ code: 'invalid_request' })
    await expect(h.runtime.invoke({ operation: 'facts', context_ref: contextRef, instance_ref: 'puya:usart1', section: 'pins', limit: 65 }))
      .rejects.toMatchObject({ code: 'invalid_request' })
    await expect(h.runtime.invoke({
      operation: 'context', source: 'catalog', target: h.fixture.contextTarget,
      hardware_ref: { ...h.fixture.release.package, content_fingerprint: `sha256:${'0'.repeat(64)}` },
    })).rejects.toMatchObject({ code: 'catalog_target_unavailable' })
    await expect(h.runtime.invoke({ operation: 'context', source: 'project' }))
      .rejects.toMatchObject({ code: 'project_unbound' })
  })

  it('历史保存原回执并可重放核对；执行环境或资产不一致时如实报告', async () => {
    const h = harness()
    const contextRef = await openContext(h)
    await h.runtime.invoke({ operation: 'facts', context_ref: contextRef, instance_ref: 'puya:usart1', section: 'pins' })
    const records = h.runtime.history('session-a')
    const published = records.filter((record: KnowledgeHistoryRecord) => record.outcome === 'published' && record.operation === 'facts')
    expect(published.length).toBe(1)
    const record = published[0]!
    expect(record.receipt?.data?.['context_ref']).toBe(contextRef)
    expect(record.assets[0]?.kind).toBe('hardware')
    expect(record.host.cursors).toEqual({})

    const replay = await h.runtime.replay(record)
    expect(replay.status).toBe('matched')

    const tampered: KnowledgeHistoryRecord = { ...record, execution_profile: { ...record.execution_profile, engine_version: '0.0.0-tampered' } }
    expect((await h.runtime.replay(tampered)).status).toBe('execution_profile_unavailable')

    const missing: KnowledgeHistoryRecord = {
      ...record,
      assets: [{ ...record.assets[0]!, ref: { ...record.assets[0]!.ref, content_fingerprint: `sha256:${'1'.repeat(64)}` } }],
    }
    expect((await h.runtime.replay(missing)).status).toBe('asset_unavailable')
  })

  it('随包清单把分发指纹追加到执行档案，历史重放按完整档案核对', async () => {
    const manifest = join(temp(), 'manifest.json')
    const runtimeFingerprint = `sha256:${'1'.repeat(64)}`
    writeFileSync(manifest, JSON.stringify({
      format: 'mcu-desktop-knowledge-resources/0.1',
      id: 'mcu-kb-managed-runtime',
      version: '1',
      fingerprints: { distribution: `sha256:${'2'.repeat(64)}`, runtime: runtimeFingerprint },
    }), 'utf8')
    const h = harness({ MCU_KNOWLEDGE_MANIFEST: manifest })
    const contextRef = await openContext(h)
    await h.runtime.invoke({ operation: 'facts', context_ref: contextRef, instance_ref: 'puya:usart1', section: 'pins' })
    const record = h.runtime.history('session-a').find(entry => entry.operation === 'facts' && entry.outcome === 'published')
    expect(record).toBeDefined()
    // 入口回执本身不带宿主追加字段；历史档案同时覆盖运行时与依赖发行清单。
    expect(record!.execution_profile?.['distribution']).toEqual({
      id: 'mcu-kb-managed-runtime',
      version: '1',
      content_fingerprint: runtimeFingerprint,
    })
    expect(record!.execution_profile?.['engine_version']).toBeTypeOf('string')
    expect((await h.runtime.replay(record!)).status).toBe('matched')

    const tampered: KnowledgeHistoryRecord = {
      ...record!,
      execution_profile: {
        ...record!.execution_profile,
        distribution: { id: 'mcu-kb-managed-runtime', version: '1', content_fingerprint: `sha256:${'3'.repeat(64)}` },
      },
    }
    expect((await h.runtime.replay(tampered)).status).toBe('execution_profile_unavailable')
  })

  it('工具定义只暴露 RequestArguments，执行失败以知识错误文本返回', async () => {
    const h = harness()
    const tool = h.runtime.tool()
    expect(tool.name).toBe('mcu_knowledge')
    const parameters = tool.parameters as { properties: Record<string, unknown>; additionalProperties: boolean }
    expect(parameters.additionalProperties).toBe(false)
    expect(Object.keys(parameters.properties)).not.toContain('path')
    const execute = tool.execute as unknown as (id: string, params: unknown, signal?: AbortSignal) => Promise<unknown>
    await expect(execute('call-1', { operation: 'facts', context_ref: `ctx_${'a'.repeat(32)}`, instance_ref: 'puya:usart1', section: 'pins' }, undefined))
      .rejects.toThrow(/context_unavailable|mcu_knowledge failed/u)
  })
})

// 防止 `designFixture()` 未使用告警：失败时给出跳过原因。
void design
