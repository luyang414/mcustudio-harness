import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { KnowledgeReferences, sha256Hex } from '@agent-desktop/knowledge-assets'
import { describe, expect, it } from 'vitest'
import { codingFixture } from './coding-fixture.ts'
import { catalogFixture, designFixture, knowledgeEnv, managedPrototypeFixture } from './knowledge-fixture.ts'
import type { KnowledgeRuntimeDeps } from '../src/knowledge/index.ts'
import type { CodingService } from '../src/coding-service.ts'

/**
 * 主会话接线：真实 Pi + 可控 provider + 真实固定入口子进程。
 *
 * 覆盖同轮第二次模型请求、工程绑定 A→B、热路径、重开、跨会话、跨实例、
 * 执行器返回后发布前取消、默认关闭与普通 Coding 回归。
 */
const fixture = codingFixture()
const design = designFixture()
const skip = design.available ? false : design.reason

type Turn = NonNullable<Parameters<typeof fixture.open>[1]>[number]

interface ToolCallTurn {
  toolCalls: { id: string; name: string; arguments: Record<string, unknown> }[]
  text?: string
}

function callTurn(id: string, call: { name: string; arguments: Record<string, unknown> }): ToolCallTurn {
  return { toolCalls: [{ id, ...call }] }
}

function contextTurn(id: string, catalog: ReturnType<typeof catalogFixture>): ToolCallTurn {
  return callTurn(id, {
    name: 'mcu_knowledge',
    arguments: { operation: 'context', source: 'catalog', target: catalog.contextTarget, hardware_ref: catalog.release.package },
  })
}

function factsTurn(id: string, section: 'pins' | 'clocks'): ToolCallTurn {
  return callTurn(id, { name: 'mcu_knowledge', arguments: { operation: 'facts', context_ref: 'ctx_pending', instance_ref: 'puya:usart1', section } })
}

function resultOf(service: Pick<CodingService, 'snapshot'>, toolCallId: string): string {
  const messages = service.snapshot().coding?.messages ?? []
  for (const message of messages) {
    const blocks = (message as { blocks?: readonly { type?: string; toolCallId?: string; result?: string }[] }).blocks ?? []
    for (const block of blocks) {
      if (block.type === 'tool-call' && block.toolCallId === toolCallId) return block.result ?? ''
    }
  }
  return ''
}

/**
 * 真实模型请求顺序：context 回执先产生句柄，后续模型请求才可能携带它。
 * 可控 provider 的回合是静态的，这里在快照里看到句柄后填回待发回合。
 */
function patchContextRef(service: Pick<CodingService, 'snapshot' | 'subscribe'>, resultId: string, turns: readonly unknown[]): () => void {
  let patched = false
  const unsubscribe = service.subscribe((snapshot) => {
    if (patched) return
    const messages = snapshot.coding?.messages ?? []
    let text = ''
    for (const message of messages) {
      for (const block of (message as { blocks?: readonly { type?: string; toolCallId?: string; result?: string }[] }).blocks ?? []) {
        if (block.type === 'tool-call' && block.toolCallId === resultId && block.result !== undefined) text = block.result
      }
    }
    const ref = /ctx_[a-f0-9]{32}/u.exec(text)?.[0]
    if (ref === undefined) return
    for (const turn of turns as ToolCallTurn[]) {
      for (const call of turn.toolCalls ?? []) {
        if (call.arguments['context_ref'] === 'ctx_pending') call.arguments['context_ref'] = ref
      }
    }
    patched = true
    unsubscribe()
  })
  return unsubscribe
}

async function waitUntil(predicate: () => boolean, timeoutMs = 15_000): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (predicate()) return
    await new Promise(done => setTimeout(done, 10))
  }
  throw new Error('timed out waiting for condition')
}

it('loads the peripheral skill and recalls the same pinned series reference as the knowledge page', async () => {
  const root = fixture.temp()
  const bundleRoot = fixture.temp()
  const preferences = fixture.temp()
  const digest = 'a'.repeat(64)
  const row = JSON.stringify({ chunk_id: 'rxne', source_id: 'rm', source_sha256: digest,
    section_slug: '32.3.3.2', title: '字符接收', text: '读 USART_DR 会清除 RXNE。' }) + '\n'
  writeFileSync(join(bundleRoot, 'chunks.jsonl'), row)
  writeFileSync(join(bundleRoot, 'manifest.json'), JSON.stringify({
    series: 'PY32F072E', distribution: 'local_only', hardwareFingerprint: `sha256:${digest}`,
    sources: { rm: { version: '0.2', fingerprint: `sha256:${digest}`, original: 'manual.pdf' } },
    retrieval: { path: 'chunks.jsonl', sha256: sha256Hex(Buffer.from(row)), count: 1 },
  }))
  const reader = new KnowledgeReferences(preferences)
  const bundle = await reader.register(bundleRoot)
  const [hit] = await reader.search(bundle.id, 'USART RXNE')
  expect(hit).toBeDefined()
  const service = await fixture.open(root, [
    callTurn('ref-skill', { name: 'read_skill', arguments: { name: 'mcu-peripheral-config' } }),
    callTurn('ref-list', { name: 'mcu_reference', arguments: { operation: 'list' } }),
    callTurn('ref-search', { name: 'mcu_reference', arguments: { operation: 'search', bundle: bundle.id, query: 'USART RXNE' } }),
    callTurn('ref-open', { name: 'mcu_reference', arguments: { operation: 'open', ref: hit!.ref } }),
    { text: '结束' },
  ] as Turn[], { env: { MCU_KNOWLEDGE: '1', MCU_PREFERENCE_DIR: preferences } })
  await service.start()
  await service.prompt('查 PY32F072E USART 接收')
  expect(resultOf(service, 'ref-skill')).toContain('mcu_reference')
  expect(resultOf(service, 'ref-list')).toContain(bundle.id)
  expect(resultOf(service, 'ref-search')).toContain(JSON.stringify(hit))
  expect(resultOf(service, 'ref-open')).toContain('读 USART_DR 会清除 RXNE。')
  expect(resultOf(service, 'ref-open')).toContain('"original":"missing"')
})

describe.skipIf(skip)('Coding 主会话知识接线（真实 Pi + 真实子进程）', () => {
  it('默认关闭：不注册 mcu_knowledge，不加载知识 Skill，普通 Coding 原样工作', async () => {
    const root = fixture.temp()
    const requests: unknown[] = []
    const service = await fixture.open(root, [
      callTurn('read-1', { name: 'read_file', arguments: { path: 'note.txt' } }),
      callTurn('skill-1', { name: 'read_skill', arguments: { name: 'mcu-project-workflow' } }),
      { text: 'done' },
    ] as Turn[], { requests })
    await service.start()
    expect(service.knowledgeAbout()).toEqual({ enabled: false, skillPaths: [] })
    await service.prompt('读取文件')
    expect(JSON.stringify(requests[0])).not.toContain('mcu_knowledge')
    expect(JSON.stringify(requests[0])).not.toContain('mcu-project-workflow')
    expect(resultOf(service, 'skill-1')).toContain('Skill unavailable')
    expect(service.knowledgeHistory()).toEqual([])
    expect(service.snapshot().session).toMatchObject({ status: 'ready' })
  })

  it('同轮第二次模型请求：context → facts → facts 全部走真实子进程并复用句柄', async () => {
    const root = fixture.temp()
    const catalog = catalogFixture(root)
    const requests: unknown[] = []
    const factsPins = factsTurn('facts-pins', 'pins')
    const factsClocks = factsTurn('facts-clocks', 'clocks')
    const service = await fixture.open(root, [
      contextTurn('ctx-1', catalog),
      factsPins,
      factsClocks,
      { text: '完成' },
    ] as Turn[], { env: knowledgeEnv(root, { MCU_KNOWLEDGE_CATALOG: catalog.catalogFile }), requests })
    patchContextRef(service, 'ctx-1', [factsPins, factsClocks])
    await service.start()
    expect(service.knowledgeAbout().enabled).toBe(true)
    expect(service.knowledgeAbout().skillPaths).toHaveLength(1)

    await service.prompt('查询 USART1 引脚和时钟')
    expect(JSON.stringify(requests[0])).toContain('mcu_knowledge')
    const contextResult = resultOf(service, 'ctx-1')
    const contextRef = /ctx_[a-f0-9]{32}/u.exec(contextResult)?.[0]
    expect(contextRef).toBeTruthy()
    expect(contextResult).toContain('"operation":"context"')
    expect(JSON.parse(contextResult).data).toMatchObject({ context_ref: contextRef, instance_ref: 'puya:usart1' })
    const pins = resultOf(service, 'facts-pins')
    expect(pins).toContain(contextRef!)
    expect(pins).toContain('"pad_bonds"')
    expect(pins).toContain('42')
    expect(pins).toContain('43')
    expect(resultOf(service, 'facts-clocks')).toContain('8000000')
    // 第二次请求看到 context 回执；后续请求看到 facts 的真实投影。
    expect(JSON.stringify(requests[1])).toContain('"operation":"context"')
    expect(JSON.stringify(requests[2])).toContain('"pad_bonds"')
    expect(JSON.stringify(requests[3])).toContain('8000000')
    const published = service.knowledgeHistory().filter(record => record.outcome === 'published')
    expect(published.map(record => record.operation)).toEqual(['context', 'facts', 'facts'])
    expect(published[0]?.receipt?.data).not.toHaveProperty('instance_ref')
    expect(new Set(published.map(record => record.context_ref)).size).toBe(1)
  })

  it('工程绑定 A→B：真实受管硬件包，旧句柄按 context_stale 拒绝并阻止发布', async () => {
    const root = fixture.temp()
    const managed = await managedPrototypeFixture(root)
    const factsOld = callTurn('facts-old', { name: 'mcu_knowledge', arguments: { operation: 'facts', context_ref: 'ctx_pending', instance_ref: 'puya:usart1', section: 'pins' } })
    const service = await fixture.open(root, [
      callTurn('ctx-a', { name: 'mcu_knowledge', arguments: { operation: 'context', source: 'project' } }),
      { text: '第一轮完成' },
      factsOld,
      { text: '第二轮完成' },
    ] as Turn[], { env: knowledgeEnv(root, { MCU_KNOWLEDGE_ROOT: managed.assetsRoot }) })
    patchContextRef(service, 'ctx-a', [factsOld])
    await service.start()
    expect(service.knowledgeBind({
      release: managed.releaseV1,
      assets: managed.managedV1,
      target: managed.target,
      base: managed.base,
      evidenceCatalog: managed.evidenceCatalog,
      defaults: { max_abs_baud_error_ppm: 7000, baud_tolerance_source_ref: 'fixture:project.constraints' },
    })).toMatchObject({ revision: 1 })
    await service.prompt('建立上下文')
    const contextResult = resultOf(service, 'ctx-a')
    expect(contextResult).toContain('"project_revision":"rev-1"')
    expect(contextResult).toContain('puya.py32f072e')

    // 用户切换到 V2：旧句柄必须失效，且不产生成功回执。
    expect(service.knowledgeBind({
      release: managed.releaseV2,
      assets: managed.managedV2,
      target: managed.target,
      base: managed.base,
      evidenceCatalog: managed.evidenceCatalog,
    })).toMatchObject({ revision: 2 })
    await service.prompt('继续查询')
    expect(resultOf(service, 'facts-old')).toContain('context_stale')
    expect(service.knowledgeHistory().some(record => record.operation === 'facts')).toBe(false)
  })

  it('热路径：同一工程绑定重复建立上下文复用同一句柄（真实固定入口）', async () => {
    const root = fixture.temp()
    const managed = await managedPrototypeFixture(root)
    const service = await fixture.open(root, [
      callTurn('ctx-1', { name: 'mcu_knowledge', arguments: { operation: 'context', source: 'project' } }),
      { text: '第一轮' },
      callTurn('ctx-2', { name: 'mcu_knowledge', arguments: { operation: 'context', source: 'project' } }),
      { text: '第二轮' },
    ] as Turn[], { env: knowledgeEnv(root, { MCU_KNOWLEDGE_ROOT: managed.assetsRoot }) })
    await service.start()
    service.knowledgeBind({ release: managed.releaseV1, assets: managed.managedV1, target: managed.target, base: managed.base })
    await service.prompt('第一次')
    await service.prompt('第二次')
    const first = /ctx_[a-f0-9]{32}/u.exec(resultOf(service, 'ctx-1'))?.[0]
    const second = /ctx_[a-f0-9]{32}/u.exec(resultOf(service, 'ctx-2'))?.[0]
    expect(first).toBeTruthy()
    expect(second).toBe(first)
    expect(service.knowledgeHistory().filter(record => record.operation === 'context')).toHaveLength(2)
  })

  it('重开与跨实例：旧句柄不可用，历史仍按原会话读取并可重放', async () => {
    const root = fixture.temp()
    const catalog = catalogFixture(root)
    const env = knowledgeEnv(root, { MCU_KNOWLEDGE_CATALOG: catalog.catalogFile })
    const first = await fixture.open(root, [contextTurn('ctx-1', catalog), { text: 'ok' }] as Turn[], { env })
    await first.start()
    await first.prompt('建立上下文')
    const contextRef = /ctx_[a-f0-9]{32}/u.exec(resultOf(first, 'ctx-1'))?.[0]
    expect(contextRef).toBeTruthy()
    const history = first.knowledgeHistory()
    expect(history).toHaveLength(1)
    await first.dispose()

    const facts = callTurn('facts-old', { name: 'mcu_knowledge', arguments: { operation: 'facts', context_ref: contextRef!, instance_ref: 'puya:usart1', section: 'pins' } })
    const reopened = await fixture.open(root, [facts, { text: 'ok' }] as Turn[], { env })
    await reopened.start()
    await reopened.prompt('重开后查询')
    expect(resultOf(reopened, 'facts-old')).toContain('context_unavailable')
    const persisted = reopened.knowledgeHistory('test-session')
    expect(persisted.map(record => record.record_id)).toEqual(history.map(record => record.record_id))
    const replay = await reopened.knowledgeReplay(persisted[0]!.record_id, 'test-session')
    expect(replay?.status).toBe('matched')
    await reopened.dispose()
  })

  it('跨会话：另一个会话不能继续使用本会话句柄', async () => {
    const root = fixture.temp()
    const catalog = catalogFixture(root)
    const factsOther = callTurn('facts-other', { name: 'mcu_knowledge', arguments: { operation: 'facts', context_ref: 'ctx_pending', instance_ref: 'puya:usart1', section: 'pins' } })
    const service = await fixture.open(root, [
      contextTurn('ctx-1', catalog),
      { text: 'ok' },
      factsOther,
      { text: 'ok' },
    ] as Turn[], { env: knowledgeEnv(root, { MCU_KNOWLEDGE_CATALOG: catalog.catalogFile }) })
    await service.start()
    patchContextRef(service, 'ctx-1', [factsOther])
    await service.prompt('建立上下文')
    expect(/ctx_[a-f0-9]{32}/u.test(resultOf(service, 'ctx-1'))).toBe(true)
    // 切到另一个会话后再用本会话句柄。
    expect(await service.createSession('另一个会话')).toBeTruthy()
    await service.prompt('跨会话查询')
    expect(resultOf(service, 'facts-other')).toContain('context_unavailable')
  })

  it('执行器返回后、发布前取消：没有成功回执，历史记录同一 request_id 的抑制结果', async () => {
    const root = fixture.temp()
    const catalog = catalogFixture(root)
    const holder: { service?: CodingService } = {}
    let barrierHits = 0
    const knowledge: KnowledgeRuntimeDeps = {
      afterExecutor: async (info) => {
        if (info.operation !== 'facts') return
        barrierHits += 1
        void holder.service?.abort()
        await waitUntil(info.aborted, 15_000)
      },
    }
    const facts = factsTurn('facts-cancelled', 'pins')
    const service = await fixture.open(root, [
      contextTurn('ctx-1', catalog),
      facts,
      { text: '结束' },
    ] as Turn[], { env: knowledgeEnv(root, { MCU_KNOWLEDGE_CATALOG: catalog.catalogFile }), knowledge })
    holder.service = service
    const unsubscribe = patchContextRef(service, 'ctx-1', [facts])
    await service.start()
    await service.prompt('建立上下文并查询引脚')
    unsubscribe()
    expect(barrierHits).toBeGreaterThan(0)
    const records = service.knowledgeHistory()
    const suppressed = records.filter(record => record.outcome === 'suppressed' && record.operation === 'facts')
    expect(suppressed).toHaveLength(1)
    expect(suppressed[0]?.receipt).toBeTruthy()
    expect(suppressed[0]?.request_id).toMatch(/^req-/u)
    expect(records.some(record => record.outcome === 'published' && record.operation === 'facts')).toBe(false)
    expect(resultOf(service, 'facts-cancelled')).not.toContain('"data"')
    expect(service.snapshot().session).toMatchObject({ status: 'ready' })
  })

  it('缺少 Python 时启动与普通 Coding 不受影响，知识调用给出可诊断错误', async () => {
    const root = fixture.temp()
    writeFileSync(join(root, 'note.txt'), '普通 Coding 文本', 'utf8')
    const catalog = catalogFixture(root)
    const env = knowledgeEnv(root, { MCU_KNOWLEDGE_CATALOG: catalog.catalogFile, MCU_KNOWLEDGE_PYTHON: 'definitely-not-a-python-xyz' })
    const service = await fixture.open(root, [
      contextTurn('ctx-1', catalog),
      callTurn('read-1', { name: 'read_file', arguments: { path: 'note.txt' } }),
      { text: '结束' },
    ] as Turn[], { env })
    await service.start()
    expect(service.snapshot().session).toMatchObject({ status: 'ready' })
    await service.prompt('查询')
    expect(resultOf(service, 'ctx-1')).toContain('executor_unavailable')
    expect(resultOf(service, 'read-1')).toContain('普通 Coding 文本')
    expect(service.snapshot().session).toMatchObject({ status: 'ready' })
  })

  it('缺少工作区外用户级目录：知识调用失败关闭，普通 Coding 正常且不写工作区', async () => {
    const root = fixture.temp()
    writeFileSync(join(root, 'note.txt'), '普通 Coding 文本', 'utf8')
    const service = await fixture.open(root, [
      callTurn('ctx-1', { name: 'mcu_knowledge', arguments: { operation: 'context', source: 'project' } }),
      callTurn('read-1', { name: 'read_file', arguments: { path: 'note.txt' } }),
      { text: '结束' },
    ] as Turn[], { env: knowledgeEnv(root, { MCU_KNOWLEDGE_ROOT: '' }), noPreferenceDir: true })
    await service.start()
    expect(service.knowledgeAbout()).toMatchObject({ enabled: true })
    expect(service.knowledgeAbout().settings?.hostRoot).toBeUndefined()
    expect(service.knowledgeAbout().settings?.hostRootProblem).toMatch(/MCU_PREFERENCE_DIR/u)
    await service.prompt('尝试查询')
    expect(resultOf(service, 'ctx-1')).toContain('knowledge_unavailable')
    expect(resultOf(service, 'ctx-1')).toContain('MCU_PREFERENCE_DIR')
    expect(resultOf(service, 'read-1')).toContain('普通 Coding 文本')
    expect(existsSync(join(root, '.mcu-desktop', 'knowledge'))).toBe(false)
    expect(service.knowledgeHistory()).toEqual([])
    expect(service.snapshot().session).toMatchObject({ status: 'ready' })
  })

  it('开启但缺少固定入口：普通 Coding 正常，知识调用返回 knowledge_unavailable', async () => {
    const root = fixture.temp()
    const service = await fixture.open(root, [
      callTurn('ctx-1', { name: 'mcu_knowledge', arguments: { operation: 'context', source: 'project' } }),
      { text: '结束' },
    ] as Turn[], { env: { MCU_KNOWLEDGE: '1' } })
    await service.start()
    expect(service.knowledgeAbout()).toMatchObject({ enabled: true })
    await service.prompt('尝试查询')
    expect(resultOf(service, 'ctx-1')).toContain('knowledge_unavailable')
    expect(service.snapshot().session).toMatchObject({ status: 'ready' })
  })

  it('三层 Skill 通过 read_skill 加载正文与按需 Reference', async () => {
    const root = fixture.temp()
    const catalog = catalogFixture(root)
    const service = await fixture.open(root, [
      callTurn('skill-entry', { name: 'read_skill', arguments: { name: 'mcu-project-workflow' } }),
      callTurn('skill-reference', { name: 'read_skill', arguments: { name: 'mcu-peripheral-config', path: 'references/pinmux-and-gpio.md' } }),
      callTurn('skill-clock', { name: 'read_skill', arguments: { name: 'mcu-clock-tree' } }),
      { text: '结束' },
    ] as Turn[], { env: knowledgeEnv(root, { MCU_KNOWLEDGE_CATALOG: catalog.catalogFile }) })
    await service.start()
    expect(service.knowledgeAbout().skillPaths).toHaveLength(1)
    await service.prompt('加载知识流程')
    expect(resultOf(service, 'skill-entry')).toContain('MCU 工程工作流')
    expect(resultOf(service, 'skill-entry')).toContain('mcu_knowledge')
    expect(resultOf(service, 'skill-reference')).toContain('引脚')
    expect(resultOf(service, 'skill-clock')).toContain('时钟树分析')
    expect(service.snapshot().session).toMatchObject({ status: 'ready' })
  })

  it('会话历史留下调用记录：Pi 元数据与宿主历史文件一致', async () => {
    const root = fixture.temp()
    const catalog = catalogFixture(root)
    const service = await fixture.open(root, [contextTurn('ctx-1', catalog), { text: '结束' }] as Turn[], {
      env: knowledgeEnv(root, { MCU_KNOWLEDGE_CATALOG: catalog.catalogFile }),
    })
    await service.start()
    await service.prompt('建立上下文')
    const records = service.knowledgeHistory()
    expect(records).toHaveLength(1)
    const sessionsDir = join(root, '.mcu-desktop', 'agent', 'sessions')
    const sessionText = readdirSync(sessionsDir).map(name => readFileSync(join(sessionsDir, name), 'utf8')).join('\n')
    expect(sessionText).toContain('desktop.knowledge.record')
    expect(sessionText).toContain(records[0]!.record_id)
  })
})
