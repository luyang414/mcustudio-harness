import { existsSync, mkdirSync, mkdtempSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { join, relative, resolve } from 'node:path'
import {
  createAgentSession,
  DefaultResourceLoader,
  estimateTokens,
  loadSkills,
  parseFrontmatter,
  SessionManager,
  SettingsManager,
  type AgentSession,
  type CreateAgentSessionOptions,
  type SessionMessageEntry,
  type ToolDefinition,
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
import { createEventBridge, createHostExtension, ModelEventTracker, type BridgeContext, type CodingSettlement } from './events.js'
import { hostMessages } from './session-messages.js'
import { readAndValidateSessionLog } from './session-history.js'
import { catalogFromResourceLoader } from './skills.js'
import { codingResources, compatibilitySkills, mergeInstructionFiles } from './coding-resources.js'
import type { AgentStatusInput } from './agent-status.js'
import { pathWithin, projectResources, resourceIdentity, type ProjectResourceGrant } from './project-resources.js'
import { scopedInstructions } from './scoped-instructions.js'
import { createSubmissionIdentity, type SubmissionIdentity } from './submission-identity.js'
import { codingRepeatReminder } from './repeat-tool-reminder.js'
import { ApprovalLedger, createHostTools, HOST_TOOL_NAMES, READ_ONLY_HOST_TOOLS, type ExternalToolBinding } from './tools.js'
import { createReadOnlySubagentsExtension, createSubagentService } from './subagents/index.js'

export interface HostSessionSpec {
  cwd: string
  /** 会话/压缩状态目录；写入 settings、session 文件。 */
  agentDir: string
  /** 只读资源目录（Pi home）；技能、AGENTS、prompts 从这里加载。默认与 agentDir 相同。 */
  resourceAgentDir?: string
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
  /** Live Coding state appended to Pi's resource-loaded system prompt on each request. */
  contextSuffix?: () => readonly string[]
  /** Code-computed status appended as a trailing custom message at turn end. */
  agentStatus?: () => AgentStatusInput | undefined
  /** Coding continuation admitted at Pi's public settlement boundary. */
  codingContinuation?: () => string | undefined
  /** Final-answer evidence guard; returning text forces one corrective continuation. */
  codingClaimGuard?: (finalText: string) => string | undefined
  /** Per-tool action guard; returning text blocks the tool call before execution. */
  codingToolGuard?: (name: string, args: unknown) => string | undefined
  codingSettled?: (result: CodingSettlement) => void
  codingTurnId?: () => string | undefined
  skillCatalogBudget?: boolean
  /** Application-owned paths whose summaries take precedence when the catalog is bounded. */
  skillCatalogPriorityPaths?: readonly string[]
  /** Returns verified bytes for managed Skills; throws when a managed read is denied. */
  readManagedSkill?: (skillFile: string, path: string) => { text: string; version: string } | undefined
  readSessionSkill?: (name: string, path: string) => { text: string; version: string; filePath: string; hostSelected?: true } | undefined
  skillCarryover?: boolean
  /** 请求证据 v2 的持久密钥目录（工作区外）；缺省时不落盘、退回进程内随机密钥。 */
  evidenceKeyDir?: string
  /** false 关闭请求证据 v2，回到进程内随机 HMAC + version:1。 */
  requestEvidenceV2?: boolean
  codingToolAllowed?: (name: string) => boolean
  projectResourceGrants?: () => readonly ProjectResourceGrant[]
  /** 额外提示词模板目录（全局 Pi prompts）；项目 `.pi/prompts` 由 Pi 按 cwd 自动发现。 */
  promptTemplatePaths?: readonly string[]
  /**
   * 额外 Skill 根目录（应用交付的 Skill 包）；复用 Pi 的 `additionalSkillPaths` 与同一
   * `read_skill` 目录，按名称/相对路径加载正文与 Reference。缺省时不改变资源面。
   */
  skillPaths?: readonly string[]
  /**
   * When true, only Skills under `skillPaths` are admitted. Used by isolated
   * evaluations so project and user compatibility roots cannot change the
   * catalog between runs.
   */
  skillPathsExclusive?: boolean
  /**
   * Skill roots whose entries win over approved project Skills with the same
   * name unless the host has selected a project Skill for that name.
   */
  skillOverridePaths?: readonly string[]
  /** Exact workspace entries required for host-selected Skill names. */
  projectSkillOverrides?: Readonly<Record<string, string>>
  modelRuntime: NonNullable<CreateAgentSessionOptions['modelRuntime']>
  model: NonNullable<CreateAgentSessionOptions['model']>
  /** Coding 模式使用独立工具集；task 模式必须提供 handlers。 */
  handlers?: HostToolHandlers
  /** Coding 模式的自定义工具工厂；工具会拿到同一次会话的审批账本。 */
  codingTools?: (ledger: ApprovalLedger) => readonly ToolDefinition[]
  /** 受控只读子智能体；未提供时不注册 Agent 工具。 */
  subagents?: {
    readonly enabled: boolean
    readonly maxConcurrent?: 1 | 2
    readonly maxPerTurn?: number
    readonly maxTurns?: number
    readonly readOnlyTools: (cwd: string) => readonly ToolDefinition[]
    readonly readOnlyToolNames: readonly string[]
  }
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

export type HostMessageEntry = Pick<SessionMessageEntry, 'id' | 'message'> & Partial<Pick<SessionMessageEntry, 'timestamp'>> & { readonly submission?: SubmissionIdentity }

/** Reuse Pi's branch serialization without moving the live parent's leaf or file. */
export async function forkHostSession(sourceFile: string, targetFile: string, leafId: string, cwd: string): Promise<void> {
  if (existsSync(targetFile)) throw new Error('Fork target already exists')
  // Forking walks the same parent graph as active recovery; validate before Pi.
  await readAndValidateSessionLog(sourceFile)
  const directory = dirname(targetFile)
  mkdirSync(directory, { recursive: true })
  const staging = mkdtempSync(join(directory, '.fork-'))
  try {
    const manager = SessionManager.open(sourceFile, staging, cwd)
    const branchFile = manager.createBranchedSession(leafId)
    if (branchFile === undefined) throw new Error('Fork was not persisted')
    if (existsSync(targetFile)) throw new Error('Fork target already exists')
    renameSync(branchFile, targetFile)
  } finally {
    try { rmSync(staging, { recursive: true, force: true }) }
    catch { /* Staging has a private name and cannot be opened as a completed session. */ }
  }
}

interface PromptTemplateReference { readonly name: string; readonly filePath: string; readonly revision: string }

export interface HostSessionHandle {
  session: AgentSession
  ledger: ApprovalLedger
  systemPrompt: string
  revisionRef: string | undefined
  /** 本次是否从磁盘会话文件恢复。 */
  resumed: boolean
  /** 恢复时的消息条数（新会话为 0）。 */
  restoredMessages: number
  messageHistory(): readonly HostMessageEntry[]
  appendMetadata(type: string, data: unknown): void
  readMetadata(type: string): readonly unknown[]
  /** Update the metadata of the already authenticated route without changing the transcript. */
  updateModelMetadata(model: NonNullable<AgentSession['model']>): boolean
  contextUsage(): { tokens: number | null; contextWindow: number; percent: number | null;
    breakdown?: { systemTokens: number; toolsTokens: number; messageTokens: number } } | undefined
  compact(instructions?: string): Promise<unknown>
  activeToolNames(): readonly string[]
  skillCatalog(): import('./skills.js').SkillCatalog
  promptTemplateCatalog(): readonly PromptTemplateReference[]
  refreshResources(): Promise<void>
  normalizeSkillCommand(text: string, expectedTemplate?: PromptTemplateReference): string
  promptSubmission(text: string, options: Parameters<AgentSession['prompt']>[1], identity: SubmissionIdentity): Promise<void>
  steerSubmission(text: string, identity: SubmissionIdentity): void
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
  } else if (mode === 'coding') {
    lines.push('This is a coding session. Use the current tool catalog and effective permission context for available operations.')
  } else {
    lines.push('Built-in write/edit/bash tools are not available. All writes go through propose_edit -> apply_edit with approval.')
    lines.push('exec_command runs allowlisted build/test commands only. report_completion only requests verification.')
  }
  return lines.join('\n')
}

/**
 * 修复中断历史尾部的协议悬空：assistant toolCall 没有对应 toolResult 时，
 * 只补一条明确的“结果未知/已中断”工具结果，绝不把占位当成执行证据。
 */
export function repairDanglingToolResults(manager: SessionManager): number {
  const messages = manager.buildSessionContext().messages as readonly unknown[]
  const pending = new Map<string, { name: string }>()
  for (const message of messages) {
    if (typeof message !== 'object' || message === null) continue
    const record = message as { role?: unknown; content?: unknown; toolCallId?: unknown; toolName?: unknown }
    if (record.role === 'assistant' && Array.isArray(record.content)) {
      for (const block of record.content) {
        if (typeof block !== 'object' || block === null) continue
        const call = block as { type?: unknown; id?: unknown; name?: unknown }
        if (call.type === 'toolCall' && typeof call.id === 'string' && typeof call.name === 'string') {
          pending.set(call.id, { name: call.name })
        }
      }
      continue
    }
    if (record.role === 'toolResult' && typeof record.toolCallId === 'string') {
      pending.delete(record.toolCallId)
    }
  }
  let repaired = 0
  for (const [toolCallId, call] of pending) {
    manager.appendMessage({
      role: 'toolResult',
      toolCallId,
      toolName: call.name,
      content: [{ type: 'text', text: 'Operation aborted: the host restarted before this tool call completed; result unknown.' }],
      isError: true,
      timestamp: Date.now(),
    } as never)
    repaired += 1
  }
  return repaired
}

/** 显式恢复入口：语义与 `openHostSession({ resume: true })` 相同。 */
export async function resumeHostSession(spec: HostSessionSpec): Promise<HostSessionHandle> {
  return openHostSession({ ...spec, resume: true })
}

export async function openHostSession(spec: HostSessionSpec): Promise<HostSessionHandle> {
  const resourceAgentDir = spec.resourceAgentDir ?? spec.agentDir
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
  const submissions = createSubmissionIdentity()
  const subagentService = spec.subagents?.enabled === true
    ? createSubagentService({ maxConcurrentPerParent: spec.subagents.maxConcurrent ?? 2 })
    : undefined
  const subagentExtension = subagentService === undefined || spec.subagents === undefined ? undefined
    : createReadOnlySubagentsExtension({
        service: subagentService,
        isEnabled: () => spec.subagents?.enabled === true,
        hostSessionId: spec.sessionId,
        agentDir: spec.agentDir,
        modelRuntime: spec.modelRuntime,
        readOnlyTools: spec.subagents.readOnlyTools,
        readOnlyToolNames: spec.subagents.readOnlyToolNames,
        ...(spec.subagents.maxPerTurn === undefined ? {} : { maxPerTurn: spec.subagents.maxPerTurn }),
        ...(spec.subagents.maxTurns === undefined ? {} : { maxTurns: spec.subagents.maxTurns }),
        ...(spec.codingTurnId === undefined ? {} : { turnId: spec.codingTurnId }),
      })
  const codingTools = mode === 'coding' ? [...(spec.codingTools?.(ledger) ?? [])] : []
  let requestSystems: AgentSession['messages'] | undefined
  if (mode === 'coding' && codingTools.length === 0) {
    throw new Error('coding mode requires at least one coding tool')
  }
  const project = mode === 'coding' && spec.projectResourceGrants !== undefined
    ? projectResources(spec.cwd, spec.projectResourceGrants) : undefined
  const canonicalRoot = project === undefined ? spec.cwd : realpathSync(spec.cwd)
  const workspaceResource = (path: string) => {
    if (pathWithin(spec.cwd, path)) return true
    try { return pathWithin(canonicalRoot, realpathSync(path)) }
    catch { return true }
  }
  const allowedSkill = (path: string, scope: string) => {
    try { spec.readManagedSkill?.(path, 'SKILL.md') } catch { return false }
    if (project === undefined) return true
    // The runtime agent directory is stored under the workspace, so its files
    // require a grant as well. User-level paths outside the workspace stay usable.
    return scope !== 'project' && !workspaceResource(path) || project.allows(path)
  }
  const templateVersions = new Map<string, string>()
  const getAdmittedSkills = () => {
    const current = loader.getSkills()
    return { ...current, skills: current.skills.filter(skill => allowedSkill(skill.filePath, skill.sourceInfo.scope)) }
  }
  const resources = mode === 'coding' ? codingResources(() => loader.getSkills(), dynamicSuffix, allowedSkill,
    project === undefined ? undefined : scopedInstructions(spec.cwd, project), {
      budget: spec.skillCatalogBudget !== false, carryover: spec.skillCarryover !== false,
      priorityPaths: spec.skillCatalogPriorityPaths ?? [], additionalPaths: spec.skillPaths ?? [],
      ...(spec.readManagedSkill === undefined ? {} : { readManagedSkill: spec.readManagedSkill }),
      ...(spec.readSessionSkill === undefined ? {} : { readSessionSkill: spec.readSessionSkill }),
      ...(project === undefined ? {} : { readProjectSkillReference: (path: string, scope: string) => {
        if (scope !== 'project' && !workspaceResource(path)) return undefined
        const reference = project.read(path)
        if (reference === undefined) throw new Error('Project Skill reference is unapproved or has changed. Review it and renew its grant.')
        return reference.text
      } }),
      ...(spec.agentStatus === undefined ? {} : { agentStatus: spec.agentStatus }),
    }) : undefined
  if (resources !== undefined) codingTools.push(...resources.tools)
  const timing = mode === 'coding'
    ? new ModelEventTracker({ sessionId: spec.sessionId, runId: spec.runId, sink: spec.sink, mode,
      ...(spec.codingTurnId === undefined ? {} : { codingTurnId: spec.codingTurnId }) })
    : undefined
  const bridge: BridgeContext = {
    sessionId: spec.sessionId,
    runId: spec.runId,
    sink: spec.sink,
    ledger,
    approval: spec.approval,
    descriptor: spec.descriptor,
    mode,
    sessionFile: spec.sessionFile,
    ...(timing === undefined ? {} : { timing }),
    ...(spec.evidenceKeyDir === undefined ? {} : { evidenceKeyDir: spec.evidenceKeyDir }),
    ...(spec.requestEvidenceV2 === undefined ? {} : { requestEvidenceV2: spec.requestEvidenceV2 }),
    contextPrepared: messages => { requestSystems = messages.filter(message => message.role === 'system') },
    ...(spec.context === undefined ? {} : { context: spec.context }),
    ...(spec.contextSuffix === undefined ? {} : { contextSuffix: spec.contextSuffix }),
    ...(spec.codingContinuation === undefined ? {} : { codingContinuation: spec.codingContinuation }),
    ...(spec.codingClaimGuard === undefined ? {} : { codingClaimGuard: spec.codingClaimGuard }),
    ...(spec.codingToolGuard === undefined ? {} : { codingToolGuard: spec.codingToolGuard }),
    ...(spec.codingSettled === undefined ? {} : { codingSettled: spec.codingSettled }),
    ...(spec.codingToolAllowed === undefined ? {} : { codingToolAllowed: spec.codingToolAllowed }),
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
  // chat 模式只暴露只读工具，不注册任何写/执行/完成工具；coding 模式只暴露自己的工具集。
  const baseToolNames: readonly string[] =
    mode === 'chat'
      ? [...READ_ONLY_HOST_TOOLS]
      : mode === 'coding'
        ? codingTools.map((tool) => tool.name)
        : [...READ_ONLY_HOST_TOOLS, ...HOST_TOOL_NAMES, ...extraTools.map((tool) => tool.name)]
  const toolNames: readonly string[] = spec.subagents?.enabled === true ? [...baseToolNames, 'Agent'] : baseToolNames
  const systemPrompt = spec.context === undefined
    ? buildStaticSystemPrompt(spec.systemPrompt, toolNames, spec.mode ?? 'task')
    : spec.context.staticPrefix
  if (/\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(systemPrompt)) {
    throw new Error('static context must not contain a timestamp')
  }
  let customTools: ToolDefinition[]
  if (mode === 'chat') {
    customTools = []
  } else if (mode === 'coding') {
    customTools = [...codingTools]
  } else {
    if (spec.handlers === undefined) throw new Error('task mode requires host tool handlers')
    customTools = createHostTools({
      handlers: spec.handlers,
      ledger,
      ...(spec.outputCapBytes === undefined ? {} : { outputCapBytes: spec.outputCapBytes }),
      ...(extraTools.length === 0 ? {} : { externalTools: extraTools }),
    })
  }
  const settingsManager = SettingsManager.create(spec.cwd, spec.agentDir,
    mode !== 'coding' ? undefined : { projectTrusted: project === undefined })
  const loader: DefaultResourceLoader = new DefaultResourceLoader({
    cwd: spec.cwd,
    agentDir: resourceAgentDir,
    settingsManager,
    noExtensions: true,
    // Coding 会话加载工程规则、本地 Skill 与提示词模板；旧 task/chat 仍保持最小资源面。
    noSkills: mode !== 'coding',
    noPromptTemplates: mode !== 'coding',
    ...(spec.skillPaths === undefined || spec.skillPaths.length === 0 ? {} : {
      additionalSkillPaths: [...spec.skillPaths],
    }),
    ...(spec.promptTemplatePaths === undefined && project === undefined ? {} : {
      additionalPromptTemplatePaths: (spec.promptTemplatePaths ?? []).filter(path => project === undefined || !pathWithin(spec.cwd, path)),
    }),
    noThemes: true,
    noContextFiles: mode !== 'coding',
    systemPrompt,
    ...(resources === undefined && dynamicSuffix.length > 0 ? { appendSystemPrompt: dynamicSuffix } : {}),
    ...(resources === undefined ? {} : {
      agentsFilesOverride: base => {
        const result = mergeInstructionFiles(base, [resourceAgentDir, spec.cwd])
        return project === undefined ? result : { agentsFiles: result.agentsFiles.filter(file => project.allows(file.path) && !project.isMutableRootRules(file.path)) }
      },
      skillsOverride: base => {
        const overrideRoots = (spec.skillOverridePaths ?? []).map(root => resolve(root))
        // Pi deduplicates user and ambient Skills by name before this hook. Load
        // the override roots directly, then merge them first so a user-agent copy
        // cannot win the earlier Pi-level name resolution.
        const overrideResult = overrideRoots.length === 0
          ? { skills: [], diagnostics: [] }
          : loadSkills({ cwd: spec.cwd, agentDir: resourceAgentDir, skillPaths: overrideRoots, includeDefaults: false })
        const overrideNames = new Set(overrideResult.skills.map(skill => skill.name))
        const orderedBase = {
          ...base,
          skills: [...overrideResult.skills, ...base.skills.filter(skill => !overrideNames.has(skill.name))],
          diagnostics: [...base.diagnostics, ...overrideResult.diagnostics],
        }
        if (spec.skillPathsExclusive === true) {
          // 空 roots 是显式“没有 Skill”；不能回落到 ambient compatibility roots。
          const roots = spec.skillPaths ?? []
          return { ...orderedBase, skills: orderedBase.skills.filter(skill => roots.some(root => pathWithin(resolve(root), skill.filePath))) }
        }
        if (project === undefined) return compatibilitySkills(spec.cwd, resourceAgentDir, orderedBase, true)
        const grantPaths = project.paths().filter(path => /[/\\](?:\.agents|\.pi|\.codex|\.claude)[/\\]skills[/\\]/iu.test(path)
          && !/[/\\]skills[/\\][^/\\]+[/\\]references[/\\]/iu.test(path))
        const approved = loadSkills({ cwd: spec.cwd, agentDir: resourceAgentDir, skillPaths: grantPaths, includeDefaults: false })
        const projectSkills = approved.skills.map(skill => ({ ...skill, sourceInfo: { ...skill.sourceInfo, scope: 'project' as const } }))
        const candidates = compatibilitySkills(spec.cwd, resourceAgentDir, {
          // Bundled overrides win first; otherwise keep the original project
          // Skill precedence over user and ambient Skills.
          skills: [
            ...overrideResult.skills,
            ...projectSkills,
            ...base.skills.filter(skill => !overrideNames.has(skill.name)),
          ],
          diagnostics: [...base.diagnostics, ...overrideResult.diagnostics, ...approved.diagnostics],
        }, false)
        const names = new Set<string>()
        return { ...candidates, skills: candidates.skills.filter(skill => {
          const selected = Object.hasOwn(spec.projectSkillOverrides ?? {}, skill.name) ? spec.projectSkillOverrides?.[skill.name] : undefined
          if (selected !== undefined && (skill.sourceInfo.scope !== 'project'
            || relative(resolve(spec.cwd, selected), skill.filePath) !== '')) return false
          if (!allowedSkill(skill.filePath, skill.sourceInfo.scope) || names.has(skill.name)) return false
          names.add(skill.name)
          return true
        }) }
      },
      ...(project === undefined ? {} : {
        promptsOverride: base => {
          templateVersions.clear()
          return { ...base, prompts: base.prompts.filter(prompt => {
            const resource = workspaceResource(prompt.filePath) ? project.read(prompt.filePath) : resourceIdentity(prompt.filePath)
            if (resource === undefined) return false
            // Pi initially parses from disk. Bind the parsed body to the same
            // verified bytes whose digest is admitted here.
            try {
              if (parseFrontmatter(resource.text).body !== prompt.content) return false
            } catch { return false }
            templateVersions.set(prompt.filePath, resource.version)
            return true
          }) }
        },
        appendSystemPromptOverride: () => ['SYSTEM.md', 'APPEND_SYSTEM.md'].flatMap(name => {
          const path = join(spec.cwd, '.pi', name)
          const content = project.allows(path) ? resourceIdentity(path)?.text : undefined
          return content === undefined ? [] : [content]
        }),
      }),
    }),
    extensionFactories: [
      ...(resources === undefined ? [] : [resources.extension, submissions.extension, codingRepeatReminder()]),
      ...(subagentExtension === undefined ? [] : [subagentExtension]),
      createHostExtension(bridge),
    ],
  })
  const extendApprovedPrompts = () => {
    const promptPaths = project?.paths().filter(path => /[/\\]\.pi[/\\]prompts[/\\].+\.md$/iu.test(path))
    if (promptPaths === undefined || promptPaths.length === 0) return
    loader.extendResources({ promptPaths: promptPaths.map(path => ({
      path, metadata: { source: 'local', scope: 'project', origin: 'top-level' },
    })) })
  }
  await loader.reload()
  extendApprovedPrompts()

  // Active recovery must not let Pi's parent walk run on an unvalidated graph:
  // a self-referencing parentId would otherwise loop forever in getBranch().
  if (hasSessionFile) await readAndValidateSessionLog(spec.sessionFile)
  const sessionManager = SessionManager.open(spec.sessionFile, undefined, spec.cwd)
  if (mode === 'coding' && hasSessionFile) repairDanglingToolResults(sessionManager)
  const { session } = await createAgentSession({
    cwd: spec.cwd,
    agentDir: spec.agentDir,
    modelRuntime: spec.modelRuntime,
    model: spec.model,
    thinkingLevel: 'off',
    tools: [...toolNames],
    customTools,
    resourceLoader: loader,
    settingsManager,
    sessionManager,
  })

  const unsubscribe = session.subscribe(createEventBridge(bridge))
  return {
    session,
    ledger,
    systemPrompt,
    revisionRef,
    resumed: hasSessionFile,
    restoredMessages: session.messages.length,
    messageHistory: () => hostMessages(sessionManager.getBranch()),
    promptSubmission: (text, options, identity) => submissions.prompt(session, text, options, identity),
    steerSubmission: (text, identity) => submissions.steer(session, text, identity),
    appendMetadata(type, data) { sessionManager.appendCustomEntry(type, data) },
    readMetadata: type => sessionManager.getBranch().flatMap(entry => entry.type === 'custom' && entry.customType === type ? [entry.data] : []),
    updateModelMetadata(model) {
      const current = session.model
      if (session.isStreaming || current?.provider !== model.provider || current.id !== model.id
        || current.api !== model.api || current.baseUrl !== model.baseUrl) return false
      // Pi's full setModel also reauthenticates and appends a model-selection record;
      // this is a metadata change on the same authenticated route.
      session.agent.state.model = model
      return true
    },
    contextUsage: () => {
      const usage = session.getContextUsage()
      if (usage === undefined || usage.tokens === null || session.messages.length === 0) return usage
      const systems = requestSystems ?? session.messages.filter(message => message.role === 'system')
      const systemTokens = systems.reduce((sum, message) => {
        if (message.role !== 'system') return sum
        const { toolsAdded: _toolsAdded, ...prompt } = message
        return sum + estimateTokens(prompt)
      }, 0)
      const tools = session.getActiveToolNames().flatMap(name => {
        const tool = session.getToolDefinition(name)
        return tool === undefined ? [] : [{ name: tool.name, description: tool.description, parameters: tool.parameters }]
      })
      const toolsTokens = tools.length === 0 ? 0 : estimateTokens({ role: 'system', content: '', timestamp: 0, toolsAdded: tools })
      const messageTokens = session.messages.reduce((sum, message) => sum + (message.role === 'system' ? 0 : estimateTokens(message)), 0)
      return { ...usage, breakdown: { systemTokens, toolsTokens, messageTokens } }
    },
    compact: (instructions?: string) => session.compact(instructions),
    activeToolNames: () => session.getActiveToolNames(),
    skillCatalog: () => {
      return catalogFromResourceLoader({ getSkills: getAdmittedSkills })
    },
    promptTemplateCatalog: () => session.promptTemplates.flatMap(({ name, filePath }) => {
      const revision = templateVersions.get(filePath)
      return revision === undefined ? [] : [{ name, filePath, revision }]
    }),
    async refreshResources() {
      await session.reload()
      extendApprovedPrompts()
    },
    normalizeSkillCommand: (text, expectedTemplate) => {
      if (expectedTemplate !== undefined) {
        const command = /^\/([^\s:]+)(?:\s|$)/u.exec(text)?.[1]
        const template = session.promptTemplates.find(prompt => prompt.name === command)
        if (template === undefined || template.name !== expectedTemplate.name || template.filePath !== expectedTemplate.filePath
          || templateVersions.get(template.filePath) !== expectedTemplate.revision) throw new Error('Prompt template changed; refresh resources')
        const resource = workspaceResource(template.filePath) ? project?.read(template.filePath) : resourceIdentity(template.filePath)
        if (resource?.version !== expectedTemplate.revision) throw new Error('Prompt template changed; refresh resources')
        return text
      }
      if (!text.startsWith('/')) return text
      const token = /^\/([^\s:]+)(?:\s|$)/u.exec(text)
      const explicit = /^\/skill:([^\s]+)(?:\s|$)/u.exec(text)
      const skills = loader.getSkills().skills
      const prompts = loader.getPrompts().prompts
      const requireAvailableSkill = (name: string) => {
        const skill = skills.find(candidate => candidate.name === name)
        if (skill === undefined || !allowedSkill(skill.filePath, skill.sourceInfo.scope)) throw new Error(`Skill not found: ${name}`)
        // The loader catalog is cached. Reuse Pi's parser on the exact selected
        // file so deleted, unreadable or invalid resources never become literal prompts.
        const current = loadSkills({ cwd: spec.cwd, agentDir: resourceAgentDir, skillPaths: [skill.filePath], includeDefaults: false })
        if (!current.skills.some(candidate => candidate.name === name && candidate.filePath === skill.filePath)) {
          throw new Error(`Skill unavailable: ${name}; refresh the Skill catalog and try again`)
        }
        return skill
      }
      if (explicit !== null) {
        requireAvailableSkill(explicit[1]!)
        return text
      }
      if (token === null) return text
      const extensionCommands = [...loader.getExtensions().extensions.values()].flatMap(extension => [...extension.commands.keys()])
      // Desktop commands are owned by the renderer; Pi's terminal-only built-ins are not dispatched by AgentSession.prompt.
      if (['goal', 'plan', 'compact', 'permission', 'export'].includes(token[1]!) || extensionCommands.includes(token[1]!)) return text
      const template = prompts.find(prompt => prompt.name === token[1])
      if (template !== undefined) {
        if (project !== undefined) {
          const resource = workspaceResource(template.filePath) ? project.read(template.filePath) : resourceIdentity(template.filePath)
          if (resource === undefined || resource.version !== templateVersions.get(template.filePath)) throw new Error('Prompt template changed; refresh resources')
        }
        return text
      }
      const skill = skills.find(candidate => candidate.name === token[1])
      if (skill === undefined) return text
      requireAvailableSkill(skill.name)
      return `/skill:${skill.name}${text.slice(token[1]!.length + 1)}`
    },
    dispose: () => {
      unsubscribe()
      void subagentService?.dispose()
      session.dispose()
    },
  }
}
