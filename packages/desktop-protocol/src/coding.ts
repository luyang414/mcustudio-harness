import { codingQuestionRefAt, codingQuestionAnswerAt, type CodingQuestionRef, type CodingQuestionSubmission } from './coding-questions.js'
import { MAX_PROMPT_CHARS } from './constants.js'
import { boardImportPathAt } from './coding-board-import.js'
import { codingFeedbackAt, type CodingFeedbackRequest } from './coding-feedback.js'
import { codingContextAt, type CodingActionContext } from './coding-context.js'
import { codingPromptTemplateReferenceAt, type CodingPromptTemplateReference } from './coding-query.js'
import { knowledgeQueryEvidenceAt, type KnowledgeQueryEvidence } from './coding-knowledge.js'
import { presentedFilesAt, type PresentedFile } from './coding-deliverables.js'
import { ATTACHMENT_LIMITS, codingFileAttachmentAt, codingImageAttachmentAt, type CodingFileAttachment, type CodingImageAttachment } from './coding-attachments.js'
import { arrayAt, boolAt, child, enumAt, fail, idAt, intAt, numberAt, optionalAt, pathAt, presentAt, recordAt, stringAt, textAt } from './validation.js'

export { codingContextAt, type CodingActionContext }

export type CodingPermissionMode = 'read-only' | 'workspace-write' | 'danger-full-access'

/** 工作区模式下的命令审批策略；设备写操作不受此设置影响，始终确认。 */
export type CommandApprovalPolicy = 'auto' | 'ask'
export type CodingApprovalDecision = 'approved' | 'approved-build' | 'denied'
export const AGENT_PRESET_ERROR_CODES = ['agent-preset/invalid', 'agent-preset/not-found', 'agent-preset/unavailable', 'agent-preset/locked', 'agent-preset/busy'] as const
export type CodingAgentPresetErrorCode = (typeof AGENT_PRESET_ERROR_CODES)[number]
export interface CodingAgentPresetError {
  readonly code: CodingAgentPresetErrorCode
  readonly message: string
}
export const CODING_SUBMISSION_ERRORS = ['request-conflict', 'recovery-required', 'queue-full', 'attachment-steer-unavailable', 'submission-unavailable', 'knowledge-unavailable', 'prompt-template-unavailable'] as const
export type CodingSubmissionError = typeof CODING_SUBMISSION_ERRORS[number]

export type CodingAction = { readonly context: CodingActionContext } & (
  | ({ readonly kind: 'answerQuestion' } & CodingQuestionSubmission)
  | ({ readonly kind: 'cancelQuestion' } & CodingQuestionRef)
  | { readonly kind: 'revertChanges'; readonly revision: string }
  | { readonly kind: 'prompt'; readonly text: string; readonly requestId?: string; readonly delivery?: 'queue' | 'steer'; readonly receipts?: readonly string[]; readonly boardImportPath?: string; readonly promptTemplate?: CodingPromptTemplateReference }
  | { readonly kind: 'abort'; readonly turnId: string }
  | { readonly kind: 'decide'; readonly turnId: string; readonly runId: string; readonly approvalId: string; readonly decision: CodingApprovalDecision }
  | { readonly kind: 'createSession'; readonly agentPreset?: string; readonly reuseInitial?: boolean }
  | { readonly kind: 'selectAgentPreset'; readonly agentPreset: string }
  | { readonly kind: 'compact' }
  | { readonly kind: 'setPermissionMode'; readonly mode: CodingPermissionMode }
  | { readonly kind: 'renameSession'; readonly name: string; readonly targetSessionId?: string }
  | { readonly kind: 'selectModel'; readonly providerId: string; readonly modelId: string; readonly reasoningEffort?: string }
  | { readonly kind: 'forkSession'; readonly sourceMessageId: string }
  | { readonly kind: 'goal'; readonly operation: 'create'; readonly objective: string; readonly maxGoalRounds?: number }
  | { readonly kind: 'goal'; readonly operation: 'edit'; readonly id: string; readonly revision: number; readonly objective: string }
  | { readonly kind: 'goal'; readonly operation: 'pause' | 'resume' | 'clear'; readonly id: string; readonly revision: number }
  | { readonly kind: 'setPlanMode'; readonly active: boolean }
  | { readonly kind: 'feedback'; readonly request: CodingFeedbackRequest }
  | { readonly kind: 'switchSession'; readonly targetSessionId: string; readonly agentPreset?: string }
  | { readonly kind: 'updateQueue'; readonly itemId: string; readonly action: CodingQueueAction }
  | { readonly kind: 'acknowledgeQueueRecovery'; readonly recoveryId: string; readonly revision: number }
)

/** DSH 队列条目的编辑/删除/插话操作；对应 session/updateQueue 的 action。 */
export type CodingQueueAction =
  | { readonly type: 'edit'; readonly text: string }
  | { readonly type: 'remove' }
  | { readonly type: 'steer' }

export function matchesCodingContext(
  hostInstanceId: string | undefined,
  coding: Omit<CodingActionContext, 'hostInstanceId'> | undefined,
  context: CodingActionContext,
): boolean {
  return hostInstanceId === context.hostInstanceId && coding?.workspaceId === context.workspaceId && coding.sessionId === context.sessionId
}

export function codingActionAt(value: unknown, path: string): CodingAction {
  const record = recordAt(value, path)
  const kind = enumAt(record['kind'], child(path, 'kind'), ['answerQuestion', 'cancelQuestion', 'revertChanges', 'prompt', 'abort', 'decide', 'createSession', 'selectAgentPreset', 'switchSession', 'compact', 'setPermissionMode', 'renameSession', 'selectModel', 'forkSession', 'goal', 'setPlanMode', 'feedback', 'updateQueue', 'acknowledgeQueueRecovery'])
  const context = codingContextAt(record['context'], child(path, 'context'))
  const fields: readonly string[] = { answerQuestion: ['questionId', 'turnId', 'callId', 'revision', 'answers'], cancelQuestion: ['questionId', 'turnId', 'callId', 'revision'], revertChanges: ['revision'], prompt: ['text', 'delivery', 'receipts', 'requestId', 'boardImportPath', 'promptTemplate'], abort: ['turnId'], decide: ['turnId', 'runId', 'approvalId', 'decision'], createSession: ['agentPreset', 'reuseInitial'], selectAgentPreset: ['agentPreset'], switchSession: ['targetSessionId', 'agentPreset'], compact: [], setPermissionMode: ['mode'], renameSession: ['name', 'targetSessionId'], selectModel: ['providerId', 'modelId', 'reasoningEffort'], forkSession: ['sourceMessageId'], goal: ['operation', 'objective', 'maxGoalRounds', 'id', 'revision'], setPlanMode: ['active'], feedback: ['request'], updateQueue: ['itemId', 'action'], acknowledgeQueueRecovery: ['recoveryId', 'revision'] }[kind]
  for (const key of Object.keys(record)) {
    if (key !== 'kind' && key !== 'context' && !fields.includes(key)) fail(child(path, key), 'unsupported action field')
  }
  switch (kind) {
    case 'answerQuestion': return { kind, context, ...codingQuestionRefAt(record, path), answers: arrayAt(record['answers'], child(path, 'answers'), codingQuestionAnswerAt) }
    case 'cancelQuestion': return { kind, context, ...codingQuestionRefAt(record, path) }
    case 'revertChanges': return { kind, context, revision: idAt(record['revision'], child(path, 'revision')) }
    case 'feedback': return { kind, context, request: codingFeedbackAt(record['request'], child(path, 'request')) }
    case 'goal': {
      const operation = enumAt(record['operation'], child(path, 'operation'), ['create', 'edit', 'pause', 'resume', 'clear'])
      if (operation === 'create') {
        if (record['id'] !== undefined || record['revision'] !== undefined) fail(child(path, 'id'), 'unexpected goal reference')
        const objective = stringAt(record['objective'], child(path, 'objective'), { min: 1, max: 8192 })
        if (objective.trim() === '') fail(child(path, 'objective'), 'expected non-blank objective')
        return { kind, operation, context,
          objective,
          ...(record['maxGoalRounds'] === undefined ? {} : { maxGoalRounds: intAt(record['maxGoalRounds'], child(path, 'maxGoalRounds'), { min: 1, max: 1000 }) }) }
      }
      const id = idAt(record['id'], child(path, 'id'))
      const revision = intAt(record['revision'], child(path, 'revision'), { min: 1 })
      if (operation === 'edit') {
        const objective = stringAt(record['objective'], child(path, 'objective'), { min: 1, max: 8192 })
        if (objective.trim() === '') fail(child(path, 'objective'), 'expected non-blank objective')
        return { kind, operation, context, id, revision, objective }
      }
      if (record['objective'] !== undefined || record['maxGoalRounds'] !== undefined) fail(child(path, 'objective'), 'unexpected goal edit')
      return { kind, operation, context, id, revision }
    }
    case 'setPlanMode': return { kind, context, active: boolAt(record['active'], child(path, 'active')) }
    case 'forkSession': return { kind, context, sourceMessageId: idAt(record['sourceMessageId'], child(path, 'sourceMessageId')) }
    case 'selectModel': return { kind, context, providerId: idAt(record['providerId'], child(path, 'providerId')), modelId: idAt(record['modelId'], child(path, 'modelId')),
      ...(record['reasoningEffort'] === undefined ? {} : { reasoningEffort: idAt(record['reasoningEffort'], child(path, 'reasoningEffort')) }) }
    case 'setPermissionMode': return { kind, context, mode: enumAt(record['mode'], child(path, 'mode'), ['read-only', 'workspace-write', 'danger-full-access']) }
    case 'renameSession': return { kind, context, name: stringAt(record['name'], child(path, 'name'), { min: 1, max: 256 }),
      ...(record['targetSessionId'] === undefined ? {} : { targetSessionId: stringAt(record['targetSessionId'], child(path, 'targetSessionId'), { min: 1, max: 256 }) }) }
    case 'prompt': {
      const text = stringAt(record['text'], child(path, 'text'), { min: 0, max: MAX_PROMPT_CHARS })
      const receipts = optionalAt(record['receipts'], child(path, 'receipts'), (value, field) => {
        if (!Array.isArray(value) || value.length === 0 || value.length > ATTACHMENT_LIMITS.maxFiles) fail(field, 'invalid receipt count')
        const parsed = arrayAt(value, field, idAt)
        if (new Set(parsed).size !== parsed.length) fail(field, 'duplicate receipts')
        return parsed
      })
      if (text.trim() === '' && receipts === undefined) fail(child(path, 'text'), 'expected non-blank text or attachments')
      const requestId = optionalAt(record['requestId'], child(path, 'requestId'), idAt)
      const boardImportPath = optionalAt(record['boardImportPath'], child(path, 'boardImportPath'), boardImportPathAt)
      const promptTemplate = optionalAt(record['promptTemplate'], child(path, 'promptTemplate'), codingPromptTemplateReferenceAt)
      if (promptTemplate !== undefined && (requestId !== undefined || receipts !== undefined || record['delivery'] !== undefined || boardImportPath !== undefined)) {
        fail(child(path, 'promptTemplate'), 'a template command requires immediate submission of plain text')
      }
      return { kind, context, text, ...(requestId === undefined ? {} : { requestId }), ...(record['delivery'] === undefined ? {} : { delivery: enumAt(record['delivery'], child(path, 'delivery'), ['queue', 'steer']) }), ...(receipts === undefined ? {} : { receipts }),
        ...(boardImportPath === undefined ? {} : { boardImportPath }), ...(promptTemplate === undefined ? {} : { promptTemplate }) }
    }
    case 'abort': return { kind, context, turnId: idAt(record['turnId'], child(path, 'turnId')) }
    case 'decide': return { kind, context, turnId: idAt(record['turnId'], child(path, 'turnId')), runId: idAt(record['runId'], child(path, 'runId')),
      approvalId: idAt(record['approvalId'], child(path, 'approvalId')), decision: enumAt(record['decision'], child(path, 'decision'), ['approved', 'approved-build', 'denied']) }
    case 'createSession': {
      const agentPreset = optionalAt(record['agentPreset'], child(path, 'agentPreset'), (value, field) => stringAt(value, field, { min: 1, max: 128 }))
      const reuseInitial = optionalAt(record['reuseInitial'], child(path, 'reuseInitial'), boolAt)
      return { kind, context, ...(agentPreset === undefined ? {} : { agentPreset }),
        ...(reuseInitial === undefined ? {} : { reuseInitial }) }
    }
    case 'selectAgentPreset': return { kind, context, agentPreset: stringAt(record['agentPreset'], child(path, 'agentPreset'), { min: 1, max: 128 }) }
    case 'compact': return { kind, context }
    case 'switchSession': {
      const agentPreset = optionalAt(record['agentPreset'], child(path, 'agentPreset'), (value, field) => stringAt(value, field, { min: 1, max: 128 }))
      return { kind, context, targetSessionId: idAt(record['targetSessionId'], child(path, 'targetSessionId')),
        ...(agentPreset === undefined ? {} : { agentPreset }) }
    }
    case 'updateQueue': {
      const itemId = idAt(record['itemId'], child(path, 'itemId'))
      const actionPath = child(path, 'action')
      const actionRecord = recordAt(record['action'], actionPath)
      const type = enumAt(actionRecord['type'], child(actionPath, 'type'), ['edit', 'remove', 'steer'])
      if (type === 'edit') {
        if (actionRecord['text'] === undefined) fail(child(actionPath, 'text'), 'expected edit text')
        const text = stringAt(actionRecord['text'], child(actionPath, 'text'), { min: 1, max: MAX_PROMPT_CHARS })
        if (text.trim() === '') fail(child(actionPath, 'text'), 'expected non-blank text')
        return { kind, context, itemId, action: { type, text } }
      }
      if (actionRecord['text'] !== undefined) fail(child(actionPath, 'text'), 'unexpected action field')
      return { kind, context, itemId, action: { type } }
    }
    case 'acknowledgeQueueRecovery': return { kind, context,
      recoveryId: idAt(record['recoveryId'], child(path, 'recoveryId')),
      revision: intAt(record['revision'], child(path, 'revision'), { min: 1 }) }
  }
}

const TOOL_STATES = ['running', 'completed', 'failed', 'cancelled'] as const
export type CodingToolStatus = typeof TOOL_STATES[number]

export type CodingSubagentStatus = 'queued' | 'running' | 'completed' | 'error' | 'aborted'

export interface CodingSubagentView {
  readonly childSessionId: string
  readonly roleName: string
  readonly task: string
  readonly status: CodingSubagentStatus
  readonly model?: string
  readonly thinkingLevel?: string
  readonly usage: {
    readonly input: number
    readonly output: number
    readonly cacheRead: number
    readonly cacheWrite: number
    readonly cost: number
    readonly turns: number
    readonly toolCalls?: number
    readonly modelAttempts?: number
    readonly measured?: boolean
    readonly contextTokens: number
  }
  readonly durationMs: number
  readonly activity?: string
  readonly abortReason?: string
}

interface ToolFields {
  readonly completedAt?: number
  readonly name: string
  readonly args: string
  readonly result?: string
  readonly exitCode?: number
  readonly diff?: string
  readonly truncated?: boolean
  readonly fileDiffs?: readonly { readonly path: string; readonly oldText: string | null; readonly newText: string }[]
  readonly commandOutput?: { readonly stdout: string; readonly stderr: string; readonly cwd: string; readonly timedOut: boolean; readonly executionBoundary?: string }
  readonly subagent?: CodingSubagentView
  readonly knowledgeEvidence?: KnowledgeQueryEvidence
  readonly presentedFiles?: readonly PresentedFile[]
  /** Tool-result images are durable references only; bytes are read back through session/attachment. */
  readonly images?: readonly CodingImageAttachment[]
  /** Absolute path recorded by read_image; used by the original DSH read-image card. */
  readonly imagePath?: string
}

export interface CodingToolCallView extends ToolFields {
  readonly id: string
  readonly status: CodingToolStatus
}

export type CodingMessageBlock =
  | { readonly id: string; readonly type: 'text'; readonly text: string }
  | { readonly id: string; readonly type: 'thinking'; readonly text: string }
  | { readonly id: string; readonly type: 'attachment'; readonly attachmentId: string }
  | { readonly id: string; readonly type: 'legacy-attachment'; readonly name: string; readonly kind: 'file' | 'image'; readonly reason: 'source-missing' | 'invalid-source' | 'unsupported-model' }
  | { readonly id: string; readonly type: 'file-attachment'; readonly attachment: CodingFileAttachment }
  | { readonly id: string; readonly type: 'image-attachment'; readonly attachment: CodingImageAttachment }
  | (ToolFields & {
    readonly id: string
    readonly type: 'tool-call'
    readonly toolCallId: string
    readonly status: CodingToolStatus | 'queued'
  })

/** Project-owned, DSH-compatible provenance; absent on historical sessions. */
export interface CodingContextSource {
  readonly changes?: readonly { readonly action: 'set' | 'replace' | 'remove'; readonly path: string; readonly digest?: string }[]
  readonly entries?: readonly { readonly name: string; readonly description: string }[]
  readonly incomplete?: boolean
  readonly sections?: readonly { readonly name: string; readonly text: string }[]
  readonly name?: string
  readonly path?: string
}

export function codingContextSourceAt(value: unknown, at: string, fullText = false): CodingContextSource {
  const row = recordAt(value, at)
  for (const key of ['changes', 'entries', 'sections']) if (!fullText && Array.isArray(row[key]) && row[key].length > 128) fail(child(at, key), 'too many source entries')
  return {
    ...(row['name'] === undefined ? {} : { name: idAt(row['name'], child(at, 'name')) }),
    ...(row['path'] === undefined ? {} : { path: pathAt(row['path'], child(at, 'path')) }),
    ...(row['incomplete'] === undefined ? {} : { incomplete: boolAt(row['incomplete'], child(at, 'incomplete')) }),
    ...(row['changes'] === undefined ? {} : { changes: arrayAt(row['changes'], child(at, 'changes'), (value, path) => {
      const change = recordAt(value, path)
      return { action: enumAt(change['action'], child(path, 'action'), ['set', 'replace', 'remove']), path: pathAt(change['path'], child(path, 'path')),
        ...(change['digest'] === undefined ? {} : { digest: idAt(change['digest'], child(path, 'digest')) }) }
    }) }),
    ...(row['entries'] === undefined ? {} : { entries: arrayAt(row['entries'], child(at, 'entries'), (value, path) => {
      const entry = recordAt(value, path)
      return { name: idAt(entry['name'], child(path, 'name')), description: stringAt(entry['description'], child(path, 'description'), { min: 0, max: fullText ? Number.MAX_SAFE_INTEGER : 64 * 1024 }) }
    }) }),
    ...(row['sections'] === undefined ? {} : { sections: arrayAt(row['sections'], child(at, 'sections'), (value, path) => {
      const section = recordAt(value, path)
      return { name: idAt(section['name'], child(path, 'name')), text: stringAt(section['text'], child(path, 'text'), { min: 0, max: fullText ? Number.MAX_SAFE_INTEGER : 64 * 1024 }) }
    }) }),
  }
}

export const CODING_TODO_STATUSES = ['pending', 'in_progress', 'completed'] as const
export type CodingTodoStatus = typeof CODING_TODO_STATUSES[number]

/** One item in the session's current task list; the list is always a complete replacement. */
export interface CodingTodoItem {
  readonly content: string
  readonly status: CodingTodoStatus
}

/** Validate a complete todo list from a tool call or snapshot. */
export function codingTodosAt(value: unknown, path: string): readonly CodingTodoItem[] {
  const items = arrayAt(value, path, (entry, entryPath) => {
    const row = recordAt(entry, entryPath)
    const content = stringAt(row['content'], child(entryPath, 'content'), { min: 1, max: 500 })
    if (content.trim() === '') fail(child(entryPath, 'content'), 'expected non-blank todo content')
    return { content: content.trim(), status: enumAt(row['status'], child(entryPath, 'status'), CODING_TODO_STATUSES) }
  })
  if (items.length > 100) fail(path, 'too many todo items')
  const seen = new Set<string>()
  for (const item of items) {
    if (seen.has(item.content)) fail(path, 'duplicate todo content')
    seen.add(item.content)
  }
  return items
}

export interface CodingMessageView {
  readonly id: string
  readonly requestId?: string
  readonly sourceId?: string
  readonly turnId: string
  readonly timestamp: number
  readonly completedAt?: number
  readonly role: 'user' | 'assistant'
  /** Pi context recorded immediately before this message; never human input. */
  readonly contextInjections?: readonly { readonly id: string; readonly timestamp: number; readonly text: string;
    readonly kind: 'agent-instructions' | 'runtime-context' | 'skill-catalog' | 'time-context' | 'skill-invocation'; readonly source?: CodingContextSource; readonly form: 'instructions' | 'catalog' | 'snapshot' }[]
  readonly state: 'streaming' | 'complete' | 'interrupted' | 'error'
  readonly blocks: readonly CodingMessageBlock[]
  readonly provider?: string
  readonly model?: string
  readonly usage?: CodingTokenUsage
  /** Evidence of a retry scheduled by Pi, never inferred from an error alone. */
  readonly retry?: { readonly timestamp: number; readonly attempt: number; readonly maxAttempts: number; readonly delayMs?: number }
}

/** Exact provider accounting; input excludes the separately reported cache buckets. */
export interface CodingTokenUsage {
  readonly inputTokens: number
  readonly outputTokens: number
  readonly cacheReadTokens: number
  readonly cacheWriteTokens: number
  readonly totalTokens: number
}

function usageAt(value: unknown, path: string): CodingTokenUsage {
  const row = recordAt(value, path)
  const count = (name: string) => intAt(row[name], child(path, name), { min: 0 })
  const usage = { inputTokens: count('inputTokens'), outputTokens: count('outputTokens'), cacheReadTokens: count('cacheReadTokens'), cacheWriteTokens: count('cacheWriteTokens'), totalTokens: count('totalTokens') }
  if (usage.inputTokens + usage.outputTokens + usage.cacheReadTokens + usage.cacheWriteTokens !== usage.totalTokens) fail(path, 'inconsistent token total')
  return usage
}

export function codingSubagentAt(value: unknown, path: string): CodingSubagentView {
  const record = recordAt(value, path)
  const usage = recordAt(record['usage'], child(path, 'usage'))
  const count = (name: string) => intAt(usage[name], child(child(path, 'usage'), name), { min: 0 })
  return {
    childSessionId: idAt(record['childSessionId'], child(path, 'childSessionId')),
    roleName: stringAt(record['roleName'], child(path, 'roleName'), { min: 1, max: 128 }),
    task: stringAt(record['task'], child(path, 'task'), { min: 1, max: 16_000 }),
    status: enumAt(record['status'], child(path, 'status'), ['queued', 'running', 'completed', 'error', 'aborted']),
    ...(record['model'] === undefined ? {} : { model: stringAt(record['model'], child(path, 'model'), { min: 1, max: 512 }) }),
    ...(record['thinkingLevel'] === undefined ? {} : { thinkingLevel: stringAt(record['thinkingLevel'], child(path, 'thinkingLevel'), { min: 1, max: 64 }) }),
    usage: { input: count('input'), output: count('output'), cacheRead: count('cacheRead'), cacheWrite: count('cacheWrite'),
      cost: numberAt(usage['cost'], child(child(path, 'usage'), 'cost'), { min: 0 }), turns: count('turns'), contextTokens: count('contextTokens'),
      ...(usage['toolCalls'] === undefined ? {} : { toolCalls: count('toolCalls') }),
      ...(usage['modelAttempts'] === undefined ? {} : { modelAttempts: count('modelAttempts') }),
      ...(usage['measured'] === undefined ? {} : { measured: boolAt(usage['measured'], child(child(path, 'usage'), 'measured')) }) },
    durationMs: intAt(record['durationMs'], child(path, 'durationMs'), { min: 0 }),
    ...(record['activity'] === undefined ? {} : { activity: stringAt(record['activity'], child(path, 'activity'), { min: 1, max: 2048 }) }),
    ...(record['abortReason'] === undefined ? {} : { abortReason: stringAt(record['abortReason'], child(path, 'abortReason'), { min: 1, max: 2048 }) }),
  }
}

function toolFieldsAt(record: Record<string, unknown>, path: string): ToolFields {
  const result = optionalAt(record['result'], child(path, 'result'), textAt)
  const exitCode = optionalAt(record['exitCode'], child(path, 'exitCode'), (entry, entryPath) =>
    intAt(entry, entryPath, { min: -0x8000_0000, max: 0xffff_ffff }),
  )
  const diff = optionalAt(record['diff'], child(path, 'diff'), textAt)
  const truncated = optionalAt(record['truncated'], child(path, 'truncated'), boolAt)
  const fileDiffs = optionalAt(record['fileDiffs'], child(path, 'fileDiffs'), (value, valuePath) => {
    const diffs = arrayAt(value, valuePath, (entry, entryPath) => {
      const diff = recordAt(entry, entryPath)
      return { path: pathAt(diff['path'], child(entryPath, 'path')), oldText: diff['oldText'] === null ? null : textAt(diff['oldText'], child(entryPath, 'oldText')), newText: textAt(diff['newText'], child(entryPath, 'newText')) }
    })
    if (diffs.length > (record['name'] === 'mcu_peripheral_edit' ? 6 : 2)
      || diffs.reduce((size, diff) => size + (diff.oldText?.length ?? 0) + diff.newText.length, 0) > 256 * 1024) fail(valuePath, 'file diff exceeds display limit')
    return diffs
  })
  const commandOutput = optionalAt(record['commandOutput'], child(path, 'commandOutput'), (value, valuePath) => {
    const output = recordAt(value, valuePath)
    return { stdout: textAt(output['stdout'], child(valuePath, 'stdout')), stderr: textAt(output['stderr'], child(valuePath, 'stderr')),
      cwd: textAt(output['cwd'], child(valuePath, 'cwd')), timedOut: boolAt(output['timedOut'], child(valuePath, 'timedOut')),
      ...(output['executionBoundary'] === undefined ? {} : { executionBoundary: stringAt(output['executionBoundary'], child(valuePath, 'executionBoundary'), { min: 1, max: 2048 }) }) }
  })
  const subagent = optionalAt(record['subagent'], child(path, 'subagent'), codingSubagentAt)
  const knowledgeEvidence = optionalAt(record['knowledgeEvidence'], child(path, 'knowledgeEvidence'), knowledgeQueryEvidenceAt)
  const presentedFiles = optionalAt(record['presentedFiles'], child(path, 'presentedFiles'), presentedFilesAt)
  const images = optionalAt(record['images'], child(path, 'images'), (value, valuePath) => {
    const rows = arrayAt(value, valuePath, (entry, entryPath) => codingImageAttachmentAt(entry, entryPath))
    if (rows.length === 0 || rows.length > ATTACHMENT_LIMITS.maxImagesPerMessage) fail(valuePath, 'invalid image count')
    return rows
  })
  const imagePath = optionalAt(record['imagePath'], child(path, 'imagePath'), pathAt)
  return {
    name: idAt(presentAt(record, 'name', path), child(path, 'name')),
    args: textAt(presentAt(record, 'args', path), child(path, 'args')),
    ...(record['completedAt'] === undefined ? {} : { completedAt: intAt(record['completedAt'], child(path, 'completedAt'), { min: 0 }) }),
    ...(result === undefined ? {} : { result }),
    ...(exitCode === undefined ? {} : { exitCode }),
    ...(diff === undefined ? {} : { diff }),
    ...(truncated === undefined ? {} : { truncated }),
    ...(fileDiffs === undefined ? {} : { fileDiffs }),
    ...(commandOutput === undefined ? {} : { commandOutput }),
    ...(knowledgeEvidence === undefined ? {} : { knowledgeEvidence }),
    ...(presentedFiles === undefined ? {} : { presentedFiles }),
    ...(subagent === undefined ? {} : { subagent }),
    ...(images === undefined ? {} : { images }),
    ...(imagePath === undefined ? {} : { imagePath }),
  }
}

export function codingToolCallAt(value: unknown, path: string): CodingToolCallView {
  const record = recordAt(value, path)
  return {
    id: idAt(presentAt(record, 'id', path), child(path, 'id')),
    status: enumAt(presentAt(record, 'status', path), child(path, 'status'), TOOL_STATES),
    ...toolFieldsAt(record, path),
  }
}

function uniqueId(seen: Set<string>, value: unknown, path: string): string {
  const id = idAt(value, path)
  if (seen.has(id)) fail(path, 'duplicate ID')
  seen.add(id)
  return id
}

function blockAt(value: unknown, path: string, blockIds: Set<string>): CodingMessageBlock {
  const record = recordAt(value, path)
  const id = uniqueId(blockIds, record['id'], child(path, 'id'))
  const type = enumAt(record['type'], child(path, 'type'), ['text', 'thinking', 'attachment', 'legacy-attachment', 'file-attachment', 'image-attachment', 'tool-call'])
  switch (type) {
    case 'text':
    case 'thinking':
      return { id, type, text: textAt(record['text'], child(path, 'text')) }
    case 'attachment':
      return { id, type, attachmentId: idAt(record['attachmentId'], child(path, 'attachmentId')) }
    case 'legacy-attachment':
      return { id, type, name: stringAt(record['name'], child(path, 'name'), { min: 1, max: 200 }), kind: enumAt(record['kind'], child(path, 'kind'), ['file', 'image']), reason: enumAt(record['reason'], child(path, 'reason'), ['source-missing', 'invalid-source', 'unsupported-model']) }
    case 'file-attachment':
      return { id, type, attachment: codingFileAttachmentAt(record['attachment'], child(path, 'attachment')) }
    case 'image-attachment':
      return { id, type, attachment: codingImageAttachmentAt(record['attachment'], child(path, 'attachment')) }
    case 'tool-call':
      return {
        id,
        type,
        toolCallId: idAt(record['toolCallId'], child(path, 'toolCallId')),
        status: enumAt(record['status'], child(path, 'status'), [...TOOL_STATES, 'queued']),
        ...toolFieldsAt(record, path),
      }
  }
}

export function codingMessagesAt(value: unknown, path: string): readonly CodingMessageView[] {
  const ids = new Set<string>()
  const sourceIds = new Set<string>()
  const blockIds = new Set<string>()
  return arrayAt(value, path, (entry, entryPath) => {
    const record = recordAt(entry, entryPath)
    const id = uniqueId(ids, record['id'], child(entryPath, 'id'))
    const state = enumAt(record['state'], child(entryPath, 'state'), ['streaming', 'complete', 'interrupted', 'error'])
    const role = enumAt(record['role'], child(entryPath, 'role'), ['user', 'assistant'])
    const sourcePath = child(entryPath, 'sourceId')
    if (state === 'streaming' && (role !== 'assistant' || record['sourceId'] !== undefined)) {
      fail(entryPath, 'only an uncommitted assistant message can be streaming')
    }
    const sourceId = state === 'streaming' ? undefined : uniqueId(sourceIds, record['sourceId'], sourcePath)
    let retry: CodingMessageView['retry']
    if (record['retry'] !== undefined) {
      const retryPath = child(entryPath, 'retry')
      if (role !== 'assistant' || state !== 'error') fail(retryPath, 'only a failed assistant response can schedule a retry')
      const raw = recordAt(record['retry'], retryPath)
      const maxAttempts = intAt(raw['maxAttempts'], child(retryPath, 'maxAttempts'), { min: 1 })
      retry = { timestamp: intAt(raw['timestamp'], child(retryPath, 'timestamp'), { min: 0 }),
        attempt: intAt(raw['attempt'], child(retryPath, 'attempt'), { min: 1, max: maxAttempts }), maxAttempts,
        ...(raw['delayMs'] === undefined ? {} : { delayMs: intAt(raw['delayMs'], child(retryPath, 'delayMs'), { min: 0 }) }) }
    }
    return {
      id,
      ...(retry === undefined ? {} : { retry }),
      ...(sourceId === undefined ? {} : { sourceId }),
      ...(role !== 'user' || record['requestId'] === undefined ? {} : { requestId: idAt(record['requestId'], child(entryPath, 'requestId')) }),
      state,
      role,
      ...(record['contextInjections'] === undefined ? {} : { contextInjections: arrayAt(record['contextInjections'], child(entryPath, 'contextInjections'), (value, at) => {
        const context = recordAt(value, at)
        return { id: idAt(context['id'], child(at, 'id')), timestamp: intAt(context['timestamp'], child(at, 'timestamp'), { min: 0 }),
          text: textAt(context['text'], child(at, 'text')),
          kind: enumAt(context['kind'], child(at, 'kind'), ['agent-instructions', 'runtime-context', 'skill-catalog', 'time-context', 'skill-invocation']),
          ...(context['source'] === undefined ? {} : { source: codingContextSourceAt(context['source'], child(at, 'source')) }),
          form: enumAt(context['form'], child(at, 'form'), ['instructions', 'catalog', 'snapshot']) }
      }) }),
      turnId: idAt(record['turnId'], child(entryPath, 'turnId')),
      timestamp: intAt(record['timestamp'], child(entryPath, 'timestamp'), { min: 0 }),
      ...(record['completedAt'] === undefined ? {} : { completedAt: intAt(record['completedAt'], child(entryPath, 'completedAt'), { min: 0 }) }),
      blocks: arrayAt(record['blocks'], child(entryPath, 'blocks'), (block, blockPath) => blockAt(block, blockPath, blockIds)),
      ...(record['provider'] === undefined ? {} : { provider: idAt(record['provider'], child(entryPath, 'provider')) }),
      ...(record['model'] === undefined ? {} : { model: idAt(record['model'], child(entryPath, 'model')) }),
      ...(record['usage'] === undefined ? {} : { usage: usageAt(record['usage'], child(entryPath, 'usage')) }),
    }
  })
}
