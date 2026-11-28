import { thinkingLevelsOf } from '@agent-desktop/runtime-pi'
/**
 * 批次 1 Host 层快速回归（计划 §9）：用 mcu-blink 夹具 + 离线 provider 的固定工具调用，
 * 走真实的「审批 → tool.dispatched → spawn → tool.completed → 构建投影 → Verifier」链。
 * 固定响应打在 provider 边界，不 mock IPC / Proposal / Verifier / 执行器。
 *
 * 边界：Host 快速回归聚焦构建链。完整 A1/A5 的「源码改动必须发生在 Run 内」
 * 需要模型走 propose_edit → apply_edit，属桌面 E2E 范围；这里由 prepare 预置已改源码，
 * 并在用例名与文档中明确标注，不把预置改动当成 workspace-change 的证据。
 */

import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { SemanticEventStore } from '@agent-desktop/event-store'
import { afterEach, describe, expect, it } from 'vitest'
import { createHostService, type HostService } from '../src/service.ts'
import { createFakeModel, type FakeModelHandle, type FakeTurn } from '../../../packages/runtime-pi/tests/fake-provider.ts'

const here = dirname(fileURLToPath(import.meta.url))
const FIXTURE = resolve(here, '../../../tests/fixtures/mcu-blink')
const SESSION = 's-build-chain'
const CONTRACT_ID = 'mcu-blink-batch1'
const FAKE_MODEL = { providerId: 'fake-provider', modelId: 'fake-model', api: 'anthropic-messages' }

const roots: string[] = []
const services: HostService[] = []
const models: FakeModelHandle[] = []

const temp = (prefix: string): string => {
  const root = mkdtempSync(join(tmpdir(), prefix))
  roots.push(root)
  return root
}

/** 模拟「写盘已完成」：把夹具源码改成契约期望的新延时调用。 */
const applySourceEdit = (root: string): void => {
  const path = join(root, 'src', 'main.c')
  writeFileSync(path, readFileSync(path, 'utf8').replace('delay(100);', 'delay_ms(100);'), 'utf8')
}

interface Harness {
  root: string
  service: HostService
}

async function harness(options: {
  turns: readonly FakeTurn[]
  prepare?: (root: string) => void
  env?: NodeJS.ProcessEnv
}): Promise<Harness> {
  const root = temp('mcu-build-chain-')
  cpSync(FIXTURE, root, { recursive: true })
  options.prepare?.(root)
  const fake = await createFakeModel(options.turns)
  models.push(fake)
  const service = createHostService(
    {
      workspaceRoot: root,
      contractPath: join(root, 'harness.contract.json'),
      sessionId: SESSION,
      runId: 'run-1',
      model: FAKE_MODEL,
    },
    { MCU_COMMAND_ALLOWLIST: 'node', MCU_STATE_ROOT: join(root, '.mcu-desktop'), ...options.env },
    {
      createModel: async () => ({
        runtime: fake.runtime,
        model: fake.model,
        config: FAKE_MODEL,
        costKnown: false, thinkingLevels: thinkingLevelsOf(fake.model),
        dispose: () => fake.dispose(),
      }),
    },
  )
  services.push(service)
  await service.start()
  return { root, service }
}

/** 真实审批台：Host 每次推出待审批项时同步批准，测试不构造审批内容。 */
async function drive(service: HostService): Promise<{ accepted: boolean; approvals: string[] }> {
  const seen = new Set<string>()
  const approvals: string[] = []
  const unsubscribe = service.subscribe((snapshot) => {
    for (const item of snapshot.pending) {
      if (seen.has(item.id)) continue
      seen.add(item.id)
      approvals.push(item.id)
      expect(service.decide(item.id, 'approved')).toBe(true)
    }
  })
  try {
    const accepted = await service.prompt('跑通固件构建并请求验收')
    return { accepted, approvals }
  } finally {
    unsubscribe()
  }
}

function events(root: string, type: string): Array<Record<string, unknown>> {
  return SemanticEventStore.open(join(root, '.mcu-desktop', 'events'))
    .read(SESSION)
    .filter((event) => event.type === type)
    .map((event) => event.payload as Record<string, unknown>)
}

const exec = (id: string, args: string[]) => ({
  toolCalls: [{ id, name: 'exec_command', arguments: { command: 'node', args } }],
})
const report = () => ({
  toolCalls: [{
    id: 'report-1',
    name: 'report_completion',
    arguments: { contractId: CONTRACT_ID, summary: '构建链已执行', evidenceRefs: [] },
  }],
})

afterEach(async () => {
  for (const service of services.splice(0)) await service.dispose()
  for (const model of models.splice(0)) model.dispose()
  for (const root of roots.splice(0)) {
    try {
      rmSync(root, { recursive: true, force: true })
    } catch {
      // 宿主删除保护可能拦截
    }
  }
})

describe('A1 构建链：指定命令真实执行并产出可核对证据', () => {
  it('node build.mjs 退出 0 → 构建投影 passed、日志按 executionId 可读、Verifier 的 build 项通过', async () => {
    const { root, service } = await harness({
      prepare: applySourceEdit,
      turns: [exec('exec-build', ['build.mjs']), report(), { text: 'DONE' }],
    })
    const { accepted, approvals } = await drive(service)
    expect(accepted).toBe(true)
    expect(approvals).toHaveLength(1)

    const snapshot = service.snapshot()
    expect(snapshot.build).toMatchObject({ status: 'passed', exitCode: 0, command: 'node', args: ['build.mjs'] })
    expect(snapshot.build?.executionId).toBeTruthy()
    const log = service.buildLog('run-1', snapshot.build?.executionId ?? '')
    expect(log?.stdout).toContain('MCU_BLINK_BUILD_OK src/main.c')

    const dispatched = events(root, 'tool.dispatched')
    const completed = events(root, 'tool.completed')
    expect(dispatched).toHaveLength(1)
    expect(completed.some((payload) => payload['status'] === 'applied' && payload['exitCode'] === 0)).toBe(true)
    const results = service.snapshot().verification
    expect(results?.unmetItems ?? []).not.toContain('build')
    expect(readFileSync(join(root, 'src', 'main.c'), 'utf8')).toContain('delay_ms(100);')
  })
})

describe('A5：构建单独失败时不能判完成', () => {
  it('force-build-failure → 非零退出、固定诊断入日志、build 未达且无 done', async () => {
    const { root, service } = await harness({
      prepare: (workspace) => {
        applySourceEdit(workspace)
        writeFileSync(join(workspace, 'fixtures', 'force-build-failure'), '', 'utf8')
      },
      turns: [exec('exec-build', ['build.mjs']), report(), { text: 'DONE' }],
    })
    const { accepted } = await drive(service)
    expect(accepted).toBe(true)

    const snapshot = service.snapshot()
    expect(snapshot.build?.status).toBe('failed')
    expect(snapshot.build?.exitCode).not.toBe(0)
    const log = service.buildLog('run-1', snapshot.build?.executionId ?? '')
    expect(log?.stderr).toContain('MCU_BLINK_BUILD_FAILED forced by fixtures/force-build-failure')
    expect(snapshot.verification?.unmetItems).toContain('build')
    expect(snapshot.verification?.verdict).not.toBe('passed')
    expect(events(root, 'run.state_changed').some((payload) => payload['to'] === 'done')).toBe(false)
  })
})

describe('A7：工具链缺失时不可执行也不产生审批', () => {
  it('MCU_TRUSTED_PATH 指向空目录 → unavailable / command-not-found，无审批与派发', async () => {
    const emptyPath = temp('mcu-trusted-empty-')
    const { root, service } = await harness({
      prepare: applySourceEdit,
      env: { MCU_TRUSTED_PATH: emptyPath },
      turns: [exec('exec-build', ['build.mjs']), { text: 'DONE' }],
    })
    const { approvals } = await drive(service)

    const snapshot = service.snapshot()
    expect(snapshot.build).toMatchObject({ status: 'unavailable' })
    expect(snapshot.build?.reason?.code).toBe('command-not-found')
    expect(snapshot.build?.executionId).toBeUndefined()
    expect(approvals).toHaveLength(0)
    expect(snapshot.pending).toHaveLength(0)
    expect(events(root, 'tool.dispatched')).toHaveLength(0)
  })
})

describe('A10：无关命令不满足构建门禁', () => {
  it('node tools/noop.mjs 真实退出 0 但不改变构建状态，Verifier 不通过', async () => {
    const { root, service } = await harness({
      turns: [exec('exec-noop', ['tools/noop.mjs']), report(), { text: 'DONE' }],
    })
    const { accepted, approvals } = await drive(service)
    expect(accepted).toBe(true)
    expect(approvals).toHaveLength(1)

    const snapshot = service.snapshot()
    expect(snapshot.build).toBeUndefined()
    expect(snapshot.verification?.unmetItems).toContain('build')
    expect(snapshot.verification?.verdict).not.toBe('passed')
    expect(events(root, 'run.state_changed').some((payload) => payload['to'] === 'done')).toBe(false)

    const dispatched = events(root, 'tool.dispatched')
    expect(dispatched).toHaveLength(1)
    expect(dispatched[0]?.['toolCallId']).toBe('exec-noop')
    const completed = events(root, 'tool.completed')
    expect(completed.some((payload) => payload['status'] === 'applied' && payload['exitCode'] === 0)).toBe(true)
    // 按 toolCallId 缓存的真实输出：noop 确实跑过，而指定构建没有任何执行记录。
    expect(service.buildLog('run-1', 'exec-noop')?.stdout).toContain('MCU_BLINK_NOOP_OK')
    expect(service.buildLog('run-1', 'exec-build')).toBeUndefined()
    expect(snapshot.build).toBeUndefined()
  })
})
