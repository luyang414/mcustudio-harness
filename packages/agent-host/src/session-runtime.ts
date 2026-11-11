/** 会话运行装配：把 Controller（组合根 + 审批台）与真实 Pi 会话接起来。 */

import type { SemanticEventStore } from '@agent-desktop/event-store'
import {
  openHostSession,
  type CompactionSettings,
  type HostMode,
  type HostSessionHandle,
  type ModelBinding,
} from '@agent-desktop/runtime-pi'
import type { HostContextProvider } from '@agent-desktop/runtime-contracts'
import type { RunState } from '@agent-desktop/verifier'
import type { DesktopController } from './approval-console.js'

/** 仍在推进的 Run 状态：退出前查询与孤儿扫描用同一口径（awaiting_user 是显式暂停，不算活跃）。 */
const ACTIVE_RUN_STATES: ReadonlySet<RunState> = new Set<RunState>([
  'running',
  'awaiting_approval',
  'awaiting_verification',
  'awaiting_human_verification',
])

export function isActiveRunState(state: RunState): boolean {
  return ACTIVE_RUN_STATES.has(state)
}

export interface AttachHostSessionOptions {
  controller: DesktopController
  model: ModelBinding
  events: SemanticEventStore
  cwd: string
  agentDir: string
  sessionFile: string
  sessionId: string
  runId: string
  /** context 存在时以它的静态前缀为准；这里的值只用于无 context 的兜底。 */
  systemPrompt?: string
  context?: HostContextProvider
  revisionRef?: string
  compaction?: CompactionSettings
  approvalTimeoutMs?: number
  /** 同一 Session 的后续 Run：从已有会话文件恢复 transcript。 */
  resume?: boolean
}

export interface TranscriptMessage {
  role: 'user' | 'assistant'
  text: string
}

export interface AttachedHostSession {
  handle: HostSessionHandle
  /** 发送一轮用户输入；模型自然停下但未上报完成时，Run 收敛到 awaiting_user。 */
  prompt(text: string): Promise<void>
  abort(): Promise<void>
  /** 是否有仍在推进的 Run（含首次 prompt 在途）。 */
  active(): boolean
  /** UI 展示用对话记录：只取 user / assistant 的文本块，不暴露工具结果与思考过程。 */
  transcript(): readonly TranscriptMessage[]
  dispose(): void
}

function textOf(content: unknown): string {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  return content
    .map((block) => {
      if (typeof block !== 'object' || block === null) return ''
      const record = block as { type?: unknown; text?: unknown }
      return record.type === 'text' && typeof record.text === 'string' ? record.text : ''
    })
    .filter((text) => text !== '')
    .join('\n')
}

export function transcriptOf(messages: readonly unknown[]): TranscriptMessage[] {
  const out: TranscriptMessage[] = []
  for (const message of messages) {
    if (typeof message !== 'object' || message === null) continue
    const record = message as { role?: unknown; content?: unknown }
    if (record.role !== 'user' && record.role !== 'assistant') continue
    const text = textOf(record.content).trim()
    if (text === '') continue
    out.push({ role: record.role, text })
  }
  return out
}

/**
 * 打开真实会话：审批、事件、验证、MCP 工具全部来自 Controller 的组合根，
 * 会话层不另建一套处理器，避免“UI 看到的状态”和“实际执行”分叉。
 */
export async function attachHostSession(options: AttachHostSessionOptions): Promise<AttachedHostSession> {
  const { controller, model, events } = options
  const composition = controller.composition
  let started = false

  const handle = await openHostSession({
    cwd: options.cwd,
    agentDir: options.agentDir,
    sessionFile: options.sessionFile,
    sessionId: options.sessionId,
    runId: options.runId,
    systemPrompt: options.systemPrompt ?? 'You are a task agent.',
    ...(options.context === undefined ? {} : { context: options.context }),
    ...(options.revisionRef === undefined ? {} : { revisionRef: options.revisionRef }),
    ...(options.compaction === undefined ? {} : { compaction: options.compaction }),
    ...(options.approvalTimeoutMs === undefined ? {} : { approvalTimeoutMs: options.approvalTimeoutMs }),
    ...(options.resume === true ? { resume: true } : {}),
    // 没有 verifier，report_completion 只会停在 awaiting_verification，任务永远不会完成。
    verifier: composition.verifier,
    modelRuntime: model.runtime,
    model: model.model,
    mode: composition.mode as HostMode,
    handlers: composition.handlers,
    sink: { append: (sessionId, type, payload) => events.append(sessionId, type, payload) },
    approval: composition.broker.gate,
    descriptor: composition.descriptor,
    hooks: composition.hooks,
    ...(composition.externalTools.length === 0 ? {} : { extraTools: composition.externalTools }),
    ...(composition.approvalRequiredTools.length === 0
      ? {}
      : { approvalRequiredTools: composition.approvalRequiredTools }),
  })

  return {
    handle,
    async prompt(text: string): Promise<void> {
      if (text.trim() === '') throw new Error('prompt must not be empty')
      // 先置位：首次 prompt 在途时 Run 已是 running，退出前查询必须能看见它。
      started = true
      await handle.session.prompt(text)
    },
    async abort(): Promise<void> {
      // 先撤销挂起审批：abort 只停模型流，审批 Promise 不撤销会把任务挂死。
      controller.console.cancelAll()
      const state = controller.snapshot().runState
      // 人工验收/等待用户阶段没有在跑的模型流，abort() 不会触发状态迁移；
      // 直接走 Host 取消，否则“停止成功但状态不变”，下一次提交也被挡住。
      if (state === 'awaiting_human_verification' || state === 'awaiting_user') {
        controller.composition.host.cancel()
        return
      }
      // abort 由 Pi 触发 agent_settled(aborted)，hooks 再把 Run 收敛到 cancelled。
      await handle.session.abort()
    },
    active(): boolean {
      if (!started) return false
      const state = controller.snapshot().runState
      return state !== 'idle' && isActiveRunState(state)
    },
    transcript(): readonly TranscriptMessage[] {
      return transcriptOf(handle.session.messages as readonly unknown[])
    },
    dispose(): void {
      // 会话销毁时未决审批一律按拒绝收敛，不能留下永远点不动的卡片。
      controller.console.cancelAll()
      handle.dispose()
    },
  }
}
