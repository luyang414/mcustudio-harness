import { thinkingLevelsOf } from '@agent-desktop/runtime-pi'
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { SemanticEventStore } from '@agent-desktop/event-store'
import { afterEach, describe, expect, it } from 'vitest'
import { contractPrompt, createDemoService, createHostService, createHostServiceFromEnv, type HostService } from '../src/service.ts'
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

function workspace(): { root: string; contractPath: string } {
  const root = temp('mcu-desktop-app-')
  mkdirSync(join(root, 'src'), { recursive: true })
  writeFileSync(join(root, 'src', 'main.c'), 'void main(void) {}\n', 'utf8')
  const contractPath = join(root, 'contract.json')
  writeFileSync(contractPath, JSON.stringify({
    id: 'contract.desktop',
    version: 1,
    items: [{ id: 'changed', description: '有改动', required: true, check: { kind: 'workspace-change' } }],
  }), 'utf8')
  return { root, contractPath }
}

/** 离线 provider：装配真实 Pi 会话，但不发网络请求。 */
function fakeModel(turns: Parameters<typeof createFakeModel>[0] = [{ text: 'DONE' }]) {
  return async () => {
    const fake = await createFakeModel(turns)
    models.push(fake)
    return {
      runtime: fake.runtime,
      model: fake.model,
      config: { providerId: 'fake-provider', modelId: 'fake-model', api: 'anthropic-messages' },
      costKnown: true, thinkingLevels: thinkingLevelsOf(fake.model),
      dispose: () => fake.dispose(),
    }
  }
}

const FAKE_MODEL = { providerId: 'fake-provider', modelId: 'fake-model', api: 'anthropic-messages' }

function bridge(
  options: { root: string; contractPath: string },
  deps: Parameters<typeof createHostService>[2] = {},
  model: Parameters<typeof createHostService>[0]['model'] = undefined,
): HostService {
  const created = createHostService({
    workspaceRoot: options.root,
    contractPath: options.contractPath,
    sessionId: 's1',
    runId: 'run-1',
    ...(model === undefined ? {} : { model }),
  }, { MCU_COMMAND_ALLOWLIST: 'node', MCU_STATE_ROOT: join(options.root, '.mcu-desktop') }, deps)
  bridges.push(created)
  return created
}

describe('验收契约前缀', () => {
  it('列出验收项、层级与非必需标记，并要求用正确 contractId 上报', () => {
    const prompt = contractPrompt({
      id: 'contract.x',
      version: 2,
      items: [
        { id: 'gate-1', description: '必须通过', required: true, tier: 'gate', check: { kind: 'workspace-change', minChangedFiles: 1 } },
        { id: 'goal-1', description: '目标项', required: false, tier: 'goal', check: { kind: 'workspace-change', minChangedFiles: 1 } },
      ],
    })
    expect(prompt).toContain('Contract: contract.x (version 2)')
    expect(prompt).toContain('- gate-1 [gate]: 必须通过')
    expect(prompt).toContain('- goal-1 [goal]（非必需）')
    expect(prompt).toContain('report_completion with contractId "contract.x"')
    expect(contractPrompt({ id: 'c', version: 1, items: [] })).toContain('- (no items)')
  })
})

describe('HostService', () => {
  it('演示桥不产生真实副作用，也没有“运行中”的假任务', async () => {
    const demo = createDemoService()
    bridges.push(demo)
    const snapshots: boolean[] = []
    const unsubscribe = demo.subscribe((snapshot) => snapshots.push(snapshot.connected))
    expect(demo.mode).toBe('demo')
    const before = demo.snapshot()
    expect(before).toMatchObject({ connected: false, runState: 'running' })
    expect(before.session).toMatchObject({ status: 'idle', reason: 'demo' })
    expect(before.pending).toHaveLength(1)
    expect(before.enforcement).toMatchObject({ level: 'degraded' })
    expect(demo.activeTasks()).toEqual([])
    expect(await demo.prompt('x')).toBe(false)
    expect(await demo.abort()).toBe(false)

    expect(demo.decide('missing', 'approved')).toBe(false)
    expect(demo.decide(before.pending[0]!.id, 'approved')).toBe(true)
    expect(demo.snapshot().pending).toHaveLength(0)
    expect(demo.snapshot().runState).toBe('awaiting_verification')
    expect(demo.snapshot().verification?.verdict).toBe('passed')
    expect(snapshots).toContain(false)

    unsubscribe()
    await demo.dispose()
    await demo.dispose()
  })

  it('没有模型配置时进入 idle：不伪装 running，也不产生任务', async () => {
    const created = bridge(workspace())
    await created.start()
    const snapshot = created.snapshot()
    expect(created.mode).toBe('workspace')
    expect(snapshot.connected).toBe(true)
    expect(snapshot.runState).toBe('idle')
    expect(snapshot.session).toEqual({ status: 'idle', mode: 'task', reason: 'model-not-configured' })
    expect(snapshot.enforcement.level).toBe('denied')
    expect(created.activeTasks()).toEqual([])
    expect(await created.prompt('hi')).toBe(false)
    expect(await created.abort()).toBe(false)
  })

  it('装配失败只体现在快照里，窗口仍可用', async () => {
    const root = temp('mcu-desktop-bad-')
    const contractPath = join(root, 'contract.json')
    writeFileSync(contractPath, '{not json', 'utf8')
    const created = bridge({ root, contractPath }, { createModel: fakeModel() }, FAKE_MODEL)
    await created.start()
    expect(created.snapshot().session.status).toBe('failed')
    expect(created.snapshot().session.error).toContain('JSON')
    expect(created.snapshot().runState).toBe('idle')
    expect(created.activeTasks()).toEqual([])
  })

  it('真实装配：模型会话就绪，prompt 在途时被退出查询看见，结束后收敛为 awaiting_user', async () => {
    const created = bridge(workspace(), { createModel: fakeModel([{ text: 'DONE' }]) }, FAKE_MODEL)
    await created.start()
    const ready = created.snapshot()
    expect(ready.session.status).toBe('ready')
    expect(ready.session.runId).toBe('run-1')
    expect(ready.session.revisionRef).toMatch(/^rev-[0-9a-f]{16}$/)
    // 只装配了 Host：还没有任务，就没有 Run。
    expect(ready.runState).toBe('idle')
    expect(created.activeTasks()).toEqual([])
    expect(await created.abort()).toBe(false)

    const pending = created.prompt('只回复 DONE')
    const during = created.activeTasks()
    // 打开 Run 是异步的：在途查询先看到 starting，随后进入 running/终态。
    expect(during).toEqual([{ sessionId: 's1', runId: 'run-1', state: 'starting' }])
    expect(await pending).toBe(true)

    // 模型自然停下且未上报完成：收敛到 awaiting_user，不判成功。
    expect(created.snapshot().runState).toBe('awaiting_user')
    expect(created.activeTasks()).toEqual([])
    // 有 Run 之后可以请求取消（已收敛时是 no-op）。
    expect(await created.abort()).toBe(true)
  })

  it('启动恢复：上次遗留的孤儿 Run 与结果未知的执行进入快照，且不自动重跑', async () => {
    const options = workspace()
    const events = SemanticEventStore.open(join(options.root, '.mcu-desktop', 'events'))
    events.append('s1', 'run.started', { runId: 'old-run', mode: 'task' })
    events.append('s1', 'tool.dispatched', {
      runId: 'old-run',
      toolCallId: 'c-old',
      toolName: 'exec_command',
      command: 'node',
    })

    const created = bridge(options, { createModel: fakeModel([{ text: 'DONE' }]) }, FAKE_MODEL)
    await created.start()
    expect(created.snapshot().recovery.orphanRuns).toEqual(['old-run'])
    expect(created.snapshot().recovery.unknownExecutions).toEqual(['c-old'])
    // 孤儿 Run 被收敛为 interrupted，而不是被当成仍在运行。
    const states = events.read('s1')
      .filter((event) => event.type === 'run.state_changed')
      .map((event) => event.payload as Record<string, unknown>)
    expect(states.some((payload) => payload.runId === 'old-run' && payload.to === 'interrupted')).toBe(true)
  })

  it('工作区模式写入 Host 自有目录与会话文件，Revision 落盘', async () => {
    const options = workspace()
    const created = bridge(options, { createModel: fakeModel([{ text: 'DONE' }]) }, FAKE_MODEL)
    await created.start()
    expect(await created.prompt('hello')).toBe(true)
    const stateRoot = join(options.root, '.mcu-desktop')
    expect(readdirSync(join(stateRoot, 'revisions')).length).toBeGreaterThan(0)
  })

  it('start / dispose 幂等；没有 Run 时 decide 返回 false', async () => {
    const created = bridge(workspace(), { createModel: fakeModel() }, FAKE_MODEL)
    await created.start()
    await created.start()
    expect(created.snapshot().session.status).toBe('ready')
    expect(created.decide('no-such-approval', 'approved')).toBe(false)
    await created.dispose()
    await created.dispose()
    expect(created.snapshot().runState).toBe('idle')
    expect(await created.prompt('after dispose')).toBe(false)
  })

  it('默认工厂：无配置回退演示模式；显式 demo 优先', async () => {
    const none = createHostServiceFromEnv({})
    const forced = createHostServiceFromEnv({ MCU_DESKTOP_DEMO: '1', MCU_WORKSPACE_ROOT: 'ignored' })
    const options = workspace()
    const real = createHostServiceFromEnv({
      MCU_WORKSPACE_ROOT: options.root,
      MCU_CONTRACT_PATH: options.contractPath,
    })
    const blankMcp = createHostServiceFromEnv({
      MCU_WORKSPACE_ROOT: options.root,
      MCU_SESSION_MODE: 'chat',
      MCU_MCP_CONFIG: '   ',
    })
    bridges.push(blankMcp)
    expect(blankMcp.mode).toBe('workspace')
    bridges.push(none, forced, real)
    expect(none.mode).toBe('demo')
    expect(forced.mode).toBe('demo')
    expect(real.mode).toBe('workspace')
  })
})
