import { existsSync, mkdirSync, statSync, writeFileSync } from 'node:fs'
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
  HostContextProvider,
  HostMode,
  HostStateHooks,
  HostToolHandlers,
  SemanticEventSink,
  VerifierGate,
} from './contracts.js'
import { createEventBridge, createHostExtension, type BridgeContext } from './events.js'
import { ApprovalLedger, createHostTools, HOST_TOOL_NAMES, READ_ONLY_HOST_TOOLS, type ExternalToolBinding } from './tools.js'

export interface HostSessionSpec {
  cwd: string
  agentDir: string
  /** Pi 会话文件；summaryRef 指向其中的压缩条目，不用 inMemory 伪造引用。 */
  sessionFile: string
  sessionId: string
  runId: string
  /** 静态前缀：不得含时间戳、租户、模式开关等运行时变量。 */
  /** 上下文提供者：给定时忽略 systemPrompt 的默认包装，直接用其静态前缀。 */
  context?: HostContextProvider
  /** AgentRevision 引用；随 run.started 落库，绑定本次配置快照。 */
  revisionRef?: string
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
  /**
   * 外部工具（MCP 等）：由宿主组合根提供，必须同时出现在 `approvalRequiredTools` 里。
   * chat 模式拒绝外部工具——只读会话不应能触发外部副作用。
   */
  extraTools?: readonly ExternalToolBinding[]
  /** 追加审批要求的工具名；内置 apply/exec 始终需要审批。 */
  approvalRequiredTools?: readonly string[]
  hooks?: HostStateHooks
  verifier?: VerifierGate
  mode?: HostMode
  compaction?: CompactionSettings
  outputCapBytes?: number
  maxAttempts?: number
  approvalTimeoutMs?: number
  /** 会话级取消信号：透传给审批通道，审批可随取消收敛。 */
  signal?: AbortSignal
  /**
   * true：必须从已有会话文件恢复；文件不存在或为空直接报错，避免“以为恢复了其实是新会话”。
   * 默认 false：文件存在则恢复，不存在则新建。
   */
  resume?: boolean
}

export interface HostSessionHandle {
  session: AgentSession
  ledger: ApprovalLedger
  systemPrompt: string
  revisionRef: string | undefined
  /** 本次是否从磁盘会话文件恢复。 */
  resumed: boolean
  /** 恢复时的消息条数（新会话为 0）。 */
  restoredMessages: number
  activeToolNames(): readonly string[]
  dispose(): void
}

/** 静态系统提示词：只由常量与工具白名单派生，连续两轮字节相同。 */
export function buildStaticSystemPrompt(
  base: string,
  toolNames: readonly string[] = HOST_TOOL_NAMES,
  mode: HostMode = 'task',
): string {
  const lines = [base.trim(), '', 'Available tools (allowlist): ' + [...toolNames].sort().join(', ') + '.']
  if (mode === 'chat') {
    // chat 只有只读工具：不能声明写/执行/完成工具，否则提示词本身就是误导。
    lines.push('This session is read-only. No write, apply, exec, or completion tools are available.')
  } else {
    lines.push('Built-in write/edit/bash tools are not available. All writes go through propose_edit -> apply_edit with approval.')
    lines.push('exec_command runs allowlisted build/test commands only. report_completion only requests verification.')
  }
  return lines.join('\n')
}

/** 显式恢复入口：语义与 `openHostSession({ resume: true })` 相同。 */
export async function resumeHostSession(spec: HostSessionSpec): Promise<HostSessionHandle> {
  return openHostSession({ ...spec, resume: true })
}

export async function openHostSession(spec: HostSessionSpec): Promise<HostSessionHandle> {
  mkdirSync(spec.agentDir, { recursive: true })
  const hasSessionFile = existsSync(spec.sessionFile) && statSync(spec.sessionFile).size > 0
  if (spec.resume === true && !hasSessionFile) {
    throw new Error(`cannot resume session: file is missing or empty: ${spec.sessionFile}`)
  }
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
  const extraTools = spec.extraTools ?? []
  if (mode === 'chat' && extraTools.length > 0) {
    throw new Error('chat mode does not support external tools')
  }
  const revisionRef = spec.revisionRef ?? spec.context?.revisionRef
  // context 的动态段由 before_agent_start 每轮重建；这里只保留调用方静态追加段。
  const dynamicSuffix = [...(spec.dynamicSuffix ?? [])]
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
    ...(spec.context === undefined ? {} : { context: spec.context }),
    ...(spec.dynamicSuffix === undefined ? {} : { extraSuffix: spec.dynamicSuffix }),
    ...(revisionRef === undefined ? {} : { revisionRef }),
    ...(spec.hooks === undefined ? {} : { hooks: spec.hooks }),
    ...(spec.verifier === undefined ? {} : { verifier: spec.verifier }),
    ...(spec.maxAttempts === undefined ? {} : { maxAttempts: spec.maxAttempts }),
    ...(spec.approvalTimeoutMs === undefined ? {} : { approvalTimeoutMs: spec.approvalTimeoutMs }),
    ...(spec.signal === undefined ? {} : { signal: spec.signal }),
    ...(spec.approvalRequiredTools === undefined
      ? {}
      : {
          additionalApprovalRequired: (toolName: string) => spec.approvalRequiredTools?.includes(toolName) === true,
        }),
  }

  // 基线 §4.13：只读工具必须随 hostTools 一起进白名单，否则「读取 → 提案」第一步就走不通。
  // chat 模式只暴露只读工具，不注册任何写/执行/完成工具。
  const toolNames: readonly string[] =
    mode === 'chat'
      ? [...READ_ONLY_HOST_TOOLS]
      : [...READ_ONLY_HOST_TOOLS, ...HOST_TOOL_NAMES, ...extraTools.map((tool) => tool.name)]
  const systemPrompt = spec.context === undefined
    ? buildStaticSystemPrompt(spec.systemPrompt, toolNames, spec.mode ?? 'task')
    : spec.context.staticPrefix
  if (/\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(systemPrompt)) {
    throw new Error('static context must not contain a timestamp')
  }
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
    ...(dynamicSuffix.length === 0 ? {} : { appendSystemPrompt: dynamicSuffix }),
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
            ...(extraTools.length === 0 ? {} : { externalTools: extraTools }),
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
    revisionRef,
    resumed: hasSessionFile,
    restoredMessages: session.messages.length,
    activeToolNames: () => session.getActiveToolNames(),
    dispose: () => {
      unsubscribe()
      session.dispose()
    },
  }
}
