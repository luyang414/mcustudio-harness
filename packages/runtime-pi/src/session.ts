import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  createAgentSession,
  DefaultResourceLoader,
  SessionManager,
  SettingsManager,
  type AgentSession,
  type CreateAgentSessionOptions,
} from '@earendil-works/pi-coding-agent'
import type {
  ApprovalDescriptor,
  ApprovalGate,
  CompactionSettings,
  HostMode,
  HostStateHooks,
  HostToolHandlers,
  SemanticEventSink,
  VerifierGate,
} from './contracts.js'
import { createEventBridge, createHostExtension, type BridgeContext } from './events.js'
import { ApprovalLedger, createHostTools, HOST_TOOL_NAMES, READ_ONLY_HOST_TOOLS } from './tools.js'

export interface HostSessionSpec {
  cwd: string
  agentDir: string
  /** Pi 会话文件；summaryRef 指向其中的压缩条目，不用 inMemory 伪造引用。 */
  sessionFile: string
  sessionId: string
  runId: string
  /** 静态前缀：不得含时间戳、租户、模式开关等运行时变量。 */
  systemPrompt: string
  /** 动态片段只追加到末尾（缓存边界之后）。 */
  dynamicSuffix?: readonly string[]
  modelRuntime: NonNullable<CreateAgentSessionOptions['modelRuntime']>
  model: NonNullable<CreateAgentSessionOptions['model']>
  handlers: HostToolHandlers
  sink: SemanticEventSink
  approval: ApprovalGate
  descriptor: ApprovalDescriptor
  hooks?: HostStateHooks
  verifier?: VerifierGate
  mode?: HostMode
  compaction?: CompactionSettings
  outputCapBytes?: number
  maxAttempts?: number
  approvalTimeoutMs?: number
  /** 会话级取消信号：透传给审批通道，审批可随取消收敛。 */
  signal?: AbortSignal
}

export interface HostSessionHandle {
  session: AgentSession
  ledger: ApprovalLedger
  systemPrompt: string
  activeToolNames(): readonly string[]
  dispose(): void
}

/** 静态系统提示词：只由常量与工具白名单派生，连续两轮字节相同。 */
export function buildStaticSystemPrompt(base: string, toolNames: readonly string[] = HOST_TOOL_NAMES): string {
  return [
    base.trim(),
    '',
    'Available tools (allowlist): ' + [...toolNames].sort().join(', ') + '.',
    'Built-in write/edit/bash tools are not available. All writes go through propose_edit -> apply_edit with approval.',
    'exec_command runs allowlisted build/test commands only. report_completion only requests verification.',
  ].join('\n')
}

export async function openHostSession(spec: HostSessionSpec): Promise<HostSessionHandle> {
  mkdirSync(spec.agentDir, { recursive: true })
  if (spec.compaction !== undefined) {
    const settings: Record<string, unknown> = {
      compaction: {
        enabled: spec.compaction.enabled,
        reserveTokens: spec.compaction.reserveTokens,
        keepRecentTokens: spec.compaction.keepRecentTokens,
      },
    }
    writeFileSync(join(spec.agentDir, 'settings.json'), `${JSON.stringify(settings, null, 2)}\n`, 'utf8')
  }

  const mode: HostMode = spec.mode ?? 'task'
  const ledger = new ApprovalLedger()
  const bridge: BridgeContext = {
    sessionId: spec.sessionId,
    runId: spec.runId,
    sink: spec.sink,
    ledger,
    approval: spec.approval,
    descriptor: spec.descriptor,
    mode,
    sessionFile: spec.sessionFile,
    ...(spec.hooks === undefined ? {} : { hooks: spec.hooks }),
    ...(spec.verifier === undefined ? {} : { verifier: spec.verifier }),
    ...(spec.maxAttempts === undefined ? {} : { maxAttempts: spec.maxAttempts }),
    ...(spec.approvalTimeoutMs === undefined ? {} : { approvalTimeoutMs: spec.approvalTimeoutMs }),
    ...(spec.signal === undefined ? {} : { signal: spec.signal }),
  }

  // 基线 §4.13：只读工具必须随 hostTools 一起进白名单，否则「读取 → 提案」第一步就走不通。
  // chat 模式只暴露只读工具，不注册任何写/执行/完成工具。
  const toolNames: readonly string[] =
    mode === 'chat' ? [...READ_ONLY_HOST_TOOLS] : [...READ_ONLY_HOST_TOOLS, ...HOST_TOOL_NAMES]
  const systemPrompt = buildStaticSystemPrompt(spec.systemPrompt, toolNames)
  const settingsManager = SettingsManager.create(spec.cwd, spec.agentDir)
  const loader = new DefaultResourceLoader({
    cwd: spec.cwd,
    agentDir: spec.agentDir,
    settingsManager,
    noExtensions: true,
    noSkills: true,
    noPromptTemplates: true,
    noThemes: true,
    noContextFiles: true,
    systemPrompt,
    ...(spec.dynamicSuffix === undefined ? {} : { appendSystemPrompt: [...spec.dynamicSuffix] }),
    extensionFactories: [createHostExtension(bridge)],
  })
  await loader.reload()

  const { session } = await createAgentSession({
    cwd: spec.cwd,
    agentDir: spec.agentDir,
    modelRuntime: spec.modelRuntime,
    model: spec.model,
    thinkingLevel: 'off',
    tools: [...toolNames],
    customTools:
      mode === 'chat'
        ? []
        : createHostTools({
            handlers: spec.handlers,
            ledger,
            ...(spec.outputCapBytes === undefined ? {} : { outputCapBytes: spec.outputCapBytes }),
          }),
    resourceLoader: loader,
    settingsManager,
    sessionManager: SessionManager.open(spec.sessionFile),
  })

  const unsubscribe = session.subscribe(createEventBridge(bridge))
  return {
    session,
    ledger,
    systemPrompt,
    activeToolNames: () => session.getActiveToolNames(),
    dispose: () => {
      unsubscribe()
      session.dispose()
    },
  }
}
