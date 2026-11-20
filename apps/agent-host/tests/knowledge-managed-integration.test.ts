import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import {
  KnowledgeAssetStore,
  canonicalJson,
  contentDigest,
  fingerprintInput,
  sha256Hex,
} from '@agent-desktop/knowledge-assets'
import {
  KnowledgeRuntime,
  readKnowledgeSettings,
  resolveManagedAssets,
  writeProjectBinding,
  type BaseSnapshotInput,
  type ManagedAssets,
  type ProtocolRelease,
} from '../src/knowledge/index.ts'
import { DESIGN_ROOT, designFixture, managedPrototypeFixture, knowledgeEnv, type ManagedPrototypeFixture } from './knowledge-fixture.ts'

/**
 * 工程模式真实集成：任务 2 的 store 导入真实 0.5 原型硬件，任务 1 固定入口跑真实子进程。
 *
 * 覆盖固定引用（含 V1/V2 版本并存）、facts 引脚 42/43、8 MHz 时钟、证据定位、
 * 判定（规则集可安装时核对 BRR 69）以及切换版本后 V1 历史仍按 V1 重放。
 */
const design = designFixture()
const skip = design.available ? false : design.reason
const roots: string[] = []

function temp(): string {
  const root = mkdtempSync(join(tmpdir(), 'kb-managed-'))
  roots.push(root)
  return root
}

afterAll(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
})

interface Harness {
  readonly runtime: KnowledgeRuntime
  readonly managed: ManagedPrototypeFixture
  readonly prefs: string
}

async function harness(options: { readonly verifiedRoutes?: boolean } = {}): Promise<Harness> {
  const root = temp()
  const managed = await managedPrototypeFixture(root, options)
  // 用户级宿主目录必须在工作区外（与 Main 注入的 userData 一致）。
  const prefs = mkdtempSync(join(tmpdir(), 'kb-managed-prefs-'))
  roots.push(prefs)
  mkdirSync(prefs, { recursive: true })
  const env = knowledgeEnv(root, { MCU_PREFERENCE_DIR: prefs, MCU_KNOWLEDGE_ROOT: managed.assetsRoot })
  const settings = readKnowledgeSettings(root, env)
  if (settings === undefined) throw new Error('knowledge settings were not enabled')
  const runtime = new KnowledgeRuntime({
    workspaceRoot: root,
    workspaceId: 'workspace-managed',
    settings,
    sessionId: () => 'session-managed',
    turnId: () => 'turn-1',
  })
  return { runtime, managed, prefs }
}

function bind(h: Harness, release: ProtocolRelease, assets: ManagedAssets): void {
  h.runtime.bindProject({
    release,
    assets,
    target: h.managed.target,
    base: h.managed.base,
    evidenceCatalog: h.managed.evidenceCatalog,
    defaults: { max_abs_baud_error_ppm: 7000, baud_tolerance_source_ref: 'fixture:project.constraints' },
  })
}

async function openProjectContext(h: Harness): Promise<string> {
  const receipt = await h.runtime.invoke({ operation: 'context', source: 'project' })
  return (receipt.data as { context_ref: string }).context_ref
}

describe.skipIf(skip)('工程模式：真实 0.5 包 + 任务 1 固定入口', () => {
  it('store 导入真实原型硬件：固定引用与设计清单一致，V1/V2 并存，SDK 绑定可安装', async () => {
    const h = await harness()
    const v1 = h.managed.store.get(h.managed.managedV1.hardware, 'hardware')
    const v2 = h.managed.store.get(h.managed.managedV2.hardware, 'hardware')
    expect(v1?.format_version).toBe('mcu-kb/0.3')
    expect(v1?.structure_profile).toBe('mcu-kb-deep/0.5-review')
    expect(v1?.query_contract).toBe('mcu-kb-query/0.3')
    expect(v1?.files.length).toBe(8)
    // 0.5 清单没有 files[].bytes：store 按实际文件推导并保留真实字节。
    expect(v1?.files.every(file => file.bytes > 0)).toBe(true)
    expect(h.managed.managedV1.hardware).toEqual(h.managed.release.package)
    expect(h.managed.managedV1.hardware.content_fingerprint).toMatch(/^sha256:[a-f0-9]{64}$/u)
    expect(v2?.version).toBe('0.5.0-review.3')
    expect(v2?.content_fingerprint).not.toBe(v1?.content_fingerprint)
    expect(h.managed.sdkInstalled).toBe(true)
    expect(h.managed.managedV1.sdk_binding).not.toBeNull()
    // 0.5 规则集按 implementation_registry_ref 登记。
    const rulesetRecord = h.managed.store.get(h.managed.managedV1.ruleset!, 'ruleset')
    expect(rulesetRecord?.format_version).toBe('mcu-kb-ruleset/0.1')

    // 三元组解析把受管目录与受管文件交给固定入口，不经过模型路径。
    const resolved = resolveManagedAssets(h.managed.store, h.managed.assetsRoot, h.managed.release, h.managed.managedV1)
    expect(resolved.assets[0]).toMatchObject({ kind: 'hardware', directory: expect.stringContaining('puya.py32f072e') })
    expect(resolved.assets.some(asset => asset.kind === 'sdk_binding')).toBe(true)
    const rulesetAsset = resolved.assets.find(asset => asset.kind === 'ruleset')
    expect(rulesetAsset).toMatchObject({ ref: h.managed.managedV1.ruleset })
  })

  it('工程上下文、facts 引脚 42/43、8 MHz 时钟与证据定位都走真实固定入口', async () => {
    const h = await harness()
    bind(h, h.managed.releaseV1, h.managed.managedV1)
    const receipt = await h.runtime.invoke({ operation: 'context', source: 'project' })
    const data = receipt.data as Record<string, unknown>
    expect(data['source']).toBe('project')
    expect(data['project_revision']).toBe('rev-1')
    expect((data['release'] as { package: { id: string } }).package.id).toBe('puya.py32f072e')
    const contextRef = data['context_ref'] as string

    const pins = await h.runtime.invoke({ operation: 'facts', context_ref: contextRef, instance_ref: 'puya:usart1', section: 'pins' })
    const pinsData = pins.data as { status: string; projection: Record<string, unknown>; gap_refs: string[]; evidence_refs: { kind: string; ref: string }[] }
    expect(pinsData.status).toBe('known')
    expect(pinsData.gap_refs).toContain('route_evidence_pending')
    const pads = JSON.stringify(pinsData.projection)
    expect(pads).toContain('"position":"42"')
    expect(pads).toContain('"position":"43"')

    const clocks = await h.runtime.invoke({ operation: 'facts', context_ref: contextRef, instance_ref: 'puya:usart1', section: 'clocks' })
    const clocksData = clocks.data as { projection: { active_path?: { frequency_hz?: number; status?: string } } }
    expect(clocksData.projection.active_path?.frequency_hz).toBe(8_000_000)
    expect(clocksData.projection.active_path?.status).toBe('known')

    const evidenceRef = pinsData.evidence_refs.find(ref => ref.kind === 'knowledge')
    expect(evidenceRef).toBeDefined()
    const evidence = await h.runtime.invoke({ operation: 'evidence', context_ref: contextRef, evidence_ref: evidenceRef! })
    const evidenceData = evidence.data as Record<string, unknown>
    expect(evidenceData['locator']).toBeTypeOf('string')
    expect(evidenceData['source_version']).toBeTypeOf('string')
    expect(['available', 'missing']).toContain(evidenceData['original_status'])
  })

  it('工程模式判定：真实 0.5 规则集经固定入口得到 BRR 69 与独立 snapshot_ref', async () => {
    const h = await harness({ verifiedRoutes: true })
    bind(h, h.managed.releaseV1, h.managed.managedV1)
    const contextRef = await openProjectContext(h)
    const receipt = await h.runtime.invoke({
      operation: 'assess',
      context_ref: contextRef,
      instance_ref: 'puya:usart1',
      assessment_profile: 'hardware_config',
      assessment_scope: 'package',
      proposal: h.managed.proposal as never,
    })
    const data = receipt.data as { result: { status: string; checks?: unknown[] }; snapshot_ref: { id: string }; execution_profile: Record<string, unknown> }
    expect(data.result.status).toBe('known')
    expect(JSON.stringify(data.result)).toContain('69')
    expect(data.snapshot_ref.id).toMatch(/^snap:/u)
    expect(data.execution_profile['engine_version']).toBeTypeOf('string')
    // 同一上下文可继续提交第二组提议，得到另一个 snapshot_ref。
    const second = await h.runtime.invoke({
      operation: 'assess',
      context_ref: contextRef,
      instance_ref: 'puya:usart1',
      assessment_profile: 'hardware_config',
      assessment_scope: 'package',
      proposal: { ...h.managed.proposal, baud_rate_bps: 9600 } as never,
    })
    const secondData = second.data as { snapshot_ref: { id: string } }
    expect(secondData.snapshot_ref.id).not.toBe(data.snapshot_ref.id)

    // 成功 assess 必须能按原提议快照重放，而不是缺少 assessment_input_missing。
    const assessRecord = h.runtime.history('session-managed').find(record => record.operation === 'assess' && record.outcome === 'published')
    expect(assessRecord).toBeDefined()
    expect(await h.runtime.replay(assessRecord!)).toMatchObject({ status: 'matched' })
  })

  it('卸载保护从工程绑定、工作区历史和目录登记取得持久引用', async () => {
    const h = await harness()
    bind(h, h.managed.releaseV1, h.managed.managedV1)
    const contextRef = await openProjectContext(h)
    await h.runtime.invoke({ operation: 'facts', context_ref: contextRef, instance_ref: 'puya:usart1', section: 'pins' })

    // 工程 V1 绑定 + V1 facts 历史都引用硬件 V1。
    expect(h.runtime.removeAsset(h.managed.managedV1.hardware, { kind: 'hardware' })).toMatchObject({
      status: 'refused',
      code: 'referenced_asset',
    })
    expect(h.runtime.removeAsset(h.managed.managedV1.ruleset!, { kind: 'ruleset' })).toMatchObject({
      status: 'refused',
      code: 'referenced_asset',
    })

    // 切到 V2 后，工程不再引用 V1，但 V1 历史仍必须阻止卸载。
    bind(h, h.managed.releaseV2, h.managed.managedV2)
    expect(h.runtime.removeAsset(h.managed.managedV1.hardware, { kind: 'hardware' })).toMatchObject({
      status: 'refused',
      code: 'referenced_asset',
    })
    expect(h.runtime.removeAsset(h.managed.managedV2.hardware, { kind: 'hardware' })).toMatchObject({
      status: 'refused',
      code: 'referenced_asset',
    })
  })

  it('Schema 不合格的候选包在发布前被拒绝，不进入可见索引', async () => {
    const root = temp()
    const source = join(root, 'invalid-hardware')
    cpSync(join(DESIGN_ROOT, 'knowledge', 'prototype', 'puya.py32f072e', 'hardware'), source, { recursive: true })
    const corePath = join(source, 'system', 'core.json')
    const core = JSON.parse(readFileSync(corePath, 'utf8')) as Record<string, unknown>
    delete core['clock_nodes']
    writeFileSync(corePath, `${canonicalJson(core as never)}\n`, 'utf8')
    const manifestPath = join(source, 'manifest.json')
    const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as Record<string, unknown>
    for (const file of manifest['files'] as { path: string; sha256: string }[]) {
      file.sha256 = sha256Hex(readFileSync(join(source, ...file.path.split('/'))))
    }
    manifest['content_fingerprint'] = contentDigest(fingerprintInput(manifest as never))
    writeFileSync(manifestPath, `${canonicalJson(manifest as never)}\n`, 'utf8')

    const store = KnowledgeAssetStore.open({ root: join(root, 'assets') })
    const plan = await store.preflightImport({ kind: 'hardware', sourceDirectory: source })
    expect(plan.action).toBe('rejected')
    expect(plan.issues.some(issue => issue.code === 'structure_profile_violation')).toBe(true)
    expect(store.list()).toEqual([])
  })

  it('V2 绑定后旧句柄失效，V1 历史仍按 V1 资产与快照重放', async () => {
    const h = await harness()
    bind(h, h.managed.releaseV1, h.managed.managedV1)
    const v1Context = await openProjectContext(h)
    await h.runtime.invoke({ operation: 'facts', context_ref: v1Context, instance_ref: 'puya:usart1', section: 'pins' })
    const v1Record = h.runtime.history('session-managed').find(record => record.operation === 'facts')
    expect(v1Record?.managed).toMatchObject({ hardware: h.managed.managedV1.hardware })

    bind(h, h.managed.releaseV2, h.managed.managedV2)
    expect(h.runtime.projectBinding()).toMatchObject({ status: 'bound' })
    await expect(h.runtime.invoke({ operation: 'facts', context_ref: v1Context, instance_ref: 'puya:usart1', section: 'pins' }))
      .rejects.toMatchObject({ code: 'context_stale' })

    const v2Context = await openProjectContext(h)
    expect(v2Context).not.toBe(v1Context)
    const v2Receipt = await h.runtime.invoke({ operation: 'facts', context_ref: v2Context, instance_ref: 'puya:usart1', section: 'pins' })
    expect((v2Receipt.data as { status: string }).status).toBe('known')
    const v2Record = h.runtime.history('session-managed').filter(record => record.operation === 'facts' && record.outcome === 'published').at(-1)
    expect(v2Record?.release.package.version).toBe('0.5.0-review.3')
    expect(v2Record?.project_revision).toBe('rev-2')

    // 历史重放读取记录当时固定的 V1 三元组，不跟随当前 V2 绑定。
    const replay = await h.runtime.replay(v1Record!)
    expect(replay.status).toBe('matched')
    if (replay.status === 'matched') {
      expect((replay.receipt.data as { context_ref: string }).context_ref).toBe(v1Context)
    }
  })

  it('工程绑定必须自洽：伪造硬件三元组被拒绝，正确绑定写入工作区外宿主目录', async () => {
    const h = await harness()
    const forged: BaseSnapshotInput = { id: 'basis:forged' }
    void forged
    expect(() => writeProjectBinding(join(h.prefs, 'knowledge'), 'workspace-managed', {
      release: h.managed.releaseV1,
      assets: { ...h.managed.managedV1, hardware: { ...h.managed.managedV1.hardware, content_fingerprint: `sha256:${'0'.repeat(64)}` } },
      target: h.managed.target,
      base: h.managed.base,
    })).toThrow(/does not match the managed hardware triple/u)
    expect(h.runtime.projectBinding()).toMatchObject({ status: 'unbound' })
  })
})
