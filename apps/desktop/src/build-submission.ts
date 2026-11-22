/**
 * 页面提交校验：只接受已选配置、修订与请求编号。
 *
 * 工程归属来自发送窗口的登记身份，会话来自当前 Coding 会话，权限档来自会话设置，
 * 执行参数一概不从请求读取。任何多余字段、越界值或过期修订都直接拒绝，
 * 不回落、不猜参数。
 */
import type { ProjectConfig } from './project-config.js'
import type { BuildSubmitRequest } from '@agent-desktop/desktop-protocol'

export type SessionTier = 'read_only' | 'workspace_write' | 'danger_full_access'

export interface BuildSubmission {
  projectId: string
  sessionId: string
  requestId: string
  buildConfigId: string
  buildConfigRevision: number
  contextRecordId?: string
  sessionTier: SessionTier
}

export interface BuildSubmissionContext {
  projectId: string
  sessionId: string
  sessionTier: SessionTier
  config: ProjectConfig | undefined
  contextRecordId?: string
}

export type ParsedBuildSubmission =
  | { ok: true; value: BuildSubmission }
  | { ok: false; code: 'INVALID_ARGUMENT' | 'STALE_CONTEXT'; error: string }

/** 页面只能提交这三项；执行参数由宿主从已登记快照解析，出现其它字段一律拒绝。 */
const ALLOWED_FIELDS = new Set(['configId', 'revision', 'requestId'])
const REQUEST_ID = /^[A-Za-z0-9_-]{8,64}$/u

function text(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : undefined
}

export function parseBuildRequest(payload: unknown):
  | { ok: true; value: BuildSubmitRequest }
  | Extract<ParsedBuildSubmission, { ok: false }> {
  if (typeof payload !== 'object' || payload === null || Array.isArray(payload)) {
    return { ok: false, code: 'INVALID_ARGUMENT', error: 'invalid build request' }
  }
  const record = payload as Record<string, unknown>
  for (const key of Object.keys(record)) {
    if (!ALLOWED_FIELDS.has(key)) return { ok: false, code: 'INVALID_ARGUMENT', error: `unsupported field: ${key}` }
  }
  const configId = text(record['configId'])
  if (configId === undefined || configId.length > 64) return { ok: false, code: 'INVALID_ARGUMENT', error: 'invalid configId' }
  const revision = record['revision']
  if (!Number.isSafeInteger(revision) || (revision as number) < 1) return { ok: false, code: 'INVALID_ARGUMENT', error: 'invalid revision' }
  const requestId = text(record['requestId'])
  if (requestId === undefined || !REQUEST_ID.test(requestId)) {
    return { ok: false, code: 'INVALID_ARGUMENT', error: 'requestId must match ^[A-Za-z0-9_-]{8,64}$' }
  }
  return { ok: true, value: { configId, revision: revision as number, requestId } }
}

export function parseBuildSubmission(payload: unknown, context: BuildSubmissionContext): ParsedBuildSubmission {
  const request = parseBuildRequest(payload)
  if (!request.ok) return request
  const { configId, revision, requestId } = request.value
  if (context.config === undefined) {
    return { ok: false, code: 'STALE_CONTEXT', error: 'project build config is not registered' }
  }
  const selected = context.config.buildConfigs.find(config => config.id === configId)
  if (selected === undefined) return { ok: false, code: 'STALE_CONTEXT', error: `unknown build config: ${configId}` }
  if (selected.revision !== revision) {
    return { ok: false, code: 'STALE_CONTEXT', error: `build config revision ${String(revision)} is stale; current is ${selected.revision}` }
  }
  return {
    ok: true,
    value: {
      projectId: context.projectId,
      sessionId: context.sessionId,
      requestId,
      buildConfigId: selected.id,
      buildConfigRevision: selected.revision,
      ...(context.contextRecordId === undefined ? {} : { contextRecordId: context.contextRecordId }),
      sessionTier: context.sessionTier,
    },
  }
}

/** 查询操作只接受编号；越界或空值直接拒绝，避免把任意状态带进页面。 */
export function parseOperationQuery(payload: unknown): { ok: true; operationId: string; afterLogSeq?: number; limit?: number } | { ok: false; error: string } {
  if (typeof payload !== 'object' || payload === null || Array.isArray(payload)) return { ok: false, error: 'invalid operation query' }
  const record = payload as Record<string, unknown>
  const operationId = text(record['operationId'])
  if (operationId === undefined || operationId.length > 128) return { ok: false, error: 'invalid operationId' }
  const afterLogSeq = record['afterLogSeq']
  if (afterLogSeq !== undefined && (!Number.isSafeInteger(afterLogSeq) || (afterLogSeq as number) < 0)) return { ok: false, error: 'invalid afterLogSeq' }
  const limit = record['limit']
  if (limit !== undefined && (!Number.isSafeInteger(limit) || (limit as number) < 1 || (limit as number) > 500)) return { ok: false, error: 'invalid limit' }
  return {
    ok: true,
    operationId,
    ...(afterLogSeq === undefined ? {} : { afterLogSeq: afterLogSeq as number }),
    ...(limit === undefined ? {} : { limit: limit as number }),
  }
}

/** 操作列表查询：在窗口所属工程内，可按 Host 会话筛选。 */
export function parseOperationListQuery(payload: unknown): { ok: true; sessionId?: string; cursor?: string; limit: number } | { ok: false; error: string } {
  if (payload === undefined) return { ok: true, limit: 20 }
  if (typeof payload !== 'object' || payload === null || Array.isArray(payload)) return { ok: false, error: 'invalid operation list query' }
  const record = payload as Record<string, unknown>
  const sessionId = text(record['sessionId'])
  if (record['sessionId'] !== undefined && (sessionId === undefined || sessionId.length > 128 || sessionId.includes('\0'))) {
    return { ok: false, error: 'invalid sessionId' }
  }
  const cursor = record['cursor']
  if (cursor !== undefined && (typeof cursor !== 'string' || cursor.length > 256)) return { ok: false, error: 'invalid cursor' }
  const limit = record['limit']
  if (limit !== undefined && (!Number.isSafeInteger(limit) || (limit as number) < 1 || (limit as number) > 100)) {
    return { ok: false, error: 'invalid limit' }
  }
  return {
    ok: true,
    ...(sessionId === undefined ? {} : { sessionId }),
    ...(cursor === undefined ? {} : { cursor }),
    limit: limit === undefined ? 20 : limit as number,
  }
}
