/** 帧格式与逐方法参数/结果校验；main 与 Host 共用，禁止两侧各写一套。 */

import { MAX_LOG_BYTES, MAX_PROMPT_CHARS, PROTOCOL_VERSION } from './constants.js'
import { CODING_SUBMISSION_ERRORS, codingActionAt, codingContextAt, type CodingAction, type CodingActionContext, type CodingSubmissionError } from './coding.js'
import { codingFeedbackResultAt, type CodingFeedbackResult } from './coding-feedback.js'
import { codingQueryAt, codingQueryResultAt, type CodingQuery, type CodingQueryResult } from './coding-query.js'
import { codingChangesViewAt, type CodingChangesView } from './coding-changes.js'
import { projectKnowledgeRequestAt, projectKnowledgeViewAt, type ProjectKnowledgeRequest, type ProjectKnowledgeView } from './project-knowledge.js'
import { BUILD_PHASES, BUILD_PHASE_STATUSES, BUILD_TOOLCHAINS, type BuildArtifactView, type BuildToolchain, type BuildDiagnosticSummary, type BuildPhaseResult } from './mcu-build.js'
import { codingAttachmentErrorAt, codingAttachmentResultAt, codingAttachmentUploadAt, type CodingAttachmentError, type CodingAttachmentResult, type CodingAttachmentUpload } from './coding-attachments.js'
import { workspaceFileRequestAt, workspaceFileResultAt, type WorkspaceFileRequest, type WorkspaceFileResult } from './workspace-files.js'
import type { ProviderRequest, ProviderResponse } from './provider.js'
import type { ModelMetadataOverride } from './model-overrides.js'
import {
  parseSnapshot,
  SESSION_MODES,
  type FileEntryView,
  type ModelEntryView,
  type SessionMode,
  type SnapshotV1,
} from './snapshot.js'
import {
  arrayAt,
  boolAt,
  child,
  enumAt,
  fail,
  guard,
  idAt,
  intAt,
  literalAt,
  optionalAt,
  pathAt,
  presentAt,
  protocolFail,
  recordAt,
  stringArrayAt,
  stringAt,
  textAt,
  unwrap,
  type Result,
  type WireError,
  type WireErrorCode,
} from './validation.js'

export const HOST_METHODS = [
  'snapshot',
  'prompt',
  'codingAction',
  'codingQuery',
  'codingChanges',
  'projectKnowledge',
  'codingAttachment',
  'workspaceFiles',
  'decide',
  'human',
  'abort',
  'switchMode',
  'configureModel',
  'createSession',
  'switchSession',
  'renameSession',
  'removeSession',
  'listFiles',
  'readFile',
  'revertChanges',
  'compactContext',
  'terminalOpen',
  'terminalInput',
  'terminalResize',
  'terminalClose',
  'gitStatus',
  'searchFiles',
  'readCommandOutput',
  'listModels',
  'activeTasks',
  'buildLog',
  'providers',
  'shutdown',
] as const

export type HostMethod = (typeof HOST_METHODS)[number]

export const DECISIONS = ['approved', 'denied'] as const

export const HUMAN_DECISIONS = ['approved', 'rejected'] as const

export interface ActiveTaskView {
  readonly sessionId: string
  readonly runId: string
  readonly state: string
}

export type CodingAttachmentRequest = { readonly context: CodingActionContext } & (
  | { readonly kind: 'stage'; readonly upload: CodingAttachmentUpload }
  | { readonly kind: 'readImage'; readonly attachmentId: string }
)
export type CodingActionResult = { readonly sessionId: string; readonly attachmentError?: CodingAttachmentError; readonly skillError?: 'skill-unavailable'; readonly submissionError?: CodingSubmissionError; readonly duplicate?: true; readonly feedback?: CodingFeedbackResult; readonly queueError?: 'session/queue-item-not-found' | 'session/steer-unavailable' | 'session/update-queue-failed'; readonly revertChanges?: { readonly reverted: readonly string[]; readonly conflicts: readonly string[]; readonly code?: 'changes/revert-unavailable' | 'changes/revision-stale' } }

export interface MethodParams {
  readonly snapshot: undefined
  readonly prompt: { readonly text: string; readonly attachments?: readonly string[] }
  readonly codingAction: CodingAction
  readonly codingQuery: CodingQuery
  readonly codingChanges: CodingActionContext
  readonly projectKnowledge: ProjectKnowledgeRequest
  readonly codingAttachment: CodingAttachmentRequest
  readonly workspaceFiles: WorkspaceFileRequest
  readonly decide: {
    readonly runId: string
    readonly approvalId: string
    readonly decision: (typeof DECISIONS)[number]
  }
  readonly human: { readonly runId: string; readonly decision: (typeof HUMAN_DECISIONS)[number] }
  readonly abort: { readonly runId: string }
  readonly switchMode: { readonly mode: SessionMode }
  readonly configureModel: {
    readonly providerId: string
    readonly modelId: string
    readonly api: string
    readonly baseUrl?: string
    readonly apiKey?: string
    readonly displayName?: string
    readonly contextWindow?: number
  }
  readonly createSession: { readonly name?: string }
  readonly switchSession: { readonly sessionId: string }
  readonly renameSession: { readonly sessionId: string; readonly name: string }
  readonly removeSession: { readonly sessionId: string }
  readonly listFiles: { readonly path?: string }
  readonly readFile: { readonly path: string }
  readonly revertChanges: undefined
  readonly compactContext: { readonly instructions?: string }
  readonly terminalOpen: undefined
  readonly terminalInput: { readonly data: string }
  readonly terminalResize: { readonly cols: number; readonly rows: number }
  readonly terminalClose: undefined
  readonly gitStatus: undefined
  readonly searchFiles: { readonly query: string; readonly path?: string }
  readonly readCommandOutput: { readonly toolCallId: string }
  readonly listModels: undefined
  readonly providers: ProviderRequest
  readonly activeTasks: undefined
  readonly buildLog: { readonly runId: string; readonly executionId: string }
  readonly shutdown: undefined
}

export interface MethodResults {
  readonly snapshot: { readonly seq: number; readonly snapshot: SnapshotV1 }
  readonly prompt: { readonly accepted: true; readonly runId: string }
  readonly codingAction: CodingActionResult
  readonly codingQuery: CodingQueryResult
  readonly codingChanges: CodingChangesView
  readonly projectKnowledge: ProjectKnowledgeView
  readonly codingAttachment: CodingAttachmentResult
  readonly workspaceFiles: WorkspaceFileResult
  readonly decide: boolean
  readonly human: boolean
  readonly abort: boolean
  readonly switchMode: boolean
  readonly configureModel: boolean
  readonly createSession: { readonly sessionId: string }
  readonly switchSession: boolean
  readonly renameSession: boolean
  readonly removeSession: boolean
  readonly listFiles: { readonly entries: readonly FileEntryView[] }
  readonly readFile: { readonly path: string; readonly text: string; readonly truncated: boolean }
  readonly revertChanges: { readonly reverted: readonly string[]; readonly conflicts: readonly string[] }
  readonly compactContext: boolean
  readonly terminalOpen: { readonly id: string }
  readonly terminalInput: boolean
  readonly terminalResize: boolean
  readonly terminalClose: boolean
  readonly gitStatus: { readonly status: string; readonly diff: string }
  readonly searchFiles: { readonly matches: readonly string[]; readonly truncated: boolean }
  readonly readCommandOutput: {
    readonly command: string
    readonly exitCode: number | null
    readonly stdout: string
    readonly stderr: string
  }
  readonly listModels: { readonly models: readonly ModelEntryView[] }
  readonly providers: ProviderResponse
  readonly activeTasks: readonly ActiveTaskView[]
  readonly buildLog: { readonly stdout: string; readonly stderr: string; readonly truncated: boolean }
  readonly shutdown: { readonly disposed: true }
}

/** main → host：握手、调用。目录选择与 Host 重启只由 main 处理，不进入协议。 */
export interface HelloFrame {
  readonly t: 'hello'
  readonly protocol: typeof PROTOCOL_VERSION
  readonly hostInstanceId: string
  readonly workspaceRoot: string
  readonly mode: SessionMode
  readonly sessionId: string
}

export interface CallFrame {
  readonly t: 'call'
  readonly hostInstanceId: string
  readonly id: string
  readonly method: HostMethod
  readonly params: unknown
}

export interface ProjectBuildResult {
  artifacts?: readonly BuildArtifactView[]
  diagnostics?: BuildDiagnosticSummary
  phases?: readonly BuildPhaseResult[]
  operationId: string
  toolchain?: BuildToolchain
  lifecycle: string
  outcome?: string
  hexAvailable: boolean
}

export interface ProjectBuildReplyFrame {
  readonly t: 'project-build-reply'
  readonly hostInstanceId: string
  readonly id: string
  readonly records: readonly ProjectBuildResult[] | null
}

export type MainFrame = HelloFrame | CallFrame | ProjectBuildReplyFrame

/** host → main：就绪、调用结果、快照推送。 */
export interface ReadyFrame {
  readonly t: 'ready'
  readonly protocol: typeof PROTOCOL_VERSION
  readonly hostInstanceId: string
  readonly pid: number
  readonly hostVersion: string
}

export type ResultFrame =
  | {
      readonly t: 'result'
      readonly hostInstanceId: string
      readonly id: string
      readonly ok: true
      readonly value: unknown
    }
  | {
      readonly t: 'result'
      readonly hostInstanceId: string
      readonly id: string
      readonly ok: false
      readonly error: WireError
    }

export interface EventFrame {
  readonly t: 'event'
  readonly hostInstanceId: string
  readonly seq: number
  readonly snapshot: SnapshotV1
}

export interface ProjectBuildRequestFrame {
  readonly t: 'project-build-request'
  readonly hostInstanceId: string
  readonly id: string
  readonly sessionId: string
  readonly scope: 'session' | 'project'
  readonly operationId?: string
}

export type HostFrame = ReadyFrame | ResultFrame | EventFrame | ProjectBuildRequestFrame

const WIRE_ERROR_CODES: readonly WireErrorCode[] = [
  'protocol-mismatch',
  'bad-params',
  'not-ready',
  'busy',
  'unknown-method',
  'not-found',
  'host-exit',
  'timeout',
]

function protocolAt(record: Record<string, unknown>, path: string): typeof PROTOCOL_VERSION {
  if (!('protocol' in record)) fail(child(path, 'protocol'), 'required')
  if (record['protocol'] !== PROTOCOL_VERSION) {
    protocolFail(child(path, 'protocol'), `expected protocol ${PROTOCOL_VERSION}`)
  }
  return PROTOCOL_VERSION
}

function errorAt(value: unknown, path: string): WireError {
  const record = recordAt(value, path)
  return {
    code: enumAt(presentAt(record, 'code', path), child(path, 'code'), WIRE_ERROR_CODES),
    message: textAt(presentAt(record, 'message', path), child(path, 'message')),
  }
}

function promptTextAt(value: unknown, path: string): string {
  const text = stringAt(value, path, { min: 1, max: MAX_PROMPT_CHARS })
  if (text.trim().length === 0) fail(path, 'expected non-blank text')
  return text
}

function methodAt(value: unknown, path: string): HostMethod {
  return enumAt(value, path, HOST_METHODS)
}

function paramsOf(method: HostMethod, params: unknown): MethodParams[HostMethod] {
  switch (method) {
    case 'snapshot':
    case 'activeTasks':
    case 'revertChanges':
    case 'shutdown':
      if (params !== undefined) fail('params', 'expected no params')
      return undefined
    case 'prompt': {
      const record = recordAt(params, 'params')
      const attachments = optionalAt(record['attachments'], 'params.attachments', (entry, path) =>
        stringArrayAt(entry, path),
      )
      return {
        text: promptTextAt(presentAt(record, 'text', 'params'), 'params.text'),
        ...(attachments === undefined ? {} : { attachments }),
      }
    }
    case 'codingAction': return codingActionAt(params, 'params')
    case 'codingQuery': return codingQueryAt(params, 'params')
    case 'codingChanges': return codingContextAt(params, 'params')
    case 'projectKnowledge': return projectKnowledgeRequestAt(params, 'params')
    case 'codingAttachment': {
      const input = recordAt(params, 'params')
      const kind = enumAt(input['kind'], 'params.kind', ['stage', 'readImage'])
      const context = codingContextAt(input['context'], 'params.context')
      return kind === 'stage' ? { kind, context, upload: codingAttachmentUploadAt(input['upload'], 'params.upload') }
        : { kind, context, attachmentId: idAt(input['attachmentId'], 'params.attachmentId') }
    }
    case 'workspaceFiles': return workspaceFileRequestAt(params)
    case 'decide': {
      const record = recordAt(params, 'params')
      return {
        runId: idAt(presentAt(record, 'runId', 'params'), 'params.runId'),
        approvalId: idAt(presentAt(record, 'approvalId', 'params'), 'params.approvalId'),
        decision: enumAt(presentAt(record, 'decision', 'params'), 'params.decision', DECISIONS),
      }
    }
    case 'human': {
      const record = recordAt(params, 'params')
      return {
        runId: idAt(presentAt(record, 'runId', 'params'), 'params.runId'),
        decision: enumAt(
          presentAt(record, 'decision', 'params'),
          'params.decision',
          HUMAN_DECISIONS,
        ),
      }
    }
    case 'abort': {
      const record = recordAt(params, 'params')
      return { runId: idAt(presentAt(record, 'runId', 'params'), 'params.runId') }
    }
    case 'switchMode': {
      const record = recordAt(params, 'params')
      return { mode: enumAt(presentAt(record, 'mode', 'params'), 'params.mode', SESSION_MODES) }
    }
    case 'configureModel': {
      const record = recordAt(params, 'params')
      const baseUrl = optionalAt(record['baseUrl'], 'params.baseUrl', (entry, path) => textAt(entry, path))
      const apiKey = optionalAt(record['apiKey'], 'params.apiKey', (entry, path) => textAt(entry, path))
      const displayName = optionalAt(record['displayName'], 'params.displayName', (entry, path) => textAt(entry, path))
      const contextWindow = optionalAt(record['contextWindow'], 'params.contextWindow', (entry, path) => intAt(entry, path, { min: 1_024, max: 4_000_000 }))
      return {
        providerId: idAt(presentAt(record, 'providerId', 'params'), 'params.providerId'),
        modelId: idAt(presentAt(record, 'modelId', 'params'), 'params.modelId'),
        api: stringAt(presentAt(record, 'api', 'params'), 'params.api', { min: 1, max: 64 }),
        ...(baseUrl === undefined ? {} : { baseUrl }),
        ...(apiKey === undefined ? {} : { apiKey }),
        ...(displayName === undefined ? {} : { displayName }),
        ...(contextWindow === undefined ? {} : { contextWindow }),
      }
    }
    case 'createSession': {
      const record = recordAt(params, 'params')
      const name = optionalAt(record['name'], 'params.name', (entry, path) => textAt(entry, path))
      return name === undefined ? {} : { name }
    }
    case 'switchSession': {
      const record = recordAt(params, 'params')
      return { sessionId: idAt(presentAt(record, 'sessionId', 'params'), 'params.sessionId') }
    }
    case 'renameSession': {
      const record = recordAt(params, 'params')
      return {
        sessionId: idAt(presentAt(record, 'sessionId', 'params'), 'params.sessionId'),
        name: stringAt(presentAt(record, 'name', 'params'), 'params.name', { min: 1, max: 256 }),
      }
    }
    case 'removeSession': {
      const record = recordAt(params, 'params')
      return { sessionId: idAt(presentAt(record, 'sessionId', 'params'), 'params.sessionId') }
    }
    case 'listFiles': {
      const record = recordAt(params, 'params')
      const path = optionalAt(record['path'], 'params.path', (entry, valuePath) => pathAt(entry, valuePath))
      return path === undefined ? {} : { path }
    }
    case 'compactContext': {
      const record = params === undefined || params === null ? {} : recordAt(params, 'params')
      const instructions = optionalAt(record['instructions'], 'params.instructions', (entry, valuePath) => textAt(entry, valuePath))
      return instructions === undefined ? {} : { instructions }
    }
    case 'terminalOpen':
    case 'terminalClose':
    case 'gitStatus':
    case 'listModels':
      if (params !== undefined) fail('params', 'expected no params')
      return undefined
    case 'providers':
      return providerRequestAt(params, 'params')
    case 'terminalInput': {
      const record = recordAt(params, 'params')
      return { data: textAt(presentAt(record, 'data', 'params'), 'params.data') }
    }
    case 'terminalResize': {
      const record = recordAt(params, 'params')
      return {
        cols: intAt(presentAt(record, 'cols', 'params'), 'params.cols', { min: 1, max: 500 }),
        rows: intAt(presentAt(record, 'rows', 'params'), 'params.rows', { min: 1, max: 200 }),
      }
    }
    case 'readFile': {
      const record = recordAt(params, 'params')
      return { path: pathAt(presentAt(record, 'path', 'params'), 'params.path') }
    }
    case 'searchFiles': {
      const record = recordAt(params, 'params')
      const path = optionalAt(record['path'], 'params.path', (entry, valuePath) => pathAt(entry, valuePath))
      return {
        query: stringAt(presentAt(record, 'query', 'params'), 'params.query', { min: 1, max: 256 }),
        ...(path === undefined ? {} : { path }),
      }
    }
    case 'readCommandOutput': {
      const record = recordAt(params, 'params')
      return { toolCallId: idAt(presentAt(record, 'toolCallId', 'params'), 'params.toolCallId') }
    }
    case 'buildLog': {
      const record = recordAt(params, 'params')
      return {
        runId: idAt(presentAt(record, 'runId', 'params'), 'params.runId'),
        executionId: idAt(presentAt(record, 'executionId', 'params'), 'params.executionId'),
      }
    }
  }
}

export function parseHostParams<M extends HostMethod>(
  method: M,
  params: unknown,
): Result<MethodParams[M]> {
  return guard(() => paramsOf(method, params) as MethodParams[M])
}

function activeTaskAt(value: unknown, path: string): ActiveTaskView {
  const record = recordAt(value, path)
  return {
    sessionId: idAt(presentAt(record, 'sessionId', path), child(path, 'sessionId')),
    runId: idAt(presentAt(record, 'runId', path), child(path, 'runId')),
    state: stringAt(presentAt(record, 'state', path), child(path, 'state'), { min: 1, max: 64 }),
  }
}

function logBytes(text: string): number {
  return new TextEncoder().encode(text).byteLength
}

function resultOf(method: HostMethod, value: unknown): MethodResults[HostMethod] {
  switch (method) {
    case 'snapshot': {
      const record = recordAt(value, 'result')
      return {
        seq: intAt(presentAt(record, 'seq', 'result'), 'result.seq', { min: 0 }),
        snapshot: unwrap(parseSnapshot(record['snapshot'], 'result.snapshot')),
      }
    }
    case 'prompt': {
      const record = recordAt(value, 'result')
      literalAt(presentAt(record, 'accepted', 'result'), 'result.accepted', true)
      return { accepted: true, runId: idAt(presentAt(record, 'runId', 'result'), 'result.runId') }
    }
    case 'workspaceFiles': return workspaceFileResultAt(value)
    case 'codingAttachment': return codingAttachmentResultAt(value)
    case 'codingAction': {
      const record = recordAt(value, 'result')
      const attachmentError = optionalAt(record['attachmentError'], 'result.attachmentError', codingAttachmentErrorAt)
      const skillError = optionalAt(record['skillError'], 'result.skillError', (entry, path) => literalAt(entry, path, 'skill-unavailable'))
      const submissionError = optionalAt(record['submissionError'], 'result.submissionError', (entry, path) => enumAt(entry, path, CODING_SUBMISSION_ERRORS))
      const duplicate = optionalAt(record['duplicate'], 'result.duplicate', (entry, path) => {
        if (entry !== true) fail(path, 'expected true')
        return true as const
      })
      const feedback = optionalAt(record['feedback'], 'result.feedback', codingFeedbackResultAt)
      const queueError = optionalAt(record['queueError'], 'result.queueError', (entry, path) => enumAt(entry, path,
        ['session/queue-item-not-found', 'session/steer-unavailable', 'session/update-queue-failed'] as const))
      const revertChanges = optionalAt(record['revertChanges'], 'result.revertChanges', (entry, path) => {
        const value = recordAt(entry, path)
        const code = optionalAt(value['code'], `${path}.code`, (item, itemPath) => enumAt(item, itemPath, ['changes/revert-unavailable', 'changes/revision-stale'] as const))
        return { reverted: stringArrayAt(presentAt(value, 'reverted', path), `${path}.reverted`),
          conflicts: stringArrayAt(presentAt(value, 'conflicts', path), `${path}.conflicts`), ...(code === undefined ? {} : { code }) }
      })
      return { sessionId: idAt(record['sessionId'], 'result.sessionId'), ...(attachmentError === undefined ? {} : { attachmentError }),
        ...(skillError === undefined ? {} : { skillError }),
        ...(submissionError === undefined ? {} : { submissionError }), ...(duplicate === undefined ? {} : { duplicate }),
        ...(feedback === undefined ? {} : { feedback }), ...(queueError === undefined ? {} : { queueError }),
        ...(revertChanges === undefined ? {} : { revertChanges }) }
    }
    case 'codingQuery': return codingQueryResultAt(value, 'result')
    case 'codingChanges': return codingChangesViewAt(value, 'result')
    case 'projectKnowledge': return projectKnowledgeViewAt(value, 'result')
    case 'decide':
    case 'human':
    case 'abort':
    case 'switchMode':
    case 'configureModel':
    case 'switchSession':
    case 'renameSession':
    case 'removeSession':
      return boolAt(value, 'result')
    case 'createSession': {
      const record = recordAt(value, 'result')
      return { sessionId: idAt(presentAt(record, 'sessionId', 'result'), 'result.sessionId') }
    }
    case 'listFiles': {
      const record = recordAt(value, 'result')
      return {
        entries: arrayAt(presentAt(record, 'entries', 'result'), 'result.entries', (entry, path) => {
          const view = recordAt(entry, path)
          return {
            name: stringAt(presentAt(view, 'name', path), child(path, 'name'), { min: 1, max: 256 }),
            path: pathAt(presentAt(view, 'path', path), child(path, 'path')),
            type: enumAt(presentAt(view, 'type', path), child(path, 'type'), ['file', 'directory']),
          }
        }),
      }
    }
    case 'readFile': {
      const record = recordAt(value, 'result')
      return {
        path: pathAt(presentAt(record, 'path', 'result'), 'result.path'),
        text: textAt(presentAt(record, 'text', 'result'), 'result.text'),
        truncated: boolAt(presentAt(record, 'truncated', 'result'), 'result.truncated'),
      }
    }
    case 'revertChanges': {
      const record = recordAt(value, 'result')
      return {
        reverted: stringArrayAt(presentAt(record, 'reverted', 'result'), 'result.reverted'),
        conflicts: stringArrayAt(presentAt(record, 'conflicts', 'result'), 'result.conflicts'),
      }
    }
    case 'compactContext':
    case 'terminalInput':
    case 'terminalResize':
    case 'terminalClose':
      return boolAt(value, 'result')
    case 'terminalOpen': {
      const record = recordAt(value, 'result')
      return { id: idAt(presentAt(record, 'id', 'result'), 'result.id') }
    }
    case 'gitStatus': {
      const record = recordAt(value, 'result')
      return {
        status: textAt(presentAt(record, 'status', 'result'), 'result.status'),
        diff: textAt(presentAt(record, 'diff', 'result'), 'result.diff'),
      }
    }
    case 'searchFiles': {
      const record = recordAt(value, 'result')
      return {
        matches: stringArrayAt(presentAt(record, 'matches', 'result'), 'result.matches'),
        truncated: boolAt(presentAt(record, 'truncated', 'result'), 'result.truncated'),
      }
    }
    case 'listModels': {
      const record = recordAt(value, 'result')
      return {
        models: arrayAt(presentAt(record, 'models', 'result'), 'result.models', (entry, path) => {
          const view = recordAt(entry, path)
          return {
            providerId: idAt(presentAt(view, 'providerId', path), child(path, 'providerId')),
            modelId: idAt(presentAt(view, 'modelId', path), child(path, 'modelId')),
            name: stringAt(presentAt(view, 'name', path), child(path, 'name'), { min: 1, max: 256 }),
          }
        }),
      }
    }
    case 'providers':
      return providerResponseAt(value, 'result')
    case 'readCommandOutput': {
      const record = recordAt(value, 'result')
      const exitCode = optionalAt(record['exitCode'], 'result.exitCode', (entry, path) =>
        intAt(entry, path, { min: -1_000_000, max: 1_000_000 }),
      )
      return {
        command: textAt(presentAt(record, 'command', 'result'), 'result.command'),
        exitCode: exitCode ?? null,
        stdout: textAt(presentAt(record, 'stdout', 'result'), 'result.stdout'),
        stderr: textAt(presentAt(record, 'stderr', 'result'), 'result.stderr'),
      }
    }
    case 'activeTasks':
      return arrayAt(value, 'result', activeTaskAt)
    case 'buildLog': {
      const record = recordAt(value, 'result')
      const stdout = textAt(presentAt(record, 'stdout', 'result'), 'result.stdout')
      const stderr = textAt(presentAt(record, 'stderr', 'result'), 'result.stderr')
      if (logBytes(stdout) + logBytes(stderr) > MAX_LOG_BYTES) {
        fail('result', `build log exceeds ${MAX_LOG_BYTES} bytes`)
      }
      return {
        stdout,
        stderr,
        truncated: boolAt(presentAt(record, 'truncated', 'result'), 'result.truncated'),
      }
    }
    case 'shutdown': {
      const record = recordAt(value, 'result')
      literalAt(presentAt(record, 'disposed', 'result'), 'result.disposed', true)
      return { disposed: true }
    }
  }
}

export function parseHostResult<M extends HostMethod>(
  method: M,
  value: unknown,
): Result<MethodResults[M]> {
  return guard(() => resultOf(method, value) as MethodResults[M])
}

export function buildDiagnosticAt(value: unknown, path: string): BuildDiagnosticSummary {
  const record = recordAt(value, path)
  const errors = optionalAt(record['errors'], child(path, 'errors'), (entry, field) => intAt(entry, field, { min: 0 }))
  const warnings = optionalAt(record['warnings'], child(path, 'warnings'), (entry, field) => intAt(entry, field, { min: 0 }))
  const flashBytes = optionalAt(record['flashBytes'], child(path, 'flashBytes'), (entry, field) => intAt(entry, field, { min: 0 }))
  const ramBytes = optionalAt(record['ramBytes'], child(path, 'ramBytes'), (entry, field) => intAt(entry, field, { min: 0 }))
  const first = optionalAt(record['first'], child(path, 'first'), (entry, field) => {
    const diagnostic = recordAt(entry, field)
    return {
      severity: enumAt(diagnostic['severity'], child(field, 'severity'), ['error', 'warning']),
      message: stringAt(diagnostic['message'], child(field, 'message'), { min: 1, max: 512 }),
    }
  })
  return {
    phase: enumAt(record['phase'], child(path, 'phase'), BUILD_PHASES),
    logEvidenceId: idAt(record['logEvidenceId'], child(path, 'logEvidenceId')),
    ...(errors === undefined ? {} : { errors }),
    ...(warnings === undefined ? {} : { warnings }),
    ...(flashBytes === undefined ? {} : { flashBytes }),
    ...(ramBytes === undefined ? {} : { ramBytes }),
    ...(first === undefined ? {} : { first }),
  }
}

export function parseMainFrame(value: unknown): Result<MainFrame> {
  return guard(() => {
    const record = recordAt(value, 'frame')
    const kind = record['t']
    if (kind === 'project-build-reply') {
      const raw = presentAt(record, 'records', 'frame')
      if (raw !== null && (!Array.isArray(raw) || raw.length > 8)) fail('frame.records', 'expected up to eight build records or null')
      return {
        t: kind,
        hostInstanceId: idAt(record['hostInstanceId'], 'frame.hostInstanceId'),
        id: idAt(record['id'], 'frame.id'),
        records: raw === null ? null : (raw as unknown[]).map((item, index) => {
          const path = `frame.records[${index}]`
          const row = recordAt(item, path)
          const diagnostics = optionalAt(row['diagnostics'], child(path, 'diagnostics'), buildDiagnosticAt)
          const phases = optionalAt(row['phases'], child(path, 'phases'), (value, field) => {
            if (!Array.isArray(value) || value.length > BUILD_PHASES.length) fail(field, 'expected up to two build phases')
            const items = arrayAt(value, field, (entry, entryPath) => {
              const phase = recordAt(entry, entryPath)
              return {
                phase: enumAt(phase['phase'], child(entryPath, 'phase'), BUILD_PHASES),
                status: enumAt(phase['status'], child(entryPath, 'status'), BUILD_PHASE_STATUSES),
              }
            })
            if (new Set(items.map(item => item.phase)).size !== items.length) fail(field, 'expected distinct build phases')
            return items
          })
          const hexAvailable = boolAt(row['hexAvailable'], child(path, 'hexAvailable'))
          const artifacts = optionalAt(row['artifacts'], child(path, 'artifacts'), (value, field) =>
            arrayAt(value, field, (entry, entryPath) => {
              const artifact = recordAt(entry, entryPath)
              const sha256 = stringAt(artifact['sha256'], child(entryPath, 'sha256'), { min: 64, max: 64 })
              if (!/^[a-f0-9]{64}$/u.test(sha256)) fail(child(entryPath, 'sha256'), 'expected SHA-256')
              return {
                artifactId: idAt(artifact['artifactId'], child(entryPath, 'artifactId')),
                label: stringAt(artifact['label'], child(entryPath, 'label'), { max: 128 }),
                sha256,
                size: intAt(artifact['size'], child(entryPath, 'size'), { min: 1 }),
              }
            }))
          if (artifacts !== undefined && !hexAvailable) fail(child(path, 'artifacts'), 'expected confirmed artifacts')
          return {
            ...(diagnostics === undefined ? {} : { diagnostics }),
            ...(phases === undefined ? {} : { phases }),
            ...(artifacts === undefined ? {} : { artifacts }),
            operationId: idAt(row['operationId'], child(path, 'operationId')),
            ...(row['toolchain'] === undefined ? {} : { toolchain: enumAt(row['toolchain'], child(path, 'toolchain'), BUILD_TOOLCHAINS) }),
            lifecycle: idAt(row['lifecycle'], child(path, 'lifecycle')),
            ...(row['outcome'] === undefined ? {} : { outcome: idAt(row['outcome'], child(path, 'outcome')) }),
            hexAvailable,
          }
        }),
      }
    }
    if (kind === 'hello') {
      return {
        t: 'hello',
        protocol: protocolAt(record, 'frame'),
        hostInstanceId: idAt(presentAt(record, 'hostInstanceId', 'frame'), 'frame.hostInstanceId'),
        workspaceRoot: pathAt(presentAt(record, 'workspaceRoot', 'frame'), 'frame.workspaceRoot'),
        mode: enumAt(presentAt(record, 'mode', 'frame'), 'frame.mode', SESSION_MODES),
        sessionId: idAt(presentAt(record, 'sessionId', 'frame'), 'frame.sessionId'),
      }
    }
    if (kind === 'call') {
      const method = methodAt(presentAt(record, 'method', 'frame'), 'frame.method')
      return {
        t: 'call',
        hostInstanceId: idAt(presentAt(record, 'hostInstanceId', 'frame'), 'frame.hostInstanceId'),
        id: idAt(presentAt(record, 'id', 'frame'), 'frame.id'),
        method,
        params: unwrap(parseHostParams(method, record['params'])),
      }
    }
    fail('frame.t', `unknown frame type: ${String(kind)}`)
  })
}

export function parseHostFrame(value: unknown): Result<HostFrame> {
  return guard(() => {
    const record = recordAt(value, 'frame')
    const kind = record['t']
    if (kind === 'project-build-request') {
      if (Object.keys(record).some(key => !['t', 'hostInstanceId', 'id', 'sessionId', 'scope', 'operationId'].includes(key))) {
        fail('frame', 'build read is scoped to the active Host project')
      }
      return {
        t: kind,
        hostInstanceId: idAt(record['hostInstanceId'], 'frame.hostInstanceId'),
        id: idAt(record['id'], 'frame.id'),
        sessionId: idAt(record['sessionId'], 'frame.sessionId'),
        scope: enumAt(record['scope'], 'frame.scope', ['session', 'project']),
        ...(record['operationId'] === undefined ? {} : { operationId: idAt(record['operationId'], 'frame.operationId') }),
      }
    }
    if (kind === 'ready') {
      return {
        t: 'ready',
        protocol: protocolAt(record, 'frame'),
        hostInstanceId: idAt(presentAt(record, 'hostInstanceId', 'frame'), 'frame.hostInstanceId'),
        pid: intAt(presentAt(record, 'pid', 'frame'), 'frame.pid', { min: 1 }),
        hostVersion: stringAt(presentAt(record, 'hostVersion', 'frame'), 'frame.hostVersion', {
          min: 1,
          max: 64,
        }),
      }
    }
    if (kind === 'result') {
      const hostInstanceId = idAt(
        presentAt(record, 'hostInstanceId', 'frame'),
        'frame.hostInstanceId',
      )
      const id = idAt(presentAt(record, 'id', 'frame'), 'frame.id')
      if (boolAt(presentAt(record, 'ok', 'frame'), 'frame.ok')) {
        return {
          t: 'result',
          hostInstanceId,
          id,
          ok: true,
          value: presentAt(record, 'value', 'frame'),
        }
      }
      return {
        t: 'result',
        hostInstanceId,
        id,
        ok: false,
        error: errorAt(presentAt(record, 'error', 'frame'), 'frame.error'),
      }
    }
    if (kind === 'event') {
      return {
        t: 'event',
        hostInstanceId: idAt(presentAt(record, 'hostInstanceId', 'frame'), 'frame.hostInstanceId'),
        seq: intAt(presentAt(record, 'seq', 'frame'), 'frame.seq', { min: 0 }),
        snapshot: unwrap(parseSnapshot(record['snapshot'], 'frame.snapshot')),
      }
    }
    fail('frame.t', `unknown frame type: ${String(kind)}`)
  })
}

export function isHostMethod(value: unknown): value is HostMethod {
  return typeof value === 'string' && (HOST_METHODS as readonly string[]).includes(value)
}

const PROVIDER_OPS = ['status', 'setApiKey', 'clearCredential', 'listEndpoints', 'saveEndpoint', 'removeEndpoint', 'probeEndpoint', 'modelCatalog'] as const

function endpointModelAt(entry: unknown, path: string): { id: string; name?: string; contextWindow?: number | null; reasoning?: boolean; vision?: boolean } {
  const view = recordAt(entry, path)
  return {
    id: textAt(presentAt(view, 'id', path), child(path, 'id')),
    ...(view['name'] === undefined ? {} : { name: textAt(view['name'], child(path, 'name')) }),
    ...(view['contextWindow'] === undefined ? {} : { contextWindow: view['contextWindow'] === null ? null : intAt(view['contextWindow'], child(path, 'contextWindow'), { min: 0 }) }),
    ...(view['reasoning'] === undefined ? {} : { reasoning: boolAt(view['reasoning'], child(path, 'reasoning')) }),
    ...(view['vision'] === undefined ? {} : { vision: boolAt(view['vision'], child(path, 'vision')) }),
  }
}

function providerRequestAt(params: unknown, path: string): ProviderRequest {
  const record = recordAt(params, path)
  const op = enumAt(presentAt(record, 'op', path), child(path, 'op'), PROVIDER_OPS)
  switch (op) {
    case 'status':
    case 'listEndpoints':
    case 'modelCatalog':
      return { op }
    case 'setApiKey':
      return {
        op,
        providerId: textAt(presentAt(record, 'providerId', path), child(path, 'providerId')),
        apiKey: textAt(presentAt(record, 'apiKey', path), child(path, 'apiKey')),
      }
    case 'clearCredential':
      return { op, providerId: textAt(presentAt(record, 'providerId', path), child(path, 'providerId')) }
    case 'removeEndpoint':
      return { op, id: textAt(presentAt(record, 'id', path), child(path, 'id')) }
    case 'probeEndpoint':
      return {
        op,
        baseUrl: textAt(presentAt(record, 'baseUrl', path), child(path, 'baseUrl')),
        ...(record['apiKey'] === undefined ? {} : { apiKey: textAt(record['apiKey'], child(path, 'apiKey')) }),
      }
    case 'saveEndpoint': {
      const endpoint = recordAt(presentAt(record, 'endpoint', path), child(path, 'endpoint'))
      return {
        op,
        endpoint: {
          ...(endpoint['id'] === undefined ? {} : { id: textAt(endpoint['id'], child(path, 'endpoint.id')) }),
          name: textAt(presentAt(endpoint, 'name', path), child(path, 'endpoint.name')),
          baseUrl: textAt(presentAt(endpoint, 'baseUrl', path), child(path, 'endpoint.baseUrl')),
          ...(endpoint['apiKey'] === undefined ? {} : { apiKey: textAt(endpoint['apiKey'], child(path, 'endpoint.apiKey')) }),
          models: arrayAt(presentAt(endpoint, 'models', path), child(path, 'endpoint.models'), (entry, p) => endpointModelAt(entry, p)),
        },
      }
    }
  }
}

function providerStatusViewAt(value: unknown, path: string) {
  const view = recordAt(value, path)
  const kind = view['kind']
  return {
    id: textAt(presentAt(view, 'id', path), child(path, 'id')),
    name: textAt(presentAt(view, 'name', path), child(path, 'name')),
    configured: boolAt(presentAt(view, 'configured', path), child(path, 'configured')),
    ...(kind === undefined ? {} : { kind: enumAt(kind, child(path, 'kind'), ['api-key', 'oauth', 'env', 'models-json', 'other'] as const) }),
    ...(view['detail'] === undefined ? {} : { detail: textAt(view['detail'], child(path, 'detail')) }),
    ...(view['canApiKey'] === undefined ? {} : { canApiKey: boolAt(view['canApiKey'], child(path, 'canApiKey')) }),
    ...(view['canLogout'] === undefined ? {} : { canLogout: boolAt(view['canLogout'], child(path, 'canLogout')) }),
    ...(view['modelCount'] === undefined ? {} : { modelCount: intAt(view['modelCount'], child(path, 'modelCount'), { min: 0 }) }),
  }
}

function customEndpointViewAt(value: unknown, path: string) {
  const view = recordAt(value, path)
  return {
    id: textAt(presentAt(view, 'id', path), child(path, 'id')),
    name: textAt(presentAt(view, 'name', path), child(path, 'name')),
    baseUrl: textAt(presentAt(view, 'baseUrl', path), child(path, 'baseUrl')),
    models: arrayAt(presentAt(view, 'models', path), child(path, 'models'), (entry, p) => endpointModelAt(entry, p)),
    hasKey: boolAt(presentAt(view, 'hasKey', path), child(path, 'hasKey')),
  }
}

function endpointsAt(value: unknown, path: string) {
  return arrayAt(value, path, (entry, p) => customEndpointViewAt(entry, p))
}

function modelDefaultsAt(value: unknown, path: string): ModelMetadataOverride {
  const row = recordAt(value, path)
  const name = optionalAt(row['name'], child(path, 'name'), textAt)
  const contextWindow = optionalAt(row['contextWindow'], child(path, 'contextWindow'), (item, p) => intAt(item, p, { min: 1 }))
  const maxTokens = optionalAt(row['maxTokens'], child(path, 'maxTokens'), (item, p) => intAt(item, p, { min: 0 }))
  const vision = optionalAt(row['vision'], child(path, 'vision'), boolAt)
  const reasoning = optionalAt(row['reasoning'], child(path, 'reasoning'), (item, p) => item === false ? false as const
    : Object.fromEntries(Object.entries(recordAt(item, p)).map(([key, wire]) => [key, textAt(wire, child(p, key))])))
  return { ...(name === undefined ? {} : { name }), ...(contextWindow === undefined ? {} : { contextWindow }),
    ...(maxTokens === undefined ? {} : { maxTokens }), ...(vision === undefined ? {} : { vision }), ...(reasoning === undefined ? {} : { reasoning }) }
}

function providerResponseAt(value: unknown, path: string): ProviderResponse {
  const record = recordAt(value, path)
  const op = enumAt(presentAt(record, 'op', path), child(path, 'op'), PROVIDER_OPS)
  switch (op) {
    case 'status': {
      const status = recordAt(presentAt(record, 'status', path), child(path, 'status'))
      return {
        op,
        status: {
          providers: arrayAt(presentAt(status, 'providers', path), child(path, 'status.providers'), (entry, p) => providerStatusViewAt(entry, p)),
          modelsPath: textAt(presentAt(status, 'modelsPath', path), child(path, 'status.modelsPath')),
          authPath: textAt(presentAt(status, 'authPath', path), child(path, 'status.authPath')),
        },
      }
    }
    case 'setApiKey':
    case 'clearCredential':
      return { op, ok: boolAt(presentAt(record, 'ok', path), child(path, 'ok')) }
    case 'listEndpoints':
      return { op, endpoints: endpointsAt(presentAt(record, 'endpoints', path), child(path, 'endpoints')) }
    case 'saveEndpoint':
      return {
        op,
        endpoint: customEndpointViewAt(presentAt(record, 'endpoint', path), child(path, 'endpoint')),
        endpoints: endpointsAt(presentAt(record, 'endpoints', path), child(path, 'endpoints')),
      }
    case 'removeEndpoint':
      return { op, endpoints: endpointsAt(presentAt(record, 'endpoints', path), child(path, 'endpoints')) }
    case 'probeEndpoint': {
      const result = recordAt(presentAt(record, 'result', path), child(path, 'result'))
      return {
        op,
        result: {
          ok: true,
          models: arrayAt(presentAt(result, 'models', path), child(path, 'result.models'), (entry, p) => endpointModelAt(entry, p)),
        },
      }
    }
    case 'modelCatalog':
      return {
        op,
        models: arrayAt(presentAt(record, 'models', path), child(path, 'models'), (entry, p) => {
          const view = recordAt(entry, p)
          return {
            providerId: textAt(presentAt(view, 'providerId', p), child(p, 'providerId')),
            providerName: textAt(presentAt(view, 'providerName', p), child(p, 'providerName')),
            modelId: textAt(presentAt(view, 'modelId', p), child(p, 'modelId')),
            modelName: textAt(presentAt(view, 'modelName', p), child(p, 'modelName')),
            ...(view['api'] === undefined ? {} : { api: textAt(view['api'], child(p, 'api')) }),
            ...(view['baseUrl'] === undefined ? {} : { baseUrl: textAt(view['baseUrl'], child(p, 'baseUrl')) }),
            reasoningEfforts: stringArrayAt(presentAt(view, 'reasoningEfforts', p), child(p, 'reasoningEfforts')),
            ...(view['defaultEffort'] === undefined ? {} : { defaultEffort: textAt(view['defaultEffort'], child(p, 'defaultEffort')) }),
            ...(view['defaults'] === undefined ? {} : { defaults: modelDefaultsAt(view['defaults'], child(p, 'defaults')) }),
          }
        }),
      }
  }
}

/** 传输层用来挡跑飞的大对象；解析器本身只做字段级上限。 */
export function frameBytes(value: unknown): number {
  try {
    const json = JSON.stringify(value)
    if (json === undefined) return Number.POSITIVE_INFINITY
    return new TextEncoder().encode(json).byteLength
  } catch {
    return Number.POSITIVE_INFINITY
  }
}
