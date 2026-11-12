/** 只读快照的线格式：从 Host 到 renderer 的全部状态，不含任何模型自述。 */

import { codingMessagesAt, codingToolCallAt, type CodingMessageView, type CodingToolCallView, type CodingPermissionMode } from './coding.js'
import { MAX_TEXT_CHARS } from './constants.js'
import {
  arrayAt,
  boolAt,
  child,
  enumAt,
  fail,
  guard,
  idAt,
  intAt,
  optionalAt,
  pathAt,
  presentAt,
  recordAt,
  stringArrayAt,
  stringAt,
  textAt,
  type Result,
} from './validation.js'

export type SessionMode = 'chat' | 'task' | 'coding'

export type SessionStatus = 'idle' | 'booting' | 'ready' | 'failed'

export type RunStateValue =
  | 'idle'
  | 'running'
  | 'awaiting_approval'
  | 'awaiting_verification'
  | 'awaiting_human_verification'
  | 'awaiting_user'
  | 'done'
  | 'partial'
  | 'failed'
  | 'cancelled'
  | 'interrupted'

export type SandboxMode = 'read-only' | 'workspace-write' | 'danger-full-access'

export type EnforcementLevel = 'acl' | 'acl-partial' | 'degraded' | 'unrestricted' | 'denied'

export type VerdictValue = 'passed' | 'partial' | 'failed'

export type BuildStatus = 'running' | 'passed' | 'failed' | 'unavailable' | 'cancelled' | 'unknown'

export interface SessionView {
  readonly status: SessionStatus
  readonly mode: SessionMode
  readonly runId?: string
  readonly revisionRef?: string
  readonly reason?: string
  readonly error?: string
}

export interface RecoveryView {
  readonly orphanRuns: readonly string[]
  readonly unknownExecutions: readonly string[]
}

export interface TranscriptMessageView {
  readonly role: 'user' | 'assistant'
  readonly text: string
}

export interface McpServerHealthView {
  readonly id: string
  readonly status: string
  readonly reason?: string
  readonly toolCount: number
  readonly protocolVersion?: string
  readonly serverName?: string
  readonly serverVersion?: string
  readonly stderrTail?: string
}

export interface ExternalCallView {
  readonly server: string
  readonly tool: string
  readonly arguments: string
}

/** 人类看到的必须就是将被执行的内容；`runId` 用于把决策绑定到具体 Run。 */
export interface ApprovalView {
  readonly id: string
  readonly toolCallId?: string
  readonly proposalId: string
  readonly runId: string
  readonly toolName: string
  readonly diff: string
  readonly diffHash: string
  readonly paths: readonly string[]
  readonly command: string | null
  readonly args: readonly string[]
  readonly executable: string | null
  readonly cwd?: string
  readonly sandboxMode?: 'workspace-write' | 'danger-full-access'
  readonly justification?: string
  readonly external: ExternalCallView | null
  readonly expiresAt: string
  readonly requestedAt: string
}

export interface VerificationView {
  readonly verdict: VerdictValue
  readonly retryable: boolean
  readonly unmetItems: readonly string[]
  readonly repairConditions: readonly string[]
  readonly evaluatedAt: number
}

export interface BuildView {
  readonly runId: string
  readonly executionId?: string
  readonly status: BuildStatus
  readonly command: string
  readonly args: readonly string[]
  readonly exitCode?: number
  readonly reason?: { readonly code: string; readonly message: string }
}

export interface CodingModelView {
  readonly providerId: string
  readonly modelId: string
  readonly api?: string
  readonly baseUrl?: string
  readonly displayName?: string
  readonly configured: boolean
  readonly reasoningEffort?: string
  readonly reasoningEfforts?: readonly string[]
}

export interface CodingSessionSummary {
  readonly id: string
  readonly name: string
  readonly createdAt?: number
  readonly updatedAt?: number
  readonly blank?: boolean
  readonly titleSource?: 'auto' | 'user'
}

/** Metadata only; listing another registered workspace never opens its Agent. */
export interface CodingWorkspaceSummary {
  readonly workspaceId: string
  readonly path: string
  readonly title: string
  readonly sessions?: readonly CodingSessionSummary[]
  readonly createdAt?: number
  readonly updatedAt?: number
}

/** 本地模型目录条目：来自已注册 provider 的静态快照，不等待远端刷新。 */
export interface ModelEntryView {
  readonly providerId: string
  readonly modelId: string
  readonly name: string
}

export interface ContextUsageView {
  readonly tokens: number | null
  readonly contextWindow: number
  readonly percent: number | null
}

export interface CodingTerminalView {
  readonly id: string
  readonly output: string
  readonly running: boolean
}

export interface FileEntryView {
  readonly name: string
  readonly path: string
  readonly type: 'file' | 'directory'
}

/** Coding 第一版的最小工作台视图；不承载 task 的 Proposal/Verifier 状态。 */
export interface CodingView {
  readonly workspaceRoot: string
  readonly workspaceId: string
  readonly sessionId: string
  readonly activeTurnId?: string
  readonly activeMessageTurnId?: string
  readonly model?: CodingModelView
  readonly permissionMode: CodingPermissionMode
  readonly permissionOptions?: readonly CodingPermissionMode[]
  readonly toolCalls: readonly CodingToolCallView[]
  readonly messages: readonly CodingMessageView[]
  readonly sessions?: readonly CodingSessionSummary[]
  readonly contextUsage?: ContextUsageView
  readonly compacting?: boolean
  readonly terminal?: CodingTerminalView
  /** 当前 assistant 流式正文；落库前只存在于本快照。 */
  readonly streamingText?: string
}

export interface SnapshotV1 {
  readonly connected: boolean
  readonly runState: RunStateValue
  readonly enforcement: {
    readonly mode: SandboxMode
    readonly level: EnforcementLevel
    readonly reasons: readonly string[]
  }
  readonly pending: readonly ApprovalView[]
  readonly verification?: VerificationView
  readonly changedFiles: readonly string[]
  readonly mcp: readonly McpServerHealthView[]
  readonly session: SessionView
  readonly recovery: RecoveryView
  readonly transcript: readonly TranscriptMessageView[]
  readonly humanVerification?: { readonly runId: string }
  readonly build?: BuildView
  /** Coding 工作台附加视图；旧 chat/task 快照不设置。 */
  readonly coding?: CodingView
}

const RUN_STATES: readonly RunStateValue[] = [
  'idle',
  'running',
  'awaiting_approval',
  'awaiting_verification',
  'awaiting_human_verification',
  'awaiting_user',
  'done',
  'partial',
  'failed',
  'cancelled',
  'interrupted',
]

const SANDBOX_MODES: readonly SandboxMode[] = ['read-only', 'workspace-write', 'danger-full-access']

const ENFORCEMENT_LEVELS: readonly EnforcementLevel[] = [
  'acl',
  'acl-partial',
  'degraded',
  'unrestricted',
  'denied',
]

const VERDICTS: readonly VerdictValue[] = ['passed', 'partial', 'failed']

const BUILD_STATUSES: readonly BuildStatus[] = [
  'running',
  'passed',
  'failed',
  'unavailable',
  'cancelled',
  'unknown',
]

export const SESSION_MODES: readonly SessionMode[] = ['chat', 'task', 'coding']

function isoAt(value: unknown, path: string): string {
  const text = stringAt(value, path, { min: 1, max: 64 })
  if (!Number.isFinite(Date.parse(text))) fail(path, 'expected an ISO timestamp')
  return text
}

function nullableAt<T>(
  value: unknown,
  path: string,
  read: (entry: unknown, entryPath: string) => T,
): T | null {
  if (value === null) return null
  return read(value, path)
}

function sessionAt(value: unknown, path: string): SessionView {
  const record = recordAt(value, path)
  const status = enumAt(record['status'], child(path, 'status'), ['idle', 'booting', 'ready', 'failed'])
  const mode = enumAt(record['mode'], child(path, 'mode'), SESSION_MODES)
  const runId = optionalAt(record['runId'], child(path, 'runId'), idAt)
  const revisionRef = optionalAt(record['revisionRef'], child(path, 'revisionRef'), idAt)
  const reason = optionalAt(record['reason'], child(path, 'reason'), textAt)
  const error = optionalAt(record['error'], child(path, 'error'), textAt)
  return {
    status,
    mode,
    ...(runId === undefined ? {} : { runId }),
    ...(revisionRef === undefined ? {} : { revisionRef }),
    ...(reason === undefined ? {} : { reason }),
    ...(error === undefined ? {} : { error }),
  }
}

function recoveryAt(value: unknown, path: string): RecoveryView {
  const record = recordAt(value, path)
  return {
    orphanRuns: stringArrayAt(presentAt(record, 'orphanRuns', path), child(path, 'orphanRuns')),
    unknownExecutions: stringArrayAt(
      presentAt(record, 'unknownExecutions', path),
      child(path, 'unknownExecutions'),
    ),
  }
}

function transcriptAt(value: unknown, path: string): TranscriptMessageView {
  const record = recordAt(value, path)
  const role = enumAt(record['role'], child(path, 'role'), ['user', 'assistant'])
  return { role, text: textAt(presentAt(record, 'text', path), child(path, 'text')) }
}

function mcpServerAt(value: unknown, path: string): McpServerHealthView {
  const record = recordAt(value, path)
  const reason = optionalAt(record['reason'], child(path, 'reason'), textAt)
  const protocolVersion = optionalAt(
    record['protocolVersion'],
    child(path, 'protocolVersion'),
    (entry, entryPath) => stringAt(entry, entryPath, { min: 1, max: 64 }),
  )
  const serverName = optionalAt(record['serverName'], child(path, 'serverName'), idAt)
  const serverVersion = optionalAt(
    record['serverVersion'],
    child(path, 'serverVersion'),
    (entry, entryPath) => stringAt(entry, entryPath, { min: 1, max: 64 }),
  )
  const stderrTail = optionalAt(record['stderrTail'], child(path, 'stderrTail'), textAt)
  return {
    id: idAt(presentAt(record, 'id', path), child(path, 'id')),
    status: stringAt(presentAt(record, 'status', path), child(path, 'status'), { min: 1, max: 64 }),
    toolCount: intAt(presentAt(record, 'toolCount', path), child(path, 'toolCount'), { min: 0 }),
    ...(reason === undefined ? {} : { reason }),
    ...(protocolVersion === undefined ? {} : { protocolVersion }),
    ...(serverName === undefined ? {} : { serverName }),
    ...(serverVersion === undefined ? {} : { serverVersion }),
    ...(stderrTail === undefined ? {} : { stderrTail }),
  }
}

function approvalAt(value: unknown, path: string): ApprovalView {
  const record = recordAt(value, path)
  const cwd = optionalAt(record['cwd'], child(path, 'cwd'), (entry, entryPath) => pathAt(entry, entryPath))
  const external = optionalAt(record['external'], child(path, 'external'), (entry, entryPath) => {
    if (entry === null) return null
    const view = recordAt(entry, entryPath)
    return {
      server: idAt(presentAt(view, 'server', entryPath), child(entryPath, 'server')),
      tool: idAt(presentAt(view, 'tool', entryPath), child(entryPath, 'tool')),
      arguments: textAt(presentAt(view, 'arguments', entryPath), child(entryPath, 'arguments')),
    }
  })
  return {
    id: idAt(presentAt(record, 'id', path), child(path, 'id')),
    proposalId: idAt(presentAt(record, 'proposalId', path), child(path, 'proposalId')),
    ...(record['toolCallId'] === undefined ? {} : { toolCallId: idAt(record['toolCallId'], child(path, 'toolCallId')) }),
    runId: idAt(presentAt(record, 'runId', path), child(path, 'runId')),
    toolName: idAt(presentAt(record, 'toolName', path), child(path, 'toolName')),
    diff: textAt(presentAt(record, 'diff', path), child(path, 'diff')),
    diffHash: idAt(presentAt(record, 'diffHash', path), child(path, 'diffHash')),
    paths: stringArrayAt(presentAt(record, 'paths', path), child(path, 'paths')),
    command: nullableAt(record['command'], child(path, 'command'), (entry, entryPath) =>
      stringAt(entry, entryPath, { min: 1, max: MAX_TEXT_CHARS }),
    ),
    args: stringArrayAt(presentAt(record, 'args', path), child(path, 'args')),
    executable: nullableAt(record['executable'], child(path, 'executable'), pathAt),
    ...(cwd === undefined ? {} : { cwd }),
    ...(record['sandboxMode'] === undefined ? {} : { sandboxMode: enumAt(record['sandboxMode'], child(path, 'sandboxMode'), ['workspace-write', 'danger-full-access'] as const) }),
    ...(record['justification'] === undefined ? {} : { justification: textAt(record['justification'], child(path, 'justification')) }),
    external: external ?? null,
    expiresAt: isoAt(presentAt(record, 'expiresAt', path), child(path, 'expiresAt')),
    requestedAt: isoAt(presentAt(record, 'requestedAt', path), child(path, 'requestedAt')),
  }
}

function verificationAt(value: unknown, path: string): VerificationView {
  const record = recordAt(value, path)
  return {
    verdict: enumAt(presentAt(record, 'verdict', path), child(path, 'verdict'), VERDICTS),
    retryable: boolAt(presentAt(record, 'retryable', path), child(path, 'retryable')),
    unmetItems: stringArrayAt(presentAt(record, 'unmetItems', path), child(path, 'unmetItems')),
    repairConditions: stringArrayAt(
      presentAt(record, 'repairConditions', path),
      child(path, 'repairConditions'),
    ),
    evaluatedAt: intAt(presentAt(record, 'evaluatedAt', path), child(path, 'evaluatedAt'), { min: 0 }),
  }
}

function buildAt(value: unknown, path: string): BuildView {
  const record = recordAt(value, path)
  const executionId = optionalAt(record['executionId'], child(path, 'executionId'), idAt)
  const exitCode = optionalAt(record['exitCode'], child(path, 'exitCode'), (entry, entryPath) =>
    intAt(entry, entryPath, { min: -1_000_000, max: 1_000_000 }),
  )
  const reason = optionalAt(record['reason'], child(path, 'reason'), (entry, entryPath) => {
    const view = recordAt(entry, entryPath)
    return {
      code: idAt(presentAt(view, 'code', entryPath), child(entryPath, 'code')),
      message: textAt(presentAt(view, 'message', entryPath), child(entryPath, 'message')),
    }
  })
  return {
    runId: idAt(presentAt(record, 'runId', path), child(path, 'runId')),
    status: enumAt(presentAt(record, 'status', path), child(path, 'status'), BUILD_STATUSES),
    command: stringAt(presentAt(record, 'command', path), child(path, 'command'), {
      min: 1,
      max: MAX_TEXT_CHARS,
    }),
    args: stringArrayAt(presentAt(record, 'args', path), child(path, 'args')),
    ...(executionId === undefined ? {} : { executionId }),
    ...(exitCode === undefined ? {} : { exitCode }),
    ...(reason === undefined ? {} : { reason }),
  }
}

function codingSessionSummaryAt(value: unknown, path: string): CodingSessionSummary {
  const record = recordAt(value, path)
  const createdAt = optionalAt(record['createdAt'], child(path, 'createdAt'), (value, field) => intAt(value, field, { min: 1 }))
  const updatedAt = optionalAt(record['updatedAt'], child(path, 'updatedAt'), (value, field) => intAt(value, field, { min: 1 }))
  const blank = optionalAt(record['blank'], child(path, 'blank'), boolAt)
  const titleSource = optionalAt(record['titleSource'], child(path, 'titleSource'), (value, field) => enumAt(value, field, ['auto', 'user'] as const))
  return {
    id: idAt(presentAt(record, 'id', path), child(path, 'id')),
    name: stringAt(presentAt(record, 'name', path), child(path, 'name'), { min: 1, max: 256 }),
    ...(createdAt === undefined ? {} : { createdAt }),
    ...(updatedAt === undefined ? {} : { updatedAt }),
    ...(blank === undefined ? {} : { blank }),
    ...(titleSource === undefined ? {} : { titleSource }),
  }
}

function codingAt(value: unknown, path: string): CodingView {
  const record = recordAt(value, path)
  const model = optionalAt(record['model'], child(path, 'model'), (entry, entryPath) => {
    const view = recordAt(entry, entryPath)
    const displayName = optionalAt(view['displayName'], child(entryPath, 'displayName'), textAt)
    const api = optionalAt(view['api'], child(entryPath, 'api'), textAt)
    const baseUrl = optionalAt(view['baseUrl'], child(entryPath, 'baseUrl'), textAt)
    return {
      providerId: idAt(presentAt(view, 'providerId', entryPath), child(entryPath, 'providerId')),
      modelId: idAt(presentAt(view, 'modelId', entryPath), child(entryPath, 'modelId')),
      ...(api === undefined ? {} : { api }),
      ...(baseUrl === undefined ? {} : { baseUrl }),
      ...(displayName === undefined ? {} : { displayName }),
      configured: boolAt(presentAt(view, 'configured', entryPath), child(entryPath, 'configured')),
      ...(view['reasoningEffort'] === undefined ? {} : { reasoningEffort: idAt(view['reasoningEffort'], child(entryPath, 'reasoningEffort')) }),
      ...(view['reasoningEfforts'] === undefined ? {} : { reasoningEfforts: arrayAt(view['reasoningEfforts'], child(entryPath, 'reasoningEfforts'), idAt) }),
    }
  })
  const sessions = optionalAt(record['sessions'], child(path, 'sessions'), (entry, entryPath) =>
    arrayAt(entry, entryPath, codingSessionSummaryAt),
  )
  const streamingText = optionalAt(record['streamingText'], child(path, 'streamingText'), textAt)
  const activeTurnId = optionalAt(record['activeTurnId'], child(path, 'activeTurnId'), idAt)
  const activeMessageTurnId = optionalAt(record['activeMessageTurnId'], child(path, 'activeMessageTurnId'), idAt)
  const terminal = optionalAt(record['terminal'], child(path, 'terminal'), (entry, entryPath) => {
    const view = recordAt(entry, entryPath)
    return {
      id: idAt(presentAt(view, 'id', entryPath), child(entryPath, 'id')),
      output: textAt(presentAt(view, 'output', entryPath), child(entryPath, 'output')),
      running: boolAt(presentAt(view, 'running', entryPath), child(entryPath, 'running')),
    }
  })
  const contextUsage = optionalAt(record['contextUsage'], child(path, 'contextUsage'), (entry, entryPath) => {
    const view = recordAt(entry, entryPath)
    return {
      tokens: nullableAt(view['tokens'] ?? null, child(entryPath, 'tokens'), (value, valuePath) => intAt(value, valuePath, { min: 0 })),
      contextWindow: intAt(presentAt(view, 'contextWindow', entryPath), child(entryPath, 'contextWindow'), { min: 1 }),
      percent: nullableAt(view['percent'] ?? null, child(entryPath, 'percent'), (value, valuePath) => intAt(value, valuePath, { min: 0, max: 100 })),
    }
  })
  return {
    workspaceRoot: pathAt(presentAt(record, 'workspaceRoot', path), child(path, 'workspaceRoot')),
    workspaceId: idAt(record['workspaceId'], child(path, 'workspaceId')),
    sessionId: idAt(presentAt(record, 'sessionId', path), child(path, 'sessionId')),
    ...(activeTurnId === undefined ? {} : { activeTurnId }),
    ...(activeMessageTurnId === undefined ? {} : { activeMessageTurnId }),
    ...(model === undefined ? {} : { model }),
    permissionMode: enumAt(presentAt(record, 'permissionMode', path), child(path, 'permissionMode'), [
      'read-only',
      'workspace-write',
      'danger-full-access',
    ]),
    ...(record['permissionOptions'] === undefined ? {} : { permissionOptions: arrayAt(record['permissionOptions'], child(path, 'permissionOptions'),
      (value, field) => enumAt(value, field, ['read-only', 'workspace-write', 'danger-full-access'])) }),
    toolCalls: arrayAt(presentAt(record, 'toolCalls', path), child(path, 'toolCalls'), codingToolCallAt),
    messages: codingMessagesAt(record['messages'], child(path, 'messages')),
    ...(sessions === undefined ? {} : { sessions }),
    ...(contextUsage === undefined ? {} : { contextUsage }),
    ...(record['compacting'] === undefined ? {} : { compacting: boolAt(record['compacting'], child(path, 'compacting')) }),
    ...(terminal === undefined ? {} : { terminal }),
    ...(streamingText === undefined ? {} : { streamingText }),
  }
}

export function parseSnapshot(value: unknown, path = 'snapshot'): Result<SnapshotV1> {
  return guard(() => {
    const record = recordAt(value, path)
    const enforcementRecord = recordAt(presentAt(record, 'enforcement', path), child(path, 'enforcement'))
    const verification = optionalAt(record['verification'], child(path, 'verification'), verificationAt)
    const humanVerification = optionalAt(
      record['humanVerification'],
      child(path, 'humanVerification'),
      (entry, entryPath) => {
        const view = recordAt(entry, entryPath)
        return { runId: idAt(presentAt(view, 'runId', entryPath), child(entryPath, 'runId')) }
      },
    )
    const build = optionalAt(record['build'], child(path, 'build'), buildAt)
    const coding = optionalAt(record['coding'], child(path, 'coding'), codingAt)
    return {
      connected: boolAt(presentAt(record, 'connected', path), child(path, 'connected')),
      runState: enumAt(presentAt(record, 'runState', path), child(path, 'runState'), RUN_STATES),
      enforcement: {
        mode: enumAt(
          presentAt(enforcementRecord, 'mode', child(path, 'enforcement')),
          child(child(path, 'enforcement'), 'mode'),
          SANDBOX_MODES,
        ),
        level: enumAt(
          presentAt(enforcementRecord, 'level', child(path, 'enforcement')),
          child(child(path, 'enforcement'), 'level'),
          ENFORCEMENT_LEVELS,
        ),
        reasons: stringArrayAt(
          presentAt(enforcementRecord, 'reasons', child(path, 'enforcement')),
          child(child(path, 'enforcement'), 'reasons'),
        ),
      },
      pending: arrayAt(presentAt(record, 'pending', path), child(path, 'pending'), approvalAt),
      changedFiles: stringArrayAt(presentAt(record, 'changedFiles', path), child(path, 'changedFiles')),
      mcp: arrayAt(presentAt(record, 'mcp', path), child(path, 'mcp'), mcpServerAt),
      session: sessionAt(presentAt(record, 'session', path), child(path, 'session')),
      recovery: recoveryAt(presentAt(record, 'recovery', path), child(path, 'recovery')),
      transcript: arrayAt(presentAt(record, 'transcript', path), child(path, 'transcript'), transcriptAt),
      ...(verification === undefined ? {} : { verification }),
      ...(humanVerification === undefined ? {} : { humanVerification }),
      ...(build === undefined ? {} : { build }),
      ...(coding === undefined ? {} : { coding }),
    }
  })
}
