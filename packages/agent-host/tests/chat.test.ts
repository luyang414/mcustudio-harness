import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { replaySession, SemanticEventStore } from '@agent-desktop/event-store'
import { READ_ONLY_TOOL_NAMES } from '@agent-desktop/tool-registry'
import {
  ChatPolicyError,
  ChatRunController,
  DEFAULT_CHAT_POLICY,
  createHostComposition,
  scanOrphanRuns,
} from '../src/index.ts'
import { ApplyJournal } from '@agent-desktop/approval-service'
import { PolicyEngine } from '@agent-desktop/policy-engine'
import { ProposalStore } from '@agent-desktop/proposal-store'
import { toolsForMode } from '@agent-desktop/tool-registry'

const roots: string[] = []
const temp = (prefix: string) => {
  const root = mkdtempSync(join(tmpdir(), prefix))
  roots.push(root)
  return root
}

afterEach(() => {
  for (const root of roots.splice(0)) {
    try {
      rmSync(root, { recursive: true, force: true })
    } catch {
      // 宿主沙箱可能拦截删除
    }
  }
})

describe('ChatCompletionPolicy 轻量完成判据', () => {
  it('正常结束即 done，不产生 verifier.* 事件，不下发 awaiting_user', () => {
    const events = SemanticEventStore.open(temp('mcu-chat-'))
    const chat = new ChatRunController({ sessionId: 's1', runId: 'chat-1', events })
    chat.recordTurn()
    expect(chat.settle('model-finished')).toBe('done')
    expect(chat.state).toBe('done')
    const types = replaySession(events, 's1').timeline.map((entry) => entry.type)
    // run.started 只由真实 Pi 会话 agent_start 桥接写入，控制器不重复写。
    expect(types).not.toContain('run.started')
    expect(types).toContain('run.state_changed')
    expect(types.some((type) => type.startsWith('verifier.'))).toBe(false)
    expect(replaySession(events, 's1').summary.finalState).toBe('done')
    expect(events.verify('s1').ok).toBe(true)
  })

  it('chat 只读白名单：写/执行工具一律拒绝', () => {
    const chat = new ChatRunController({ sessionId: 's1', runId: 'chat-2', events: SemanticEventStore.open(temp('mcu-chat2-')) })
    for (const name of READ_ONLY_TOOL_NAMES) expect(() => chat.assertToolAllowed(name)).not.toThrow()
    for (const forbidden of ['apply_edit', 'propose_edit', 'exec_command', 'report_completion', 'write', 'edit', 'bash']) {
      expect(() => chat.assertToolAllowed(forbidden)).toThrow(ChatPolicyError)
    }
  })

  it('负向：policy 含写工具时拒绝创建', () => {
    expect(
      () => new ChatRunController({
        sessionId: 's1', runId: 'chat-3',
        events: SemanticEventStore.open(temp('mcu-chat3-')),
        policy: { ...DEFAULT_CHAT_POLICY, toolAllowlist: ['read', 'apply_edit'] },
      }),
    ).toThrow(/non-read-only tool/)
  })

  it('负向：非法预算参数被拒绝', () => {
    const events = () => SemanticEventStore.open(temp('mcu-chat4-'))
    expect(() => new ChatRunController({ sessionId: 's1', runId: 'c', events: events(), policy: { ...DEFAULT_CHAT_POLICY, maxTurns: 0 } })).toThrow(ChatPolicyError)
    expect(() => new ChatRunController({ sessionId: 's1', runId: 'c', events: events(), policy: { ...DEFAULT_CHAT_POLICY, idleTimeoutMs: -1 } })).toThrow(ChatPolicyError)
    expect(() => new ChatRunController({ sessionId: 's1', runId: 'c', events: events(), policy: { ...DEFAULT_CHAT_POLICY, toolAllowlist: [] } })).toThrow(ChatPolicyError)
  })

  it('maxTurns 耗尽拒绝继续；mode 运行期不可切换', () => {
    const chat = new ChatRunController({
      sessionId: 's1', runId: 'chat-5',
      events: SemanticEventStore.open(temp('mcu-chat5-')),
      policy: { ...DEFAULT_CHAT_POLICY, maxTurns: 2 },
    })
    chat.recordTurn()
    chat.recordTurn()
    expect(() => chat.recordTurn()).toThrow(/maxTurns exhausted/)
    expect(() => chat.assertMode('task')).toThrow(/immutable/)
    expect(() => chat.assertMode('chat')).not.toThrow()
  })

  it('空闲超时后拒绝新一轮（可注入时钟）', () => {
    let now = 1_000
    const chat = new ChatRunController({
      sessionId: 's1', runId: 'chat-6',
      events: SemanticEventStore.open(temp('mcu-chat6-')),
      policy: { ...DEFAULT_CHAT_POLICY, idleTimeoutMs: 10 },
      now: () => now,
    })
    chat.recordTurn()
    now += 11
    expect(chat.isIdleExpired()).toBe(true)
    expect(() => chat.recordTurn()).toThrow(/idle timeout/)
  })

  it('负向：取消/预算耗尽不得记成 done（阻断 6）', () => {
    for (const reason of ['cancelled', 'max-turns', 'idle-timeout'] as const) {
      const events = SemanticEventStore.open(temp(`mcu-chat-${reason}-`))
      const chat = new ChatRunController({ sessionId: 's1', runId: `chat-${reason}`, events })
      const outcome = chat.settle(reason)
      expect(outcome).not.toBe('done')
      const last = replaySession(events, 's1').timeline.at(-1)
      expect(last?.summary).toContain(reason === 'cancelled' ? '-> cancelled' : '-> failed')
      expect(replaySession(events, 's1').summary.finalState).not.toBe('done')
      expect(events.verify('s1').ok).toBe(true)
    }
  })

  it('负向：重复 settle 被拒绝，不产生重复 done', () => {
    const events = SemanticEventStore.open(temp('mcu-chat7-'))
    const chat = new ChatRunController({ sessionId: 's1', runId: 'chat-7', events })
    chat.settle()
    expect(() => chat.settle()).toThrow(ChatPolicyError)
    const doneCount = replaySession(events, 's1').timeline.filter((entry) => entry.summary.endsWith('-> done')).length
    expect(doneCount).toBe(1)
  })
})

describe('启动孤儿 Run 扫描接入', () => {
  it('startup() 收敛历史孤儿，且排除当前 Run 不误判', () => {
    const events = SemanticEventStore.open(temp('mcu-startup-'))
    events.append('s1', 'run.started', { runId: 'orphan-old' })
    events.append('s1', 'run.state_changed', { runId: 'done-old', from: 'running', to: 'done' })

    const registry = toolsForMode('task')
    const workspace = temp('mcu-startup-ws-')
    const composition = createHostComposition({
      workspaceRoot: workspace,
      sessionId: 's1',
      runId: 'current-run',
      events,
      proposals: ProposalStore.open(temp('mcu-startup-prop-')),
      policy: new PolicyEngine(registry, { workspaceRoot: workspace }),
      registry,
      channel: { ask: async () => 'approved' },
      journal: new ApplyJournal(temp('mcu-startup-journal-')),
      commandAllowlist: ['node'],
      contract: {
        id: 'contract.startup', version: 1,
        items: [{ id: 'x', description: 'x', required: true, check: { kind: 'workspace-change' } }],
      },
    })
    const orphans = composition.startup()
    expect(orphans).toContain('orphan-old')
    expect(orphans).not.toContain('done-old')
    expect(orphans).not.toContain('current-run')
    expect(composition.mode).toBe('task')
    expect(composition.chat).toBeUndefined()
    expect(events.verify('s1').ok).toBe(true)
  })

  it('chat 模式组合根自带轻量控制器，task 模式没有', () => {
    const events = SemanticEventStore.open(temp('mcu-chat-compose-'))
    const registry = toolsForMode('chat')
    const workspace = temp('mcu-chat-compose-ws-')
    const composition = createHostComposition({
      workspaceRoot: workspace,
      sessionId: 's1',
      runId: 'chat-run',
      events,
      proposals: ProposalStore.open(temp('mcu-chat-compose-prop-')),
      policy: new PolicyEngine(registry, { workspaceRoot: workspace }),
      registry,
      channel: { ask: async () => 'approved' },
      commandAllowlist: ['node'],
      contract: {
        id: 'contract.chat', version: 1,
        items: [{ id: 'x', description: 'x', required: true, check: { kind: 'workspace-change' } }],
      },
      mode: 'chat',
    })
    expect(composition.mode).toBe('chat')
    expect(composition.chat).toBeInstanceOf(ChatRunController)
    expect(composition.chat?.settle()).toBe('done')
    const types = replaySession(events, 's1').timeline.map((entry) => entry.type)
    expect(types.some((type) => type.startsWith('verifier.'))).toBe(false)
  })

  it('scanOrphanRuns 显式排除列表生效', () => {
    const events = SemanticEventStore.open(temp('mcu-exclude-'))
    events.append('s1', 'run.started', { runId: 'a' })
    const orphans = scanOrphanRuns(events, 's1', ['b'], ['a'])
    expect(orphans).toEqual(['b'])
  })
})
