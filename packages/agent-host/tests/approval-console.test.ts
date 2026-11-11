import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { SemanticEventStore } from '@agent-desktop/event-store'
import { PolicyEngine } from '@agent-desktop/policy-engine'
import { ProposalStore } from '@agent-desktop/proposal-store'
import { toolsForMode } from '@agent-desktop/tool-registry'
import type { SuccessContract } from '@agent-desktop/verifier'
import { afterEach, describe, expect, it } from 'vitest'
import { createDesktopController, type DesktopController } from '../src/index.ts'

const DIFF = '--- a/src/main.c\n+++ b/src/main.c\n@@ -1,3 +1,3 @@\n void main(void) {\n-  delay(100);\n+  delay_ms(100);\n }\n'

const contract: SuccessContract = {
  id: 'contract.desktop',
  version: 1,
  items: [
    { id: 'patched', description: '文件已写入', required: true, tier: 'gate', check: { kind: 'file', path: 'src/main.c', contains: 'delay_ms(100)' } },
  ],
}

const roots: string[] = []
const controllers: DesktopController[] = []
const temp = (prefix: string) => {
  const root = mkdtempSync(join(tmpdir(), prefix))
  roots.push(root)
  return root
}

afterEach(() => {
  for (const controller of controllers.splice(0)) controller.dispose()
  for (const root of roots.splice(0)) {
    try {
      rmSync(root, { recursive: true, force: true })
    } catch {
      // 宿主删除保护可能拦截
    }
  }
})

function setup() {
  const workspace = temp('mcu-desktop-ws-')
  mkdirSync(join(workspace, 'src'), { recursive: true })
  const file = join(workspace, 'src/main.c')
  writeFileSync(file, 'void main(void) {\n  delay(100);\n}\n', 'utf8')
  const controller = createDesktopController({
    workspaceRoot: workspace,
    sessionId: 's1',
    runId: 'run-1',
    events: SemanticEventStore.open(temp('mcu-desktop-evt-')),
    proposals: ProposalStore.open(temp('mcu-desktop-prop-')),
    policy: new PolicyEngine(toolsForMode('task'), { workspaceRoot: workspace }),
    registry: toolsForMode('task'),
    commandAllowlist: ['node'],
    contract,
    commandSandbox: {
      allowDegraded: true,
      capability: { available: false, platform: 'win32', ffi: false, reason: 'no acl' },
    },
  })
  controllers.push(controller)
  return { workspace, file, controller }
}

async function waitFor<T>(probe: () => T | undefined, timeoutMs = 3000): Promise<T> {
  const deadline = Date.now() + timeoutMs
  for (;;) {
    const value = probe()
    if (value !== undefined) return value
    if (Date.now() >= deadline) throw new Error('timed out waiting for condition')
    await new Promise((done) => setTimeout(done, 10))
  }
}

function propose(controller: DesktopController) {
  return controller.composition.handlers.propose({
    path: 'src/main.c',
    diff: DIFF,
    expiresAt: new Date(Date.now() + 60_000).toISOString(),
  }, { toolCallId: 'propose-1', signal: undefined }) as { proposalId: string; diffHash: string; preconditionHash: string | null }
}

describe('Desktop 审批台：ApprovalConsole', () => {
  it('审批队列暴露真实 diff/路径，批准后执行并更新快照', async () => {
    const { file, controller } = setup()
    const seen: number[] = []
    const unsubscribe = controller.subscribe((snapshot) => seen.push(snapshot.pending.length))
    const proposal = propose(controller)
    // 真实 Pi 路径：tool_call 钩子先经 broker.gate 审批，批准后才进入 apply。
    const gate = controller.composition.broker.gate.request(
      controller.composition.broker.descriptor.describe(
        { proposalId: proposal.proposalId, diffHash: proposal.diffHash, preconditionHash: proposal.preconditionHash },
        'apply_edit',
        'apply-1',
      ),
    )
    const pending = await waitFor(() => controller.snapshot().pending[0])
    expect(pending).toMatchObject({ proposalId: proposal.proposalId, toolName: 'apply_edit', paths: ['src/main.c'] })
    expect(pending.diff).toContain('delay_ms(100)')
    expect(controller.snapshot().enforcement).toMatchObject({ mode: 'workspace-write', level: 'degraded' })

    expect(controller.decide(pending.id, 'approved')).toBe(true)
    expect(await gate).toMatchObject({ status: 'approved' })
    const applied = await controller.composition.handlers.apply(
      { proposalId: proposal.proposalId, diffHash: proposal.diffHash, preconditionHash: proposal.preconditionHash },
      { toolCallId: 'apply-1', signal: undefined },
    )
    expect(applied).toMatchObject({ status: 'applied' })
    expect(readFileSync(file, 'utf8')).toContain('delay_ms(100)')
    expect(controller.snapshot().pending).toEqual([])
    expect(controller.decide(pending.id, 'approved')).toBe(false)
    expect(seen[seen.length - 1]).toBe(0)
    unsubscribe()
  })

  it('拒绝不写盘；dispose 时未决审批按拒绝收敛', async () => {
    const { file, controller } = setup()
    const proposal = propose(controller)
    const denied = controller.composition.broker.gate.request(
      controller.composition.broker.descriptor.describe(
        { proposalId: proposal.proposalId, diffHash: proposal.diffHash, preconditionHash: proposal.preconditionHash },
        'apply_edit',
        'apply-deny',
      ),
    )
    const pending = await waitFor(() => controller.snapshot().pending[0])
    controller.decide(pending.id, 'denied')
    expect(await denied).toMatchObject({ status: 'denied' })
    expect(readFileSync(file, 'utf8')).toContain('delay(100)')

    const second = propose(controller)
    const hanging = controller.composition.broker.gate.request(
      controller.composition.broker.descriptor.describe(
        { proposalId: second.proposalId, diffHash: second.diffHash, preconditionHash: second.preconditionHash },
        'apply_edit',
        'apply-dispose',
      ),
    )
    await waitFor(() => controller.snapshot().pending[0])
    controller.dispose()
    expect(await hanging).toMatchObject({ status: 'denied' })
    expect(readFileSync(file, 'utf8')).toContain('delay(100)')
  })

  it('审批超时/中止后条目自动撤销，不留死卡片', async () => {
    const { controller } = setup()
    const proposal = propose(controller)
    const abort = new AbortController()
    const gate = controller.composition.broker.gate.request(
      controller.composition.broker.descriptor.describe(
        { proposalId: proposal.proposalId, diffHash: proposal.diffHash, preconditionHash: proposal.preconditionHash },
        'apply_edit',
        'apply-abort',
      ),
      abort.signal,
    )
    await waitFor(() => controller.snapshot().pending[0])
    abort.abort()
    expect(await gate).toMatchObject({ status: 'aborted' })
    expect(controller.snapshot().pending).toEqual([])
  })

  it('审批条目按 expiresAt 自动过期并撤销', async () => {
    const { controller } = setup()
    const pending = controller.console.ask({
      proposalId: 'expiring',
      toolName: 'exec_command',
      diff: '',
      diffHash: 'h',
      paths: [],
      expiresAt: new Date(Date.now() + 40).toISOString(),
      command: 'node',
      args: ['--version'],
    })
    expect(controller.snapshot().pending).toHaveLength(1)
    await expect(pending).resolves.toBe('denied')
    expect(controller.snapshot().pending).toEqual([])
  })

  it('验证结论与变更文件进入快照', async () => {
    const { controller } = setup()
    const before = controller.snapshot()
    expect(before.verification).toBeUndefined()
    const verdict = await controller.composition.verifier.verify({ runId: 'run-1', attempt: 1 })
    expect(verdict.verdict).toBe('failed')
    expect(controller.snapshot().verification).toMatchObject({ verdict: 'failed', retryable: true })
    expect(controller.snapshot().changedFiles).toEqual(expect.any(Array))
  })

  it('MCP 审批展示服务器/工具/参数，快照带出服务器健康状态', async () => {
    const workspace = temp('mcu-desktop-mcp-')
    mkdirSync(join(workspace, 'src'), { recursive: true })
    const registry = toolsForMode('task')
    const source = {
      tools: [{
        name: 'mcp__fixture__echo',
        serverId: 'fixture',
        tool: 'echo',
        description: '回显',
        inputSchema: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'] },
      }],
      call: async () => ({ serverId: 'fixture', tool: 'echo', isError: false, content: ['hi'], durationMs: 1 }),
      health: () => [{ id: 'fixture', status: 'connected', toolCount: 1, serverName: 'mcu-fixture' }],
      revision: () => [{ name: 'fixture', configVersion: 'mcp-0123456789abcdef' }],
    }
    const controller = createDesktopController({
      workspaceRoot: workspace,
      sessionId: 's-mcp',
      runId: 'run-mcp',
      events: SemanticEventStore.open(temp('mcu-desktop-mcp-evt-')),
      proposals: ProposalStore.open(temp('mcu-desktop-mcp-prop-')),
      // 与 PolicyEngine 共用同一 registry：MCP 工具因此是 exec 类，而不是 unknown-tool。
      policy: new PolicyEngine(registry, { workspaceRoot: workspace }),
      registry,
      commandAllowlist: [],
      contract,
      mcp: source,
    })
    controllers.push(controller)

    const pending = controller.composition.broker.gate.request(
      controller.composition.broker.descriptor.describe({ text: 'hi' }, 'mcp__fixture__echo', 'mcp-call-1'),
    )
    const view = await waitFor(() => controller.snapshot().pending[0])
    expect(view).toMatchObject({
      toolName: 'mcp__fixture__echo',
      external: { server: 'fixture', tool: 'echo', arguments: '{"text":"hi"}' },
    })
    expect(controller.snapshot().mcp).toEqual([{ id: 'fixture', status: 'connected', toolCount: 1, serverName: 'mcu-fixture' }])

    controller.decide(view.id, 'denied')
    expect(await pending).toMatchObject({ status: 'denied' })
  })
})
