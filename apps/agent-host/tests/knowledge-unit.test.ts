import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import {
  KnowledgeContexts,
  KnowledgeError,
  adapterErrorCode,
  anchoredExecutionProfile,
  baseSnapshotOfInput,
  appendRecord,
  parseProtocolRelease,
  parseRequestArguments,
  readKnowledgeSettings,
  readCatalog,
  readProjectBinding,
  readRecords,
  readWorkspaceReferences,
  runLocalQuery,
  verifyAdapterReceipt,
  KnowledgeRuntime,
  writeProjectBinding,
  type AdapterReceipt,
  type KnowledgeHistoryRecord,
  type ProtocolRelease,
} from '../src/knowledge/index.ts'
import { pythonFixture } from './knowledge-fixture.ts'

/** 无 Pi、无设计仓依赖的 Host 层单元测试：协议面、绑定持久化、上下文注册表与进程边界。 */
const python = pythonFixture()
const roots: string[] = []

function temp(): string {
  const root = mkdtempSync(join(tmpdir(), 'kb-unit-'))
  roots.push(root)
  return root
}

afterAll(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
})

const hardware = { id: 'puya.demo', version: '1.0.0', content_fingerprint: `sha256:${'a'.repeat(64)}` }
const ruleset = { id: 'demo-ruleset', version: '1.0.0', content_fingerprint: `sha256:${'b'.repeat(64)}` }
const sdkBinding = { id: 'demo-sdk-binding', version: '1.0.0', content_fingerprint: `sha256:${'c'.repeat(64)}` }
const release: ProtocolRelease = {
  id: 'release:puya.demo:1.0.0',
  package: hardware,
  format_version: 'mcu-kb/0.3',
  structure_profile: 'mcu-kb-deep/0.5-review',
  query_contract: 'mcu-kb-query/0.3',
  ruleset_ref: ruleset,
  sdk_binding_ref: sdkBinding,
  sdk_ref: { id: 'demo-sdk', version: '1.0.0', content_fingerprint: `sha256-tree:${'d'.repeat(64)}` },
}
const target = { vendor: 'puya', family: 'DEMO', part: 'DEMO001', package_definition_id: 'DEMO001:LQFP64', instance: 'instance:usart1' }

describe('模型面参数校验（RequestArguments）', () => {
  it('keeps an explicit DMA assignment check on the resources branch', () => {
    const request = { operation: 'facts', context_ref: `ctx_${'a'.repeat(32)}`, instance_ref: 'puya:usart2',
      section: 'resources', dma_assignment: { direction: 'rx', channel: 'DMA1_Channel2', declared_occupied: true } }
    expect(parseRequestArguments(request)).toEqual(request)
    expect(parseRequestArguments({ ...request, include_evidence: true })).toEqual({ ...request, include_evidence: true })
    expect(() => parseRequestArguments({ ...request, include_evidence: 'true' })).toThrow(/include_evidence/u)
    expect(() => parseRequestArguments({ ...request, section: 'clocks' })).toThrow(/dma_assignment/u)
    expect(() => parseRequestArguments({ ...request, dma_assignment: { ...request.dma_assignment, declared_occupied: false } })).toThrow(/declared_occupied/u)
    expect(() => parseRequestArguments({ ...request, dma_assignment: { ...request.dma_assignment, owner: 'adc' } })).toThrow(/dma_assignment/u)
  })

  it('只接受契约分支字段，未知字段在启动子进程前被拒绝', () => {
    expect(() => parseRequestArguments({ operation: 'facts', context_ref: `ctx_${'a'.repeat(32)}`, instance_ref: 'puya:usart1', section: 'pins', package: 'C:/x' }))
      .toThrow(/unknown fields/u)
    expect(() => parseRequestArguments({ operation: 'context', source: 'project', target: { ...target } }))
      .toThrow(/must not carry target/u)
    expect(() => parseRequestArguments({ operation: 'context', source: 'catalog' }))
      .toThrow(/requires target and hardware_ref/u)
    expect(() => parseRequestArguments({ operation: 'evidence', context_ref: 'not-a-handle', evidence_ref: { kind: 'knowledge', ref: 'x' } }))
      .toThrow(/context_ref/u)
    expect(() => parseRequestArguments({ operation: 'facts', context_ref: `ctx_${'a'.repeat(32)}`, instance_ref: 'x', section: 'pins', limit: 65 }))
      .toThrow(/limit must be/u)
    expect(() => parseRequestArguments({ operation: 'assess', context_ref: `ctx_${'a'.repeat(32)}`, instance_ref: 'x', assessment_profile: 'hardware_config', assessment_scope: 'package', proposal: [] }))
      .toThrow(/proposal must be an object/u)
  })

  it('通过校验后规范化：目录目标不含 instance，游标与页大小保持原值', () => {
    const parsed = parseRequestArguments({
      operation: 'context', source: 'catalog',
      target: { vendor: 'puya', family: 'DEMO', part: 'DEMO001', package_definition_id: 'DEMO001:LQFP64' },
      hardware_ref: hardware,
    })
    expect(parsed.target).toEqual({ vendor: 'puya', family: 'DEMO', part: 'DEMO001', package_definition_id: 'DEMO001:LQFP64' })
    const facts = parseRequestArguments({ operation: 'facts', context_ref: `ctx_${'a'.repeat(32)}`, instance_ref: 'puya:usart1', section: 'clocks', limit: 8, cursor: `page_${'b'.repeat(32)}` })
    expect(facts).toMatchObject({ section: 'clocks', limit: 8, cursor: `page_${'b'.repeat(32)}` })
  })

  it('知识错误映射保留协议分类，未知码按退出码降级', () => {
    expect(adapterErrorCode('context_stale', 2)).toBe('context_stale')
    expect(adapterErrorCode('package_corrupt', 3)).toBe('package_corrupt')
    expect(adapterErrorCode('new_unknown_code', 2)).toBe('invalid_request')
    expect(adapterErrorCode(undefined, 3)).toBe('query_failed')
    expect(new KnowledgeError('project_unbound', 'x').toolMessage).toContain('mcu_knowledge failed (project_unbound)')
  })

  it('回执核对：契约、request_id、操作与上下文必须与调用一致', () => {
    const base: AdapterReceipt = { contract: 'mcu-kb-local-query/0.1', request_id: 'req-1', operation: 'facts', data: { context_ref: `ctx_${'a'.repeat(32)}` } }
    expect(() => verifyAdapterReceipt(base, { requestId: 'req-1', operation: 'facts', contextRef: `ctx_${'a'.repeat(32)}` })).not.toThrow()
    expect(() => verifyAdapterReceipt(base, { requestId: 'req-2', operation: 'facts', contextRef: undefined })).toThrow(/request_id/u)
    expect(() => verifyAdapterReceipt({ ...base, operation: 'evidence' }, { requestId: 'req-1', operation: 'facts', contextRef: undefined })).toThrow(/operation/u)
    expect(() => verifyAdapterReceipt(base, { requestId: 'req-1', operation: 'facts', contextRef: `ctx_${'b'.repeat(32)}` })).toThrow(/context_ref/u)
    expect(() => verifyAdapterReceipt({ contract: 'other', request_id: 'req-1' }, { requestId: 'req-1', operation: 'facts', contextRef: undefined })).toThrow(/contract/u)
  })
})

describe('工程绑定与目录登记', () => {
  it('keeps the revision when rebinding the same base with a computed fingerprint', () => {
    const hostRoot = temp()
    const base = { id: 'basis:a', clock_inputs: { frequency: 8_000_000 } }
    const input = { release, assets: { hardware, ruleset, sdk_binding: sdkBinding }, target, base }
    const current = writeProjectBinding(hostRoot, 'workspace-a', input)
    const fingerprinted = baseSnapshotOfInput(base)
    expect(writeProjectBinding(hostRoot, 'workspace-a', { ...input, base: fingerprinted }).revision).toBe(1)
    writeFileSync(join(hostRoot, 'projects', 'workspace-a.json'), JSON.stringify({ ...current, base: fingerprinted }))
    expect(writeProjectBinding(hostRoot, 'workspace-a', input).revision).toBe(1)
    expect(readProjectBinding(hostRoot, 'workspace-a')).toMatchObject({ status: 'bound', binding: { base, revision: 1 } })
  })

  it('保存后可读，相同事实不递增修订，切换 release 递增修订', () => {
    const hostRoot = temp()
    const first = writeProjectBinding(hostRoot, 'workspace-a', { release, assets: { hardware, ruleset, sdk_binding: sdkBinding }, target, base: { id: 'basis:a' } })
    expect(first.revision).toBe(1)
    const again = writeProjectBinding(hostRoot, 'workspace-a', { release, assets: { hardware, ruleset, sdk_binding: sdkBinding }, target, base: { id: 'basis:a' } })
    expect(again.revision).toBe(1)
    const moved = writeProjectBinding(hostRoot, 'workspace-a', {
      release: { ...release, id: 'release:puya.demo:2.0.0', package: { ...hardware, version: '2.0.0', content_fingerprint: `sha256:${'e'.repeat(64)}` } },
      assets: { hardware: { ...hardware, version: '2.0.0', content_fingerprint: `sha256:${'e'.repeat(64)}` }, ruleset, sdk_binding: sdkBinding },
      target,
      base: { id: 'basis:a' },
    })
    expect(moved.revision).toBe(2)
    const read = readProjectBinding(hostRoot, 'workspace-a')
    expect(read.status).toBe('bound')
    if (read.status === 'bound') expect(read.binding.revision).toBe(2)
  })

  it('历史工程没有绑定文件时返回 unbound，损坏文件返回 invalid 而不是猜测', () => {
    const hostRoot = temp()
    expect(readProjectBinding(hostRoot, 'workspace-a').status).toBe('unbound')
    mkdirSync(join(hostRoot, 'projects'), { recursive: true })
    writeFileSync(join(hostRoot, 'projects', 'workspace-a.json'), '{not json', 'utf8')
    const broken = readProjectBinding(hostRoot, 'workspace-a')
    expect(broken.status).toBe('invalid')
    writeFileSync(join(hostRoot, 'projects', 'workspace-a.json'), JSON.stringify({ format: 'mcu-desktop-knowledge-binding/0.1', revision: 1 }), 'utf8')
    expect(readProjectBinding(hostRoot, 'workspace-a').status).toBe('invalid')
  })

  it('协议 release 与受管三元组必须自洽', () => {
    const hostRoot = temp()
    expect(() => writeProjectBinding(hostRoot, 'workspace-a', {
      release,
      assets: { hardware: { ...hardware, content_fingerprint: `sha256:${'f'.repeat(64)}` }, ruleset, sdk_binding: sdkBinding },
      target,
      base: { id: 'basis:a' },
    })).toThrow(/does not match the managed hardware triple/u)
    // 规则集/SDK 未安装时保留硬件可查能力：三元组为 null 允许绑定。
    expect(writeProjectBinding(hostRoot, 'workspace-a', {
      release,
      assets: { hardware, ruleset: null, sdk_binding: null },
      target,
      base: { id: 'basis:a' },
    })).toMatchObject({ revision: 1 })
    const withoutSdk = (({ sdk_binding_ref: _sdk, sdk_ref: _sdkTree, ...rest }) => rest)(release)
    expect(() => writeProjectBinding(hostRoot, 'workspace-b', {
      release: withoutSdk,
      assets: { hardware, ruleset, sdk_binding: sdkBinding },
      target,
      base: { id: 'basis:a' },
    })).toThrow(/does not declare sdk_binding_ref/u)
    expect(() => parseProtocolRelease({ ...release, sdk_ref: undefined })).toThrow(/sdk_ref/u)
    expect(() => parseProtocolRelease({ ...release, query_contract: 'mcu-kb-query/0.2' })).toThrow(/query_contract/u)
  })

  it('缺少工作区外的用户级目录时不静默写入工作区', () => {
    const root = temp()
    const entry = join(temp(), 'kb_local_query.py')
    writeFileSync(entry, 'pass\n', 'utf8')
    const missing = readKnowledgeSettings(root, { MCU_KNOWLEDGE: '1', MCU_KNOWLEDGE_ENTRY: entry })
    expect(missing?.hostRoot).toBeUndefined()
    expect(missing?.hostRootProblem).toMatch(/MCU_PREFERENCE_DIR/u)
    expect(missing?.assetsRoot).toBeUndefined()
    expect(missing?.assetsRootProblem).toMatch(/MCU_KNOWLEDGE_ROOT/u)

    const inside = readKnowledgeSettings(root, { MCU_KNOWLEDGE: '1', MCU_KNOWLEDGE_ENTRY: entry, MCU_PREFERENCE_DIR: join(root, 'prefs') })
    expect(inside?.hostRoot).toBeUndefined()
    expect(inside?.hostRootProblem).toMatch(/outside the workspace/u)

    const outside = join(temp(), 'prefs')
    const ok = readKnowledgeSettings(root, { MCU_KNOWLEDGE: '1', MCU_KNOWLEDGE_ENTRY: entry, MCU_PREFERENCE_DIR: outside })
    expect(ok?.hostRoot).toBe(join(outside, 'knowledge'))
    expect(ok?.assetsRoot).toBe(join(outside, 'knowledge', 'assets'))
    expect(ok?.hostRootProblem).toBeUndefined()

    const runtime = new KnowledgeRuntime({
      workspaceRoot: root,
      workspaceId: 'workspace-a',
      settings: missing!,
      sessionId: () => 'session-a',
      turnId: () => 'turn-1',
    })
    expect(runtime.history('session-a')).toEqual([])
    expect(() => runtime.bindProject({ release, assets: { hardware, ruleset, sdk_binding: sdkBinding }, target, base: { id: 'basis:a' } }))
      .toThrow(/MCU_PREFERENCE_DIR/u)
    expect(runtime.projectBinding()).toBeUndefined()
    expect(readdirSync(root)).not.toContain('.mcu-desktop')
  })

  it('把厂商 Skill 根与通用 Skill 根一起交给 Pi', () => {
    const root = temp()
    const entry = join(temp(), 'kb_local_query.py')
    writeFileSync(entry, 'pass\n', 'utf8')
    const generic = join(temp(), 'knowledge-skills')
    const vendor = join(temp(), 'vendor-skills')
    mkdirSync(generic)
    mkdirSync(vendor)
    const settings = readKnowledgeSettings(root, {
      MCU_KNOWLEDGE: '1',
      MCU_KNOWLEDGE_ENTRY: entry,
      MCU_PREFERENCE_DIR: join(temp(), 'prefs'),
      MCU_KNOWLEDGE_SKILLS: generic,
      MCU_KNOWLEDGE_PROJECT_SKILLS: vendor,
    })
    const runtime = new KnowledgeRuntime({
      workspaceRoot: root,
      workspaceId: 'workspace-a',
      settings: settings!,
      sessionId: () => 'session-a',
      turnId: () => 'turn-1',
    })
    expect(runtime.skillPaths).toEqual([generic, vendor])

    const project = join(root, '.agent')
    mkdirSync(project)
    const defaults = readKnowledgeSettings(root, {
      MCU_KNOWLEDGE: '1',
      MCU_KNOWLEDGE_ENTRY: entry,
      MCU_PREFERENCE_DIR: join(temp(), 'prefs'),
    })
    expect(defaults?.projectSkillsRoot).toBe(project)
  })

  it('缺少宿主目录时知识调用返回 knowledge_unavailable 且不启动子进程', async () => {
    const root = temp()
    const entry = join(temp(), 'kb_local_query.py')
    writeFileSync(entry, 'raise SystemExit(9)\n', 'utf8')
    const settings = readKnowledgeSettings(root, { MCU_KNOWLEDGE: '1', MCU_KNOWLEDGE_ENTRY: entry, MCU_KNOWLEDGE_PYTHON: python.python })
    const runtime = new KnowledgeRuntime({ workspaceRoot: root, workspaceId: 'workspace-a', settings: settings!, sessionId: () => 'session-a', turnId: () => 'turn-1' })
    await expect(runtime.invoke({ operation: 'context', source: 'project' })).rejects.toMatchObject({ code: 'knowledge_unavailable' })
    const replay = await runtime.replay({} as never)
    expect(replay).toMatchObject({ status: 'error', code: 'knowledge_unavailable' })
    expect(readdirSync(root)).not.toContain('.mcu-desktop')
  })

  it('目录登记必须显式，同一器件多条登记按歧义处理', () => {
    const root = temp()
    const file = join(root, 'catalog.json')
    writeFileSync(file, JSON.stringify({
      format: 'mcu-desktop-knowledge-catalog/0.1',
      packages: [
        { release, target, directory: join(root, 'hw'), ruleset_path: null, sdk_binding_path: null, base: { id: 'basis:a' } },
        { release, target, directory: join(root, 'hw2'), ruleset_path: null, sdk_binding_path: null, base: { id: 'basis:a' } },
      ],
    }), 'utf8')
    const catalog = readCatalog(file)
    expect(catalog.status).toBe('ok')
    if (catalog.status === 'ok') expect(catalog.entries).toHaveLength(2)
    expect(readCatalog(undefined).status).toBe('unavailable')
    expect(readCatalog(join(root, 'missing.json')).status).toBe('unavailable')
  })
})

describe('随包分发指纹（任务 4）', () => {
  const runtimeFingerprint = `sha256:${'f'.repeat(64)}`
  const distribution = { id: 'mcu-kb-managed-runtime', version: '1', content_fingerprint: runtimeFingerprint }

  function manifest(text: string): string {
    const path = join(temp(), 'manifest.json')
    writeFileSync(path, text, 'utf8')
    return path
  }

  it('清单声明分发身份；缺失、格式不符与相对路径分别给出结论', () => {
    const root = temp()
    const entry = join(temp(), 'kb_local_query.py')
    writeFileSync(entry, 'pass\n', 'utf8')
    const base = { MCU_KNOWLEDGE: '1', MCU_KNOWLEDGE_ENTRY: entry }

    const plain = readKnowledgeSettings(root, base)
    expect(plain?.distribution).toBeUndefined()
    expect(plain?.distributionProblem).toBeUndefined()

    const good = manifest(JSON.stringify({ format: 'mcu-desktop-knowledge-resources/0.1', id: distribution.id, version: '1', fingerprints: { runtime: runtimeFingerprint } }))
    const withDistribution = readKnowledgeSettings(root, { ...base, MCU_KNOWLEDGE_MANIFEST: good })
    expect(withDistribution?.distribution).toEqual(distribution)
    expect(withDistribution?.distributionProblem).toBeUndefined()

    const invalid = readKnowledgeSettings(root, { ...base, MCU_KNOWLEDGE_MANIFEST: manifest('{"format":"other"}') })
    expect(invalid?.distribution).toBeUndefined()
    expect(invalid?.distributionProblem).toMatch(/mcu-desktop-knowledge-resources/u)

    const relative = readKnowledgeSettings(root, { ...base, MCU_KNOWLEDGE_MANIFEST: 'manifest.json' })
    expect(relative?.distributionProblem).toMatch(/absolute path/u)

    const badFingerprint = readKnowledgeSettings(root, {
      ...base,
      MCU_KNOWLEDGE_MANIFEST: manifest(JSON.stringify({ format: 'mcu-desktop-knowledge-resources/0.1', id: distribution.id, version: '1', fingerprints: { runtime: 'sha256:short' } })),
    })
    expect(badFingerprint?.distributionProblem).toMatch(/fingerprints\.runtime/u)
  })

  it('执行档案追加分发指纹，配置了无效清单时重放失败关闭', async () => {
    expect(anchoredExecutionProfile(null, undefined)).toBeNull()
    expect(anchoredExecutionProfile(null, distribution)).toBeNull()
    expect(anchoredExecutionProfile({ engine_version: '0.1.0' }, undefined)).toEqual({ engine_version: '0.1.0' })
    expect(anchoredExecutionProfile({ engine_version: '0.1.0' }, distribution)).toEqual({ engine_version: '0.1.0', distribution })

    const root = temp()
    const entry = join(temp(), 'kb_local_query.py')
    writeFileSync(entry, 'pass\n', 'utf8')
    const preferences = join(temp(), 'prefs')
    const settings = readKnowledgeSettings(root, {
      MCU_KNOWLEDGE: '1',
      MCU_KNOWLEDGE_ENTRY: entry,
      MCU_KNOWLEDGE_PYTHON: python.python,
      MCU_PREFERENCE_DIR: preferences,
      MCU_KNOWLEDGE_MANIFEST: manifest('{"format":"other"}'),
    })
    expect(settings?.distributionProblem).toBeDefined()
    const runtime = new KnowledgeRuntime({ workspaceRoot: root, workspaceId: 'workspace-a', settings: settings!, sessionId: () => 'session-a', turnId: () => 'turn-1' })
    const replay = await runtime.replay({} as never)
    expect(replay).toMatchObject({ status: 'error', code: 'knowledge_unavailable' })
    expect((replay as { detail?: string }).detail).toMatch(/mcu-desktop-knowledge-resources/u)
  })
})

describe('上下文注册表', () => {
  function contexts(): KnowledgeContexts {
    return new KnowledgeContexts(() => 1_000)
  }

  function create(registry: KnowledgeContexts, sessionId = 'session-a'): string {
    return registry.create({
      sessionId,
      source: 'catalog',
      profile: 'hardware_config',
      target,
      release,
      projectRevision: null,
      base: { id: 'basis:a' },
      assets: [],
      resolved: [],
    }).context.contextRef
  }

  it('相同会话/版本/目标复用句柄，不同会话互不可见', () => {
    const registry = contexts()
    const first = create(registry)
    expect(create(registry)).toBe(first)
    expect(create(registry, 'session-b')).not.toBe(first)
    expect(() => registry.get('session-b', first)).toThrow(/context_unavailable/u)
    expect(registry.get('session-a', first).contextRef).toBe(first)
  })

  it('失效后按 context_stale 拒绝，失效范围限于会话', () => {
    const registry = contexts()
    const a = create(registry, 'session-a')
    const b = create(registry, 'session-b')
    expect(registry.invalidateSession('session-a', 'turn cancelled')).toBe(1)
    expect(() => registry.get('session-a', a)).toThrow(/context_stale/u)
    expect(registry.get('session-b', b).contextRef).toBe(b)
  })

  it('历史超过 4 MiB 时按尾部窗口读取，而不是整体返回空', () => {
    const hostRoot = temp()
    const padding = 'x'.repeat(190_000)
    for (let index = 0; index < 24; index += 1) {
      const record: KnowledgeHistoryRecord = {
        format: 'mcu-desktop-knowledge-record/0.1',
        record_id: `krec-${index}`,
        request_id: `req-${index}`,
        session_id: 'session-a',
        turn_id: null,
        operation: 'facts',
        source: 'catalog',
        context_ref: `ctx_${'a'.repeat(32)}`,
        project_revision: null,
        release,
        assets: index === 0
          ? [{ kind: 'hardware', ref: hardware, location: 'hardware/puya.demo/1.0.0' }]
          : [],
        managed: null,
        arguments: { operation: 'facts', context_ref: `ctx_${'a'.repeat(32)}`, instance_ref: 'puya:usart1', section: 'pins' },
        binding: {},
        host: { cursors: {}, originals: {} },
        execution_profile: null,
        receipt: {
          contract: 'mcu-kb-local-query/0.1',
          request_id: `req-${index}`,
          operation: 'facts',
          data: { padding },
        },
        outcome: 'published',
        reason: null,
        recorded_at: '2026-11-20T00:00:00.000Z',
      }
      appendRecord(hostRoot, 'workspace-a', record)
    }
    const records = readRecords(hostRoot, 'workspace-a', 'session-a')
    expect(records.length).toBeGreaterThan(0)
    expect(records.at(-1)?.record_id).toBe('krec-23')
    expect(records.length).toBeLessThanOrEqual(500)
    // 卸载保护必须看到尾部窗口之外的早期引用。
    expect(readWorkspaceReferences(hostRoot, 'workspace-a')).toContainEqual(hardware)
  })

  it('引脚回执占用 64 条证据后，仍登记后续资源证据', () => {
    const registry = contexts()
    const context = registry.get('session-a', create(registry))
    const pins = Array.from({ length: 64 }, (_, index) => ({ kind: 'knowledge', ref: `ev.pin.${index}` }))
    const dma = { kind: 'knowledge', ref: 'ev.dma' }
    registry.recordIssued(context, pins)
    registry.recordIssued(context, [pins[0]!, dma])
    expect(context.issuedEvidenceRefs.size).toBe(65)
    expect(registry.hasIssued(context, dma)).toBe(true)
    expect(registry.hasIssued(context, { ...dma, kind: 'project' })).toBe(false)

    const first = registry.nextProposalId(context)
    const second = registry.nextProposalId(context)
    expect(first).not.toBe(second)
    registry.recordIssued(context, [], { token: `page_${'a'.repeat(32)}`, entry: { offset: 1, limit: 1 } })
    expect(context.cursors[`page_${'a'.repeat(32)}`]).toMatchObject({ offset: 1, limit: 1 })
  })
})

describe.skipIf(!python.available)('固定入口进程边界', () => {
  function script(body: string): string {
    const root = temp()
    const file = join(root, 'entry.py')
    writeFileSync(file, `import sys, time\n${body}\n`, 'utf8')
    return file
  }

  it('成功回执按 stdout 解析，stderr 留作诊断', async () => {
    const entry = script('sys.stderr.write("kb-local-query: diag\\n")\nprint(\'{"contract":"mcu-kb-local-query/0.1","request_id":"req-1","operation":"facts","data":{}}\')')
    const result = await runLocalQuery({ python: python.python, entry, document: { a: 1 }, timeoutMs: 20_000 })
    expect(result.status).toBe('receipt')
    if (result.status === 'receipt') {
      expect(result.receipt.request_id).toBe('req-1')
      expect(result.stderr).toContain('kb-local-query: diag')
      expect(result.exitCode).toBe(0)
    }
  })

  it('非 JSON 或空 stdout 按 result_invalid 失败', async () => {
    const junk = await runLocalQuery({ python: python.python, entry: script('print("not json")'), document: {}, timeoutMs: 20_000 })
    expect(junk).toMatchObject({ status: 'error', code: 'result_invalid' })
    const empty = await runLocalQuery({ python: python.python, entry: script('sys.exit(0)'), document: {}, timeoutMs: 20_000 })
    expect(empty).toMatchObject({ status: 'error', code: 'result_invalid' })
  })

  it('解释器缺失按 executor_unavailable 失败，不抛出未处理异常', async () => {
    const missing = await runLocalQuery({ python: 'definitely-not-a-python-xyz', entry: script('pass'), document: {}, timeoutMs: 5_000 })
    expect(missing).toMatchObject({ status: 'error', code: 'executor_unavailable' })
  })

  it('超时终止进程并返回 execution_timeout', async () => {
    const started = Date.now()
    const timedOut = await runLocalQuery({ python: python.python, entry: script('time.sleep(30)'), document: {}, timeoutMs: 400 })
    expect(timedOut).toMatchObject({ status: 'error', code: 'execution_timeout' })
    expect(Date.now() - started).toBeLessThan(10_000)
  })

  it('取消信号终止进程并返回 cancelled', async () => {
    const controller = new AbortController()
    const pending = runLocalQuery({ python: python.python, entry: script('time.sleep(30)'), document: {}, timeoutMs: 30_000, signal: controller.signal })
    setTimeout(() => controller.abort(), 150)
    await expect(pending).resolves.toMatchObject({ status: 'error', code: 'cancelled' })
  })

  it('stdout 超限按 result_invalid 失败并结束进程', async () => {
    const huge = await runLocalQuery({ python: python.python, entry: script('sys.stdout.write("x" * 400000)'), document: {}, timeoutMs: 20_000 })
    expect(huge).toMatchObject({ status: 'error', code: 'result_invalid' })
  })

  it('stdin 收到宿主信封：固定入口无命令行参数也能读到请求', async () => {
    const root = temp()
    const entry = join(root, 'echo.py')
    writeFileSync(entry, [
      'import json, sys',
      'document = json.loads(sys.stdin.read())',
      'print(json.dumps({"contract": "mcu-kb-local-query/0.1", "request_id": document["request"]["request_id"], "operation": "facts", "data": {"context_ref": "ctx_" + "a" * 32}}))',
      '',
    ].join('\n'), 'utf8')
    const result = await runLocalQuery({ python: python.python, entry, document: { request: { request_id: 'req-echo' } }, timeoutMs: 20_000 })
    expect(result.status).toBe('receipt')
    if (result.status === 'receipt') expect(result.receipt.request_id).toBe('req-echo')
    expect(readFileSync(entry, 'utf8')).toContain('sys.stdin')
  })
})
