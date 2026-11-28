import { thinkingLevelsOf } from '@agent-desktop/runtime-pi'
/**
 * 生产入口回归：提交任务 → 审批 → 执行 → 验证 → 终态 → 再次提交。
 * 用离线 provider 装配真实 Pi 会话；断言全部来自事件日志 / 会话文件 / 请求内容。
 */

import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { SemanticEventStore } from '@agent-desktop/event-store'
import { afterEach, describe, expect, it } from 'vitest'
import { createHostService, type HostService } from '../src/service.ts'
import { createFakeModel, type FakeModelHandle } from '../../../packages/runtime-pi/tests/fake-provider.ts'

const roots: string[] = []
const bridges: HostService[] = []
const models: FakeModelHandle[] = []

const temp = (prefix: string) => {
  const root = mkdtempSync(join(tmpdir(), prefix))
  roots.push(root)
  return root
}

afterEach(async () => {
  for (const bridge of bridges.splice(0)) await bridge.dispose()
  for (const model of models.splice(0)) model.dispose()
  for (const root of roots.splice(0)) {
    try {
      rmSync(root, { recursive: true, force: true })
    } catch {
      // 宿主删除保护可能拦截
    }
  }
})

const FAKE_MODEL = { providerId: 'fake-provider', modelId: 'fake-model', api: 'anthropic-messages' }
const PASSING_CONTRACT = {
  id: 'contract.desktop',
  version: 1,
  items: [{
    id: 'has-main',
    description: '主文件存在入口函数',
    required: true,
    check: { kind: 'file', path: 'src/main.c', contains: 'void main' },
  }],
}

interface Harness {
  root: string
  bridge: HostService
  fake: FakeModelHandle
  sessionId: string
  runId: string
}

function workspace(contract: unknown = PASSING_CONTRACT): { root: string; contractPath: string } {
  const root = temp('mcu-desktop-life-')
  mkdirSync(join(root, 'src'), { recursive: true })
  writeFileSync(join(root, 'src', 'main.c'), 'void main(void) {}\n', 'utf8')
  const contractPath = join(root, 'contract.json')
  writeFileSync(contractPath, JSON.stringify(contract), 'utf8')
  return { root, contractPath }
}

async function harness(
  options: {
    turns: Parameters<typeof createFakeModel>[0]
    contract?: unknown
    /** chat 模式可以没有验收契约。 */
    omitContract?: boolean
    /** 直接指定一个已存在的会话文件路径之外的配置（跨 Session 用例）。 */
    root?: string
    mode?: 'chat' | 'task'
    sessionId?: string
    runId?: string
    mcpServers?: readonly Record<string, unknown>[]
    model?: Parameters<typeof createHostService>[0]['model']
    env?: NodeJS.ProcessEnv
    prepare?: (root: string) => void
  },
): Promise<Harness> {
  const created = workspace(options.contract)
  const root = options.root ?? created.root
  const contractPath = options.omitContract === true
    ? undefined
    : options.root === undefined
      ? created.contractPath
      : join(options.root, 'contract.json')
  options.prepare?.(root)
  const mcpConfigPath = options.mcpServers === undefined
    ? undefined
    : (() => {
        const target = join(root, 'mcp.json')
        writeFileSync(target, JSON.stringify({ servers: options.mcpServers }), 'utf8')
        return target
      })()
  const fake = await createFakeModel(options.turns)
  models.push(fake)
  const sessionId = options.sessionId ?? 's1'
  const runId = options.runId ?? 'run-1'
  const bridge = createHostService({
    workspaceRoot: root,
    ...(contractPath === undefined ? {} : { contractPath }),
    sessionId,
    runId,
    ...(options.mode === undefined ? {} : { mode: options.mode }),
    ...(mcpConfigPath === undefined ? {} : { mcpConfigPath }),
    ...(options.model === undefined ? { model: FAKE_MODEL } : { model: options.model }),
  }, { MCU_COMMAND_ALLOWLIST: 'node', MCU_STATE_ROOT: join(root, '.mcu-desktop'), ...options.env }, {
    createModel: async () => ({
      runtime: fake.runtime,
      model: fake.model,
      config: FAKE_MODEL,
      costKnown: options.model?.price !== undefined, thinkingLevels: thinkingLevelsOf(fake.model),
      dispose: () => fake.dispose(),
    }),
  })
  bridges.push(bridge)
  await bridge.start()
  return { root, bridge, fake, sessionId, runId }
}

async function waitFor<T>(read: () => T | undefined, label: string): Promise<T> {
  for (let index = 0; index < 200; index += 1) {
    const value = read()
    if (value !== undefined) return value
    await new Promise((done) => setTimeout(done, 10))
  }
  throw new Error(`timed out waiting for ${label}`)
}

/** 批准当前第一条待审批项；审批内容由 Host 产出，测试不构造。 */
async function approveFirst(bridge: HostService): Promise<void> {
  const view = await waitFor(() => bridge.snapshot().pending[0], 'approval')
  expect(bridge.decide(view.id, 'approved')).toBe(true)
}

function eventsOf(root: string, sessionId: string, type: string): Array<Record<string, unknown>> {
  const store = SemanticEventStore.open(join(root, '.mcu-desktop', 'events'))
  return store.read(sessionId)
    .filter((event) => event.type === type)
    .map((event) => event.payload as Record<string, unknown>)
}

function systemText(request: unknown): string {
  const args = request as [unknown, { messages?: Array<{ role?: string; content?: unknown }> }]
  return (args[1]?.messages ?? [])
    .filter((message) => message.role === 'system')
    .map((message) => (typeof message.content === 'string' ? message.content : ''))
    .join('\n')
}

describe('生产入口：任务 → 审批 → 执行 → 验证 → 终态', () => {
  it('report_completion 触发 Verifier，任务到达 done（不再停在 awaiting_verification）', async () => {
    const h = await harness({
      turns: [
        {
          toolCalls: [{
            id: 'report-1',
            name: 'report_completion',
            arguments: { contractId: 'contract.desktop', summary: '已检查入口函数', evidenceRefs: [] },
          }],
        },
        { text: 'DONE' },
      ],
    })

    expect(await h.bridge.prompt('检查入口函数并上报完成')).toBe(true)
    expect(h.bridge.snapshot().runState).toBe('done')

    const verdicts = eventsOf(h.root, h.sessionId, 'verifier.completed')
    expect(verdicts).toHaveLength(1)
    expect(verdicts[0]).toMatchObject({ verdict: 'passed' })
    expect(eventsOf(h.root, h.sessionId, 'run.state_changed').some((payload) => payload.to === 'done' && payload.runId === 'run-1'))
      .toBe(true)
  })

  it('审批 → 执行 → 终态：exec_command 批准后真实执行，产出 tool.dispatched/completed', async () => {
    const h = await harness({
      turns: [
        {
          toolCalls: [{
            id: 'exec-1',
            name: 'exec_command',
            arguments: { command: 'node', args: ['tool.cjs'] },
          }],
        },
        { text: 'DONE' },
      ],
      // 策略层拒绝 `-e` 内联求值，所以用工作区内的脚本文件做真实副作用。
      prepare: (root) => {
        writeFileSync(join(root, 'tool.cjs'), "require('node:fs').writeFileSync('out.txt', 'ok')\n", 'utf8')
      },
    })

    const pending = h.bridge.prompt('写一个文件')
    // 审批台出现真实命令，批准后继续。
    const approval = await (async () => {
      for (let index = 0; index < 100; index += 1) {
        const view = h.bridge.snapshot().pending[0]
        if (view !== undefined) return view
        await new Promise((done) => setTimeout(done, 10))
      }
      throw new Error('approval did not appear')
    })()
    expect(approval).toMatchObject({ toolName: 'exec_command', command: 'node' })
    expect(h.bridge.decide(approval.id, 'approved')).toBe(true)
    expect(await pending).toBe(true)

    expect(readFileSync(join(h.root, 'out.txt'), 'utf8')).toBe('ok')
    expect(eventsOf(h.root, h.sessionId, 'tool.dispatched')).toHaveLength(1)
    expect(eventsOf(h.root, h.sessionId, 'tool.completed')[0]).toMatchObject({ status: 'applied', exitCode: 0 })
    expect(h.bridge.snapshot().runState).toBe('awaiting_user')
  })

  it('第二轮任务开启新 Run（新 runId、resume 同一 Session），不再复用 awaiting_user 的旧 Host', async () => {
    const h = await harness({ turns: [{ text: 'FIRST' }, { text: 'SECOND' }] })

    expect(await h.bridge.prompt('第一个任务')).toBe(true)
    expect(h.bridge.snapshot().runState).toBe('awaiting_user')
    expect(h.bridge.snapshot().session.runId).toBe('run-1')

    expect(await h.bridge.prompt('第二个任务')).toBe(true)
    expect(h.bridge.snapshot().session.runId).toBe('run-1-r2')
    expect(h.bridge.snapshot().runState).toBe('awaiting_user')

    const starts = eventsOf(h.root, h.sessionId, 'run.started')
    expect(starts.map((payload) => payload.runId)).toEqual(['run-1', 'run-1-r2'])
    // 旧 Run 收敛为 cancelled，而不是永远挂着 awaiting_user。
    const cancelled = eventsOf(h.root, h.sessionId, 'run.state_changed')
      .filter((payload) => payload.runId === 'run-1')
    expect(cancelled.some((payload) => payload.to === 'cancelled')).toBe(true)
    // 第二轮确实发起了模型请求，且带上了同一 Session 的历史（resume 生效）。
    expect(h.fake.requests.length).toBeGreaterThanOrEqual(2)
    const last = JSON.stringify(h.fake.requests[h.fake.requests.length - 1])
    expect(last).toContain('第一个任务')
    expect(last).toContain('第二个任务')
  })

  it('已有任务在跑时再次提交被拒，避免并发开两个 Run', async () => {
    const h = await harness({ turns: [{ text: 'FIRST' }, { text: 'SECOND' }] })
    const first = h.bridge.prompt('第一个任务')
    expect(await h.bridge.prompt('并发第二个任务')).toBe(false)
    expect(await first).toBe(true)
    expect(eventsOf(h.root, h.sessionId, 'run.started')).toHaveLength(1)
  })

  it('取消会撤销挂起审批，任务不会挂死', async () => {
    const h = await harness({
      turns: [
        {
          toolCalls: [{ id: 'exec-cancel', name: 'exec_command', arguments: { command: 'node', args: ['-e', ''] } }],
        },
        { text: 'DONE' },
      ],
    })

    const pending = h.bridge.prompt('跑一个需要审批的命令')
    for (let index = 0; index < 100 && h.bridge.snapshot().pending.length === 0; index += 1) {
      await new Promise((done) => setTimeout(done, 10))
    }
    expect(h.bridge.snapshot().pending).toHaveLength(1)

    expect(await h.bridge.abort()).toBe(true)
    expect(h.bridge.snapshot().pending).toEqual([])
    expect(await pending).toBe(true)
    expect(h.bridge.activeTasks()).toEqual([])
    expect(['cancelled', 'awaiting_user']).toContain(h.bridge.snapshot().runState)
  })
})

describe('生产入口：上下文与成本', () => {
  it('静态前缀带验收契约与 Skills 索引，Revision 记录 skills/tools', async () => {
    const h = await harness({
      turns: [{ text: 'DONE' }],
      prepare: (root) => {
        const dir = join(root, '.agents', 'skills', 'mcu-review')
        mkdirSync(dir, { recursive: true })
        writeFileSync(
          join(dir, 'SKILL.md'),
          '---\nname: mcu-review\ndescription: Review MCU C changes\n---\n\nREVIEW_BODY_MARKER\n',
          'utf8',
        )
      },
    })
    expect(await h.bridge.prompt('看下代码')).toBe(true)

    const prompt = systemText(h.fake.requests[0])
    expect(prompt).toContain('Contract: contract.desktop')
    expect(prompt).toContain('has-main')
    expect(prompt).toContain('report_completion with contractId "contract.desktop"')
    expect(prompt).toContain('mcu-review')
    expect(prompt).not.toContain('REVIEW_BODY_MARKER')

    const revisionsDir = join(h.root, '.mcu-desktop', 'revisions')
    const [file] = readdirSync(revisionsDir)
    expect(file).toMatch(/^rev-[0-9a-f]{16}\.json$/)
    const revision = JSON.parse(readFileSync(join(revisionsDir, file as string), 'utf8')) as {
      snapshot: { skills: Array<{ name: string }>; tools: Array<{ name: string }>; systemPrompt: string }
    }
    expect(revision.snapshot.skills.map((skill) => skill.name)).toEqual(['mcu-review'])
    expect(revision.snapshot.tools.map((tool) => tool.name)).toContain('report_completion')
    expect(revision.snapshot.systemPrompt).toContain('Contract: contract.desktop')
  })

  it('契约要求成本预算但模型没有价目：拒绝装配，不假装预算有效', async () => {
    const h = await harness({
      turns: [{ text: 'DONE' }],
      contract: { ...PASSING_CONTRACT, budget: { maxCost: 0.01 } },
    })
    expect(h.bridge.snapshot().session.status).toBe('failed')
    expect(h.bridge.snapshot().session.error).toContain('cost budget requires model pricing')
    expect(await h.bridge.prompt('跑一下')).toBe(false)
  })

  it('配置价目后成本不再是固定零，预算门禁可通过装配', async () => {
    const h = await harness({
      turns: [{ text: 'DONE' }],
      contract: { ...PASSING_CONTRACT, budget: { maxCost: 0.01 } },
      model: {
        ...FAKE_MODEL,
        price: { input: 3, output: 15, cacheRead: 0.3, cacheWrite: 3.75 },
      },
    })
    expect(h.bridge.snapshot().session.status).toBe('ready')
    expect(await h.bridge.prompt('跑一下')).toBe(true)
  })
})

describe('生产入口：MCP 连续提交', () => {
  it('配置 MCP 后连续两次提交都可用：注册表只登记一次，模型请求真实发生', async () => {
    const serverPath = join(process.cwd(), 'packages', 'mcp-client', 'tests', 'fixtures', 'stdio-server.mjs')
    const h = await harness({
      turns: [
        { toolCalls: [{ id: 'mcp-1', name: 'mcp__fixture__echo', arguments: { text: 'first' } }] },
        { text: 'FIRST-DONE' },
        { toolCalls: [{ id: 'mcp-2', name: 'mcp__fixture__echo', arguments: { text: 'second' } }] },
        { text: 'SECOND-DONE' },
      ],
      mcpServers: [{
        id: 'fixture',
        command: process.execPath,
        args: [serverPath],
        trusted: true,
      }],
    })

    expect(h.bridge.snapshot().session).toMatchObject({ status: 'ready', mode: 'task' })
    expect(h.bridge.snapshot().session.error).toBeUndefined()
    expect(h.bridge.snapshot().mcp).toMatchObject([{ id: 'fixture', status: 'connected' }])

    const first = h.bridge.prompt('调用 MCP 一次')
    await approveFirst(h.bridge)
    expect(await first).toBe(true)
    expect(h.fake.requests.length).toBeGreaterThan(0)
    expect(eventsOf(h.root, h.sessionId, 'tool.completed').some((payload) => (
      payload.toolName === 'mcp__fixture__echo' && payload.status === 'ok'
    ))).toBe(true)

    // 第二次提交会新建 Run，但复用同一注册表：不能出现 duplicate tool。
    const second = h.bridge.prompt('再调用一次')
    await approveFirst(h.bridge)
    expect(await second).toBe(true)
    expect(h.bridge.snapshot().session.error).toBeUndefined()
    expect(eventsOf(h.root, h.sessionId, 'tool.dispatched').filter((payload) => payload.toolName === 'mcp__fixture__echo')).toHaveLength(2)
  })

  it('chat 模式拒绝 MCP 配置：只读会话不得挂外部副作用', async () => {
    const h = await harness({
      turns: [{ text: 'DONE' }],
      mode: 'chat',
      omitContract: true,
      mcpServers: [{ id: 'fixture', command: process.execPath, args: ['-e', ''], trusted: true }],
    })
    expect(h.bridge.snapshot().session.status).toBe('failed')
    expect(h.bridge.snapshot().session.error).toContain('chat mode does not support mcp tools')
  })
})

describe('生产入口：人工验收', () => {
  it('Verifier 通过 + humanGate：停在 awaiting_human_verification，确认后才 done', async () => {
    const h = await harness({
      contract: { ...PASSING_CONTRACT, humanGate: true },
      turns: [
        {
          toolCalls: [{
            id: 'report-human',
            name: 'report_completion',
            arguments: { contractId: 'contract.desktop', summary: '完成', evidenceRefs: [] },
          }],
        },
        { text: 'DONE' },
      ],
    })

    expect(await h.bridge.prompt('完成并上报')).toBe(true)
    expect(h.bridge.snapshot().runState).toBe('awaiting_human_verification')
    expect(h.bridge.snapshot().verification).toMatchObject({ verdict: 'passed' })
    // 人工通过前不允许下一次提交插队。
    expect(await h.bridge.prompt('再来一个')).toBe(false)

    expect(h.bridge.human('approved')).toBe(true)
    expect(h.bridge.snapshot().runState).toBe('done')
    expect(h.bridge.human('approved')).toBe(false)
  })

  it('人工拒绝把通过的结论收敛为 failed，不能在 failed 上再确认', async () => {
    const h = await harness({
      contract: { ...PASSING_CONTRACT, humanGate: true },
      turns: [
        {
          toolCalls: [{
            id: 'report-reject',
            name: 'report_completion',
            arguments: { contractId: 'contract.desktop', summary: '完成', evidenceRefs: [] },
          }],
        },
        { text: 'DONE' },
      ],
    })
    expect(await h.bridge.prompt('完成并上报')).toBe(true)
    expect(h.bridge.snapshot().runState).toBe('awaiting_human_verification')

    expect(h.bridge.human('rejected')).toBe(true)
    expect(h.bridge.snapshot().runState).toBe('failed')
    expect(h.bridge.human('approved')).toBe(false)
  })

  it('人工验收阶段点停止：状态收敛为 cancelled，下一次提交可以开始新 Run', async () => {
    const h = await harness({
      contract: { ...PASSING_CONTRACT, humanGate: true },
      turns: [
        {
          toolCalls: [{
            id: 'report-abort',
            name: 'report_completion',
            arguments: { contractId: 'contract.desktop', summary: '完成', evidenceRefs: [] },
          }],
        },
        { text: 'DONE' },
        { text: 'SECOND' },
      ],
    })
    expect(await h.bridge.prompt('第一轮')).toBe(true)
    expect(h.bridge.snapshot().runState).toBe('awaiting_human_verification')

    expect(await h.bridge.abort()).toBe(true)
    expect(h.bridge.snapshot().runState).toBe('cancelled')
    expect(h.bridge.activeTasks()).toEqual([])

    expect(await h.bridge.prompt('第二轮')).toBe(true)
    expect(h.bridge.snapshot().session.runId).toBe('run-1-r2')
  })
})

describe('生产入口：关闭与 Session 隔离', () => {
  it('提交在打开 Run 途中关闭：dispose 返回后不再发模型请求', async () => {
    const h = await harness({ turns: [{ text: 'DONE' }] })
    const pending = h.bridge.prompt('这个任务不该发出去')
    await h.bridge.dispose()

    expect(await pending).toBe(false)
    expect(h.fake.requests).toHaveLength(0)
    expect(h.bridge.activeTasks()).toEqual([])
    expect(h.bridge.snapshot().runState).toBe('idle')
  })

  it('同一工作区的不同 Session 不共享对话历史', async () => {
    const shared = workspace()
    const first = await harness({
      root: shared.root,
      sessionId: 'alpha',
      runId: 'run-alpha',
      turns: [{ text: 'ALPHA-REPLY' }],
    })
    expect(await first.bridge.prompt('ALPHA-SECRET')).toBe(true)
    await first.bridge.dispose()

    const second = await harness({
      root: shared.root,
      sessionId: 'beta',
      runId: 'run-beta',
      turns: [{ text: 'BETA-REPLY' }],
    })
    expect(await second.bridge.prompt('BETA-ONLY')).toBe(true)

    const request = JSON.stringify(second.fake.requests)
    expect(request).toContain('BETA-ONLY')
    expect(request).not.toContain('ALPHA-SECRET')
    // 会话文件也必须是两份：按 sessionId 稳定映射，而不是共用一个 session.jsonl。
    expect(readdirSync(join(shared.root, '.mcu-desktop', 'agent', 'sessions'))).toHaveLength(2)
  })

  it('重启复用显式 Run ID：上次活跃的 Run 被标 interrupted，新任务不复用旧状态', async () => {
    const shared = workspace()
    const store = SemanticEventStore.open(join(shared.root, '.mcu-desktop', 'events'))
    store.append('s1', 'run.started', { runId: 'run-1', mode: 'task' })
    store.append('s1', 'run.state_changed', { runId: 'run-1', from: 'running', to: 'awaiting_approval' })

    const h = await harness({
      root: shared.root,
      sessionId: 's1',
      runId: 'run-1',
      turns: [{ text: 'DONE' }],
    })
    expect(h.bridge.snapshot().recovery.orphanRuns).toEqual(['run-1'])

    const states = store.read('s1')
      .filter((event) => event.type === 'run.state_changed')
      .map((event) => event.payload as Record<string, unknown>)
    expect(states.some((payload) => payload.runId === 'run-1' && payload.to === 'interrupted')).toBe(true)

    expect(await h.bridge.prompt('重启后的新任务')).toBe(true)
    const starts = eventsOf(shared.root, 's1', 'run.started')
    expect(starts.filter((payload) => payload.runId === 'run-1')).toHaveLength(2)
    expect(h.bridge.snapshot().runState).toBe('awaiting_user')
  })
})

describe('生产入口：chat 模式', () => {
  it('chat 模式不进入 Verifier，模型回复进入 transcript，只暴露只读工具', async () => {
    const h = await harness({
      mode: 'chat',
      omitContract: true,
      turns: [{ text: 'CHAT-REPLY' }],
    })
    expect(h.bridge.snapshot().session).toMatchObject({ status: 'ready', mode: 'chat' })

    expect(await h.bridge.prompt('解释一下这个仓库')).toBe(true)
    expect(h.bridge.snapshot().runState).toBe('done')
    expect(h.bridge.snapshot().transcript.map((message) => message.text)).toEqual([
      '解释一下这个仓库',
      'CHAT-REPLY',
    ])
    expect(eventsOf(h.root, h.sessionId, 'verifier.completed')).toEqual([])

    const system = systemText(h.fake.requests[0])
    expect(system).toContain('read-only coding assistant')
    expect(system).not.toContain('report_completion')
    expect(system).not.toContain('propose_edit')
  })
})

describe('生产入口：构建投影与输出缓存', () => {
  const BUILD_CONTRACT = {
    id: 'contract.build',
    version: 1,
    items: [{
      id: 'build',
      description: '指定构建命令退出码为 0',
      required: true,
      tier: 'gate',
      check: { kind: 'command', commandId: 'node build.mjs', exitCode: 0 },
    }],
  }

  it('指定命令执行后 build=passed，日志按执行 ID 读取', async () => {
    const h = await harness({
      contract: BUILD_CONTRACT,
      turns: [
        {
          toolCalls: [{
            id: 'build-1',
            name: 'exec_command',
            arguments: { command: 'node', args: ['build.mjs'] },
          }],
        },
        { text: 'DONE' },
      ],
      prepare: (root) => writeFileSync(join(root, 'build.mjs'), "console.log('built ok')\n", 'utf8'),
    })

    const pending = h.bridge.prompt('构建固件')
    const approval = await waitFor(() => h.bridge.snapshot().pending[0], 'build approval')
    expect(approval).toMatchObject({ runId: 'run-1', command: 'node' })
    expect(h.bridge.decide(approval.id, 'approved')).toBe(true)
    await pending

    const build = h.bridge.snapshot().build
    expect(build).toMatchObject({ runId: 'run-1', status: 'passed', exitCode: 0, command: 'node' })
    expect(build?.executionId).toBeDefined()
    const log = h.bridge.buildLog('run-1', build?.executionId ?? '')
    expect(log?.stdout).toContain('built ok')
    expect(log?.truncated).toBe(false)
    // 换一个 Run 查同一执行：本实例只服务当前 Run。
    expect(h.bridge.buildLog('run-2', build?.executionId ?? '')).toBeUndefined()
  })

  it('审批前解析不到可执行文件：build=unavailable，且没有审批与派发', async () => {
    const emptyPath = temp('mcu-empty-path-')
    const h = await harness({
      contract: BUILD_CONTRACT,
      env: { MCU_TRUSTED_PATH: emptyPath },
      turns: [
        {
          toolCalls: [{
            id: 'build-1',
            name: 'exec_command',
            arguments: { command: 'node', args: ['build.mjs'] },
          }],
        },
        { text: 'DONE' },
      ],
    })

    await h.bridge.prompt('构建固件')
    const build = await waitFor(() => h.bridge.snapshot().build, 'build state')
    expect(build).toMatchObject({ status: 'unavailable', reason: { code: 'command-not-found' } })
    expect(h.bridge.snapshot().pending).toHaveLength(0)
    expect(eventsOf(h.root, h.sessionId, 'tool.dispatched')).toHaveLength(0)
  })
})
