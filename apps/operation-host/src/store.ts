/**
 * 操作库：队列、生命周期、配置快照、计划/授权、结果、占用与恢复。
 *
 * 设计约束：
 * - 持久记录只保存 DD-06 的八态；适配器内部阶段写在 `execution_attempts.attempt_json`，
 *   不作为对外生命周期。
 * - 结果只追加：`operation_results` 是结果的家，操作行不内联结果，避免两处真相。
 * - 派发意图（`dispatchSeq`、`runToken`、计划、授权）与占用在同一事务写入；
 *   重启后不重放，只有取得释放证据才解除占用。
 * - 迁移前的旧行保留为 `entry='legacy'`，旧结果放在 `legacy_result_json`，不伪装成
 *   DD-06 结果。
 */
import { randomUUID } from 'node:crypto'
import { mkdirSync } from 'node:fs'
import { dirname } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { OPERATION_DATABASE_SCHEMA_VERSION } from './protocol.js'
import type { BuildConfigSnapshot } from './config-snapshot.js'
import { assembleBuildResult } from './contract/result.js'
import type {
  ApprovalRecord,
  ImpactAssessment,
  OperationLifecycle,
  OperationResult,
  RecoveryProjection,
  RecoveryVerification,
  ResolvedPlan,
  StopRecord,
} from './contract/types.js'

export { OPERATION_DATABASE_SCHEMA_VERSION }

export type OperationEntry = 'page' | 'legacy'

export interface OperationRecord {
  operationId: string
  projectId: string
  sessionId: string
  requestId: string
  entry: OperationEntry
  lifecycle: OperationLifecycle
  createdAt: string
  updatedAt: string
  recordRevision: number
  buildConfigId?: string
  buildConfigRevision?: number
  configDigest?: string
  contextRecordId?: string
  dispatchSeq?: number
  runToken?: string
  sessionTier?: string
  reason?: string
  awaitingReason?: string
  replacedOperationId?: string
  replacedBy?: string
  stop?: StopRecord
  legacyResult?: unknown
  legacyRequest?: unknown
}

export interface OperationLog {
  seq: number
  text: string
  createdAt: string
}

export interface OccupancyView {
  occupancyId: string
  projectId: string
  operationId: string
  state: 'active' | 'release_pending' | 'released'
  revision: number
  evidence?: string
}

export interface OperationAttemptView {
  runToken: string
  dispatchSeq: number
  plan: ResolvedPlan
  planDigest: string
  assessment: ImpactAssessment
  approval?: ApprovalRecord
  configDigest: string
  buildConfigId: string
  buildConfigRevision: number
  archiveDir?: string
  startedAt?: string
  endedAt?: string
  facts?: unknown
}

export interface OperationReadModel {
  operation: OperationRecord
  /** 工具链来自本次操作记录的配置修订，包括已被取代的历史快照。 */
  buildToolchain?: BuildConfigSnapshot['toolchain']
  result?: OperationResult
  results: OperationResult[]
  logs: OperationLog[]
  nextAfterLogSeq: number
  hasMore: boolean
  occupancy?: OccupancyView
  attempt?: OperationAttemptView
  pending?: PendingDispatchView
  recovery?: { projection?: RecoveryProjection; verification?: RecoveryVerification }
}

/** 待确认的派发计划：用户确认前不占用资源、不执行。 */
export interface PendingDispatchView {
  plan: ResolvedPlan
  planDigest: string
  assessment: ImpactAssessment
  facts?: unknown
  createdAt: string
}

export type StoreErrorCode =
  | 'REQUEST_CONFLICT'
  | 'STALE_CONTEXT'
  | 'CONFIG_CONFLICT'
  | 'NOT_FOUND'
  | 'INVALID_STATE'
  | 'PROJECT_BUSY'

export class StoreError extends Error {
  constructor(readonly code: StoreErrorCode, message: string) {
    super(message)
    this.name = 'StoreError'
  }
}

const LIFECYCLES: readonly OperationLifecycle[] = [
  'waiting', 'awaiting_confirmation', 'running', 'stopping', 'ended', 'cancelled', 'stopped', 'result_unknown',
]
/** 阻塞项目派发的生命周期；`result_unknown` 还要看占用是否已释放。 */
const OPEN_LIFECYCLES: readonly OperationLifecycle[] = ['waiting', 'awaiting_confirmation', 'running', 'stopping']

function requiredText(value: string, name: string, limit = 512): string {
  const text = value.trim()
  if (text === '' || text.length > limit) throw new StoreError('INVALID_STATE', `invalid ${name}`)
  return text
}

function migrationSql(version: number): string {
  if (version === 1) return `
    CREATE TABLE operations (
      operation_id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL,
      session_id TEXT NOT NULL,
      request_id TEXT NOT NULL,
      status TEXT NOT NULL,
      reason TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      revision INTEGER NOT NULL,
      release_evidence TEXT,
      result_json TEXT,
      UNIQUE(project_id, session_id, request_id)
    );
    CREATE TABLE operation_logs (
      seq INTEGER PRIMARY KEY AUTOINCREMENT,
      operation_id TEXT NOT NULL REFERENCES operations(operation_id) ON DELETE CASCADE,
      text TEXT NOT NULL,
      created_at TEXT NOT NULL
    );
    CREATE INDEX operation_logs_by_operation_seq ON operation_logs(operation_id, seq);
  `
  if (version === 2) return `
    CREATE TABLE project_locks (
      project_id TEXT PRIMARY KEY,
      operation_id TEXT NOT NULL UNIQUE REFERENCES operations(operation_id),
      state TEXT NOT NULL CHECK(state IN ('active', 'unknown')),
      updated_at TEXT NOT NULL
    );
  `
  if (version === 3) return `
    ALTER TABLE operations ADD COLUMN request_json TEXT;
  `
  if (version === 4) return `
    CREATE TABLE operations_v4 (
      operation_id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL,
      session_id TEXT NOT NULL,
      request_id TEXT NOT NULL,
      entry TEXT NOT NULL CHECK(entry IN ('page', 'legacy')),
      lifecycle TEXT NOT NULL CHECK(lifecycle IN ('waiting', 'awaiting_confirmation', 'running', 'stopping', 'ended', 'cancelled', 'stopped', 'result_unknown')),
      reason TEXT,
      awaiting_reason TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      record_revision INTEGER NOT NULL,
      build_config_id TEXT,
      build_config_revision INTEGER,
      config_digest TEXT,
      context_record_id TEXT,
      request_digest TEXT,
      dispatch_seq INTEGER,
      run_token TEXT,
      session_tier TEXT NOT NULL DEFAULT 'workspace_write',
      stop_json TEXT,
      replaced_operation_id TEXT,
      replaced_by TEXT,
      legacy_result_json TEXT,
      legacy_request_json TEXT,
      UNIQUE(project_id, request_id)
    );
    INSERT INTO operations_v4 (
      operation_id, project_id, session_id, request_id, entry, lifecycle, reason, created_at, updated_at,
      record_revision, legacy_result_json, legacy_request_json
    )
    SELECT operation_id, project_id, session_id, request_id, 'legacy',
      CASE status
        WHEN 'queued' THEN 'waiting'
        WHEN 'dispatching' THEN 'running'
        WHEN 'running' THEN 'running'
        WHEN 'stopping' THEN 'stopping'
        WHEN 'finalizing' THEN 'running'
        WHEN 'success' THEN 'ended'
        WHEN 'artifact_unconfirmed' THEN 'ended'
        WHEN 'build_failed' THEN 'ended'
        WHEN 'stopped' THEN 'stopped'
        WHEN 'cancelled' THEN 'cancelled'
        ELSE 'result_unknown'
      END,
      reason, created_at, updated_at, revision, result_json, request_json
    FROM operations;
    DROP TABLE operations;
    ALTER TABLE operations_v4 RENAME TO operations;

    CREATE TABLE build_config_snapshots (
      project_id TEXT NOT NULL,
      build_config_id TEXT NOT NULL,
      revision INTEGER NOT NULL,
      digest TEXT NOT NULL,
      snapshot_json TEXT NOT NULL,
      confirmed_at TEXT NOT NULL,
      superseded_at TEXT,
      PRIMARY KEY(project_id, build_config_id, revision)
    );

    CREATE TABLE occupancies (
      occupancy_id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL,
      operation_id TEXT NOT NULL REFERENCES operations(operation_id),
      state TEXT NOT NULL CHECK(state IN ('active', 'release_pending', 'released')),
      revision INTEGER NOT NULL,
      acquired_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      released_at TEXT,
      evidence TEXT
    );
    CREATE UNIQUE INDEX occupancies_open_project ON occupancies(project_id)
      WHERE state IN ('active', 'release_pending');
    -- 旧 project_locks 的占用必须带过来，否则迁移后的未完成项会被当成“已释放”。
    INSERT INTO occupancies(occupancy_id, project_id, operation_id, state, revision, acquired_at, updated_at)
    SELECT 'occ-legacy-' || operation_id, project_id, operation_id, 'release_pending', 1, updated_at, updated_at
    FROM project_locks;
    DROP TABLE project_locks;

    CREATE TABLE execution_attempts (
      operation_id TEXT NOT NULL REFERENCES operations(operation_id) ON DELETE CASCADE,
      run_token TEXT NOT NULL,
      dispatch_seq INTEGER NOT NULL,
      plan_json TEXT NOT NULL,
      plan_digest TEXT NOT NULL,
      assessment_json TEXT NOT NULL,
      approval_json TEXT,
      config_digest TEXT NOT NULL,
      build_config_id TEXT NOT NULL,
      build_config_revision INTEGER NOT NULL,
      archive_dir TEXT,
      started_at TEXT,
      ended_at TEXT,
      attempt_json TEXT,
      created_at TEXT NOT NULL,
      PRIMARY KEY(operation_id, run_token)
    );

    CREATE TABLE operation_results (
      result_id TEXT PRIMARY KEY,
      operation_id TEXT NOT NULL REFERENCES operations(operation_id) ON DELETE CASCADE,
      revision INTEGER NOT NULL,
      result_json TEXT NOT NULL,
      finalized_at TEXT NOT NULL,
      supersedes_result_id TEXT,
      created_at TEXT NOT NULL
    );
    CREATE INDEX operation_results_by_operation ON operation_results(operation_id, finalized_at);

    CREATE TABLE recovery_projections (
      recovery_id TEXT PRIMARY KEY,
      operation_id TEXT NOT NULL REFERENCES operations(operation_id) ON DELETE CASCADE,
      revision INTEGER NOT NULL,
      projected_at TEXT NOT NULL,
      reason TEXT NOT NULL,
      evidence_json TEXT NOT NULL,
      occupancy_decision TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE recovery_verifications (
      verification_id TEXT PRIMARY KEY,
      operation_id TEXT NOT NULL REFERENCES operations(operation_id) ON DELETE CASCADE,
      revision INTEGER NOT NULL,
      projection_id TEXT NOT NULL,
      projection_revision INTEGER NOT NULL,
      verified_at TEXT NOT NULL,
      conclusion TEXT NOT NULL,
      evidence_json TEXT NOT NULL,
      decided_by_json TEXT NOT NULL,
      notes TEXT,
      created_at TEXT NOT NULL
    );

    CREATE TABLE operation_sequence (
      name TEXT PRIMARY KEY,
      value INTEGER NOT NULL
    );
    INSERT INTO operation_sequence(name, value) VALUES ('dispatch', 0);
  `
  if (version === 5) return `
    CREATE TABLE pending_dispatches (
      operation_id TEXT PRIMARY KEY REFERENCES operations(operation_id) ON DELETE CASCADE,
      plan_json TEXT NOT NULL,
      plan_digest TEXT NOT NULL,
      assessment_json TEXT NOT NULL,
      facts_json TEXT,
      created_at TEXT NOT NULL
    );
  `
  throw new Error(`unknown operation database migration ${version}`)
}

function migrate(db: DatabaseSync): void {
  const version = db.prepare('PRAGMA user_version').get()?.['user_version']
  if (typeof version !== 'number' || !Number.isInteger(version) || version > OPERATION_DATABASE_SCHEMA_VERSION) {
    throw new Error(`unsupported operation database schema version: ${String(version)}`)
  }
  if (version >= 4 || OPERATION_DATABASE_SCHEMA_VERSION < 4) {
    for (let next = version + 1; next <= OPERATION_DATABASE_SCHEMA_VERSION; next += 1) {
      db.exec('BEGIN IMMEDIATE')
      try {
        db.exec(migrationSql(next))
        db.exec(`PRAGMA user_version = ${next}`)
        db.exec('COMMIT')
      } catch (error) {
        db.exec('ROLLBACK')
        throw error
      }
    }
    return
  }
  // v4 重建 operations 表；重建期间必须关闭外键，否则 operation_logs 的引用会阻止 DROP。
  db.exec('PRAGMA foreign_keys = OFF')
  try {
    for (let next = version + 1; next <= OPERATION_DATABASE_SCHEMA_VERSION; next += 1) {
      db.exec('BEGIN IMMEDIATE')
      try {
        db.exec(migrationSql(next))
        db.exec(`PRAGMA user_version = ${next}`)
        db.exec('COMMIT')
      } catch (error) {
        db.exec('ROLLBACK')
        throw error
      }
    }
  } finally {
    db.exec('PRAGMA foreign_keys = ON')
  }
}

function optionalString(value: unknown): string | undefined {
  return typeof value === 'string' && value !== '' ? value : undefined
}

function operationFromRow(row: Record<string, unknown>): OperationRecord {
  return {
    operationId: String(row['operation_id']),
    projectId: String(row['project_id']),
    sessionId: String(row['session_id']),
    requestId: String(row['request_id']),
    entry: String(row['entry']) === 'legacy' ? 'legacy' : 'page',
    lifecycle: String(row['lifecycle']) as OperationLifecycle,
    createdAt: String(row['created_at']),
    updatedAt: String(row['updated_at']),
    recordRevision: Number(row['record_revision']),
    ...(optionalString(row['build_config_id']) === undefined ? {} : { buildConfigId: String(row['build_config_id']) }),
    ...(typeof row['build_config_revision'] === 'number' ? { buildConfigRevision: Number(row['build_config_revision']) } : {}),
    ...(optionalString(row['config_digest']) === undefined ? {} : { configDigest: String(row['config_digest']) }),
    ...(optionalString(row['context_record_id']) === undefined ? {} : { contextRecordId: String(row['context_record_id']) }),
    ...(typeof row['dispatch_seq'] === 'number' ? { dispatchSeq: Number(row['dispatch_seq']) } : {}),
    ...(optionalString(row['session_tier']) === undefined ? {} : { sessionTier: String(row['session_tier']) }),
    ...(optionalString(row['run_token']) === undefined ? {} : { runToken: String(row['run_token']) }),
    ...(optionalString(row['reason']) === undefined ? {} : { reason: String(row['reason']) }),
    ...(optionalString(row['awaiting_reason']) === undefined ? {} : { awaitingReason: String(row['awaiting_reason']) }),
    ...(optionalString(row['replaced_operation_id']) === undefined ? {} : { replacedOperationId: String(row['replaced_operation_id']) }),
    ...(optionalString(row['replaced_by']) === undefined ? {} : { replacedBy: String(row['replaced_by']) }),
    ...(optionalString(row['stop_json']) === undefined ? {} : { stop: JSON.parse(String(row['stop_json'])) as StopRecord }),
    ...(optionalString(row['legacy_result_json']) === undefined ? {} : { legacyResult: JSON.parse(String(row['legacy_result_json'])) as unknown }),
    ...(optionalString(row['legacy_request_json']) === undefined ? {} : { legacyRequest: JSON.parse(String(row['legacy_request_json'])) as unknown }),
  }
}

function resultFromRow(row: Record<string, unknown>): OperationResult {
  return JSON.parse(String(row['result_json'])) as OperationResult
}

export interface OperationInput {
  projectId: string
  sessionId: string
  requestId: string
}

export interface SubmitOperationInput {
  projectId: string
  sessionId: string
  requestId: string
  entry: OperationEntry
  buildConfigId?: string
  buildConfigRevision?: number
  configDigest?: string
  contextRecordId?: string
  requestDigest?: string
  sessionTier?: string
  replacedOperationId?: string
}

export interface BeginDispatchInput {
  operationId: string
  plan: ResolvedPlan
  planDigest: string
  assessment: ImpactAssessment
  approval?: ApprovalRecord
  runToken: string
  now: string
  /** 调用方读到的待确认计划创建时间；用于在同一事务里确认它仍是当前计划。 */
  pendingCreatedAt?: string
  /** 计划引用的配置修订；提供时事务内核对它仍是当前有效修订。 */
  buildConfigId?: string
  buildConfigRevision?: number
}

export interface SettleOperationInput {
  operationId: string
  lifecycle: OperationLifecycle
  result: OperationResult
  release: 'release' | 'release_pending' | 'none'
  evidence?: string
  attempt?: { startedAt?: string; endedAt?: string; facts?: unknown; archiveDir?: string }
}

export class OperationStore {
  private closed = false

  private constructor(readonly path: string, private readonly db: DatabaseSync) {}

  static open(path: string): OperationStore {
    mkdirSync(dirname(path), { recursive: true })
    const db = new DatabaseSync(path)
    try {
      db.exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = FULL; PRAGMA busy_timeout = 5000;')
      migrate(db)
      db.exec('PRAGMA foreign_keys = ON;')
      const store = new OperationStore(path, db)
      store.recoverAfterRestart()
      return store
    } catch (error) {
      db.close()
      throw error
    }
  }

  // ---- 配置快照 ----------------------------------------------------------

  registerConfigSnapshot(snapshot: BuildConfigSnapshot, now: string): { snapshot: BuildConfigSnapshot; supersededRevisions: number[] } {
    this.assertOpen()
    this.db.exec('BEGIN IMMEDIATE')
    try {
      const rows = this.db.prepare(`
        SELECT revision, digest, snapshot_json, confirmed_at, superseded_at FROM build_config_snapshots
        WHERE project_id = ? AND build_config_id = ? ORDER BY revision ASC
      `).all(snapshot.projectId, snapshot.buildConfigId) as Array<Record<string, unknown>>
      const existing = rows.find(row => Number(row['revision']) === snapshot.revision)
      if (existing !== undefined && existing['digest'] !== snapshot.configDigest) {
        throw new StoreError('CONFIG_CONFLICT', `build config revision ${snapshot.revision} was registered with a different digest`)
      }
      const latest = rows.at(-1)
      const latestRevision = latest === undefined ? 0 : Number(latest['revision'])
      if (snapshot.revision < latestRevision) {
        throw new StoreError('STALE_CONTEXT', `build config revision ${snapshot.revision} is older than registered revision ${latestRevision}`)
      }
      const supersededRevisions = rows
        .filter(row => row['superseded_at'] === null && Number(row['revision']) < snapshot.revision)
        .map(row => Number(row['revision']))
      if (supersededRevisions.length > 0) {
        this.db.prepare(`
          UPDATE build_config_snapshots SET superseded_at = ?
          WHERE project_id = ? AND build_config_id = ? AND revision < ?
        `).run(now, snapshot.projectId, snapshot.buildConfigId, snapshot.revision)
      }
      if (existing !== undefined) {
        this.db.exec('COMMIT')
        return { snapshot, supersededRevisions }
      }
      this.db.prepare(`
        INSERT INTO build_config_snapshots(project_id, build_config_id, revision, digest, snapshot_json, confirmed_at, superseded_at)
        VALUES (?, ?, ?, ?, ?, ?, NULL)
      `).run(snapshot.projectId, snapshot.buildConfigId, snapshot.revision, snapshot.configDigest, JSON.stringify(snapshot), now)
      this.db.exec('COMMIT')
      return { snapshot, supersededRevisions }
    } catch (error) {
      this.db.exec('ROLLBACK')
      throw error
    }
  }

  /** 只返回未被取代的修订；旧修订引用一律走 `STALE_CONTEXT`。 */
  resolveConfigSnapshot(projectId: string, buildConfigId: string, revision: number): BuildConfigSnapshot | undefined {
    this.assertOpen()
    const row = this.db.prepare(`
      SELECT snapshot_json FROM build_config_snapshots
      WHERE project_id = ? AND build_config_id = ? AND revision = ? AND superseded_at IS NULL
    `).get(projectId, buildConfigId, revision) as Record<string, unknown> | undefined
    return row === undefined ? undefined : JSON.parse(String(row['snapshot_json'])) as BuildConfigSnapshot
  }

  private recordedBuildToolchain(operation: OperationRecord): BuildConfigSnapshot['toolchain'] | undefined {
    if (operation.buildConfigId === undefined || operation.buildConfigRevision === undefined) return undefined
    const row = this.db.prepare(`
      SELECT json_extract(snapshot_json, '$.toolchain') AS toolchain FROM build_config_snapshots
      WHERE project_id = ? AND build_config_id = ? AND revision = ?
    `).get(operation.projectId, operation.buildConfigId, operation.buildConfigRevision)
    const toolchain = row?.['toolchain']
    return toolchain === 'gcc' || toolchain === 'keil-mdk' || toolchain === 'cmake-gcc' || toolchain === 'iar-ewarm' ? toolchain : undefined
  }

  latestConfigRevision(projectId: string, buildConfigId: string): number | undefined {
    this.assertOpen()
    const row = this.db.prepare(`
      SELECT MAX(revision) AS revision FROM build_config_snapshots
      WHERE project_id = ? AND build_config_id = ? AND superseded_at IS NULL
    `).get(projectId, buildConfigId) as Record<string, unknown> | undefined
    const revision = row?.['revision']
    return typeof revision === 'number' ? revision : undefined
  }

  // ---- 操作 --------------------------------------------------------------

  /** 请求去重键按 DD-06 §3.1 为 `(projectId, requestId)`。 */
  createOperation(input: SubmitOperationInput, now: string): { record: OperationRecord; created: boolean } {
    this.assertOpen()
    const projectId = requiredText(input.projectId, 'projectId')
    const sessionId = requiredText(input.sessionId, 'sessionId')
    const requestId = requiredText(input.requestId, 'requestId', 128)
    this.db.exec('BEGIN IMMEDIATE')
    try {
      const existing = this.db.prepare('SELECT * FROM operations WHERE project_id = ? AND request_id = ?')
        .get(projectId, requestId) as Record<string, unknown> | undefined
      if (existing !== undefined) {
        const storedDigest = optionalString(existing['request_digest'])
        if (input.requestDigest !== undefined && storedDigest !== undefined && storedDigest !== input.requestDigest) {
          throw new StoreError('REQUEST_CONFLICT', 'request id was used with different parameters')
        }
        this.db.exec('COMMIT')
        return { record: operationFromRow(existing), created: false }
      }
      const operationId = `op-${randomUUID()}`
      this.db.prepare(`
        INSERT INTO operations(
          operation_id, project_id, session_id, request_id, entry, lifecycle, created_at, updated_at,
          record_revision, build_config_id, build_config_revision, config_digest, context_record_id, request_digest,
          session_tier, replaced_operation_id
        ) VALUES (?, ?, ?, ?, ?, 'waiting', ?, ?, 1, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        operationId, projectId, sessionId, requestId, input.entry, now, now,
        input.buildConfigId ?? null, input.buildConfigRevision ?? null, input.configDigest ?? null,
        input.contextRecordId ?? null, input.requestDigest ?? null, input.sessionTier ?? 'workspace_write',
        input.replacedOperationId ?? null,
      )
      this.db.exec('COMMIT')
      return { record: this.requireRecord(operationId), created: true }
    } catch (error) {
      this.db.exec('ROLLBACK')
      throw error
    }
  }

  /**
   * 仅供历史探针登记一条记录：不派发、不进入页面查询语义。
   * 新代码一律走 `createOperation` + 闸口，不得用这个入口绕过配置快照与授权。
   */
  submitLegacyOperation(input: OperationInput, now: string): OperationRecord {
    this.assertOpen()
    const projectId = requiredText(input.projectId, 'projectId')
    const sessionId = requiredText(input.sessionId, 'sessionId')
    const requestId = requiredText(input.requestId, 'requestId', 128)
    this.db.exec('BEGIN IMMEDIATE')
    try {
      const existing = this.db.prepare('SELECT * FROM operations WHERE project_id = ? AND request_id = ?')
        .get(projectId, requestId) as Record<string, unknown> | undefined
      if (existing !== undefined) {
        this.db.exec('COMMIT')
        return operationFromRow(existing)
      }
      const operationId = `op-${randomUUID()}`
      this.db.prepare(`
        INSERT INTO operations(operation_id, project_id, session_id, request_id, entry, lifecycle, created_at, updated_at, record_revision)
        VALUES (?, ?, ?, ?, 'legacy', 'waiting', ?, ?, 1)
      `).run(operationId, projectId, sessionId, requestId, now, now)
      this.db.exec('COMMIT')
      return this.requireRecord(operationId)
    } catch (error) {
      this.db.exec('ROLLBACK')
      throw error
    }
  }

  /** 保存待确认计划并转 `awaiting_confirmation`；确认前不写派发意图、不占资源。 */
  savePendingDispatch(input: {
    operationId: string
    plan: ResolvedPlan
    planDigest: string
    assessment: ImpactAssessment
    facts?: unknown
    reason: string
    now: string
  }): OperationRecord {
    this.assertOpen()
    const id = requiredText(input.operationId, 'operationId')
    this.db.exec('BEGIN IMMEDIATE')
    try {
      const row = this.requireRow(id)
      const lifecycle = String(row['lifecycle'])
      if (lifecycle !== 'waiting' && lifecycle !== 'awaiting_confirmation') {
        throw new StoreError('INVALID_STATE', `operation cannot await confirmation from ${lifecycle}`)
      }
      if (input.plan.operationId !== id) throw new StoreError('INVALID_STATE', 'plan does not belong to this operation')
      this.db.prepare(`
        INSERT INTO pending_dispatches(operation_id, plan_json, plan_digest, assessment_json, facts_json, created_at)
        VALUES (?, ?, ?, ?, ?, ?)
        ON CONFLICT(operation_id) DO UPDATE SET
          plan_json = excluded.plan_json, plan_digest = excluded.plan_digest,
          assessment_json = excluded.assessment_json, facts_json = excluded.facts_json, created_at = excluded.created_at
      `).run(
        id, JSON.stringify(input.plan), input.planDigest, JSON.stringify(input.assessment),
        input.facts === undefined ? null : JSON.stringify(input.facts), input.now,
      )
      this.db.prepare(`
        UPDATE operations SET lifecycle = 'awaiting_confirmation', awaiting_reason = ?, updated_at = ?,
          record_revision = record_revision + 1
        WHERE operation_id = ?
      `).run(requiredText(input.reason, 'reason'), input.now, id)
      this.db.exec('COMMIT')
      return this.requireRecord(id)
    } catch (error) {
      this.db.exec('ROLLBACK')
      throw error
    }
  }

  loadPendingDispatch(operationId: string): PendingDispatchView | undefined {
    this.assertOpen()
    const row = this.db.prepare('SELECT * FROM pending_dispatches WHERE operation_id = ?')
      .get(requiredText(operationId, 'operationId')) as Record<string, unknown> | undefined
    if (row === undefined) return undefined
    const facts = optionalString(row['facts_json'])
    return {
      plan: JSON.parse(String(row['plan_json'])) as ResolvedPlan,
      planDigest: String(row['plan_digest']),
      assessment: JSON.parse(String(row['assessment_json'])) as ImpactAssessment,
      ...(facts === undefined ? {} : { facts: JSON.parse(facts) as unknown }),
      createdAt: String(row['created_at']),
    }
  }

  clearPendingDispatch(operationId: string): void {
    this.assertOpen()
    this.db.prepare('DELETE FROM pending_dispatches WHERE operation_id = ?').run(requiredText(operationId, 'operationId'))
  }

  markAwaitingConfirmation(operationId: string, reason: string, now: string): OperationRecord {    this.assertOpen()
    const id = requiredText(operationId, 'operationId')
    const row = this.requireRow(id)
    if (String(row['lifecycle']) !== 'waiting' && String(row['lifecycle']) !== 'awaiting_confirmation') {
      throw new StoreError('INVALID_STATE', `operation cannot await confirmation from ${String(row['lifecycle'])}`)
    }
    this.db.prepare(`
      UPDATE operations SET lifecycle = 'awaiting_confirmation', awaiting_reason = ?, updated_at = ?, record_revision = record_revision + 1
      WHERE operation_id = ?
    `).run(requiredText(reason, 'reason'), now, id)
    return this.requireRecord(id)
  }

  /** 派发意图、审计事实与占用在同一事务落库；没有这一步就没有执行。 */
  beginDispatch(input: BeginDispatchInput): { record: OperationRecord; occupancy: OccupancyView; attempt: OperationAttemptView } {
    this.assertOpen()
    const id = requiredText(input.operationId, 'operationId')
    this.db.exec('BEGIN IMMEDIATE')
    try {
      const row = this.requireRow(id)
      const lifecycle = String(row['lifecycle'])
      if (lifecycle !== 'waiting' && lifecycle !== 'awaiting_confirmation') {
        throw new StoreError('INVALID_STATE', `operation cannot dispatch from ${lifecycle}`)
      }
      if (input.plan.operationId !== id) throw new StoreError('INVALID_STATE', 'plan does not belong to this operation')
      // 在派发事务里核对当前待确认计划：确认期间另一个请求可能已经刷新或删除了
      // 计划（例如权限档变化、跨会话确认），旧确认不能拿旧计划派发。
      const pendingRow = this.db.prepare('SELECT plan_digest, created_at FROM pending_dispatches WHERE operation_id = ?')
        .get(id) as Record<string, unknown> | undefined
      if (pendingRow === undefined) {
        // 调用方声明自己基于一份待确认计划确认时，计划消失本身就是过期。
        if (input.pendingCreatedAt !== undefined) {
          throw new StoreError('STALE_CONTEXT', 'the pending plan is no longer available')
        }
      } else {
        const sameDigest = String(pendingRow['plan_digest']) === input.planDigest
        const sameCreatedAt = input.pendingCreatedAt === undefined
          || String(pendingRow['created_at']) === input.pendingCreatedAt
        if (!sameDigest || !sameCreatedAt) {
          throw new StoreError('STALE_CONTEXT', 'the pending plan was replaced before dispatch')
        }
      }
      const projectId = String(row['project_id'])
      // 配置修订也必须在派发事务内仍是当前有效修订：等待确认期间可能已登记新修订。
      let configDigest = String(row['config_digest'] ?? '')
      let configId = String(row['build_config_id'] ?? '')
      let configRevision = Number(row['build_config_revision'] ?? 0)
      if (input.buildConfigId !== undefined && input.buildConfigRevision !== undefined) {
        const configRow = this.db.prepare(`
          SELECT digest, superseded_at FROM build_config_snapshots
          WHERE project_id = ? AND build_config_id = ? AND revision = ?
        `).get(projectId, input.buildConfigId, input.buildConfigRevision) as Record<string, unknown> | undefined
        if (configRow === undefined || configRow['superseded_at'] !== null) {
          throw new StoreError('STALE_CONTEXT', 'the build config revision is no longer current')
        }
        configDigest = String(configRow['digest'])
        configId = input.buildConfigId
        configRevision = input.buildConfigRevision
      }
      const open = this.db.prepare(`
        SELECT occupancy_id, operation_id FROM occupancies WHERE project_id = ? AND state IN ('active', 'release_pending')
      `).get(projectId) as Record<string, unknown> | undefined
      if (open !== undefined) throw new StoreError('PROJECT_BUSY', `project is occupied by ${String(open['operation_id'])}`)
      const sequence = this.db.prepare("UPDATE operation_sequence SET value = value + 1 WHERE name = 'dispatch' RETURNING value")
        .get() as Record<string, unknown> | undefined
      const dispatchSeq = Number(sequence?.['value'])
      if (!Number.isSafeInteger(dispatchSeq) || dispatchSeq < 1) throw new Error('dispatch sequence is unavailable')
      const occupancyId = `occ-${randomUUID()}`
      this.db.prepare(`
        INSERT INTO execution_attempts(
          operation_id, run_token, dispatch_seq, plan_json, plan_digest, assessment_json, approval_json,
          config_digest, build_config_id, build_config_revision, archive_dir, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        id, input.runToken, dispatchSeq, JSON.stringify(input.plan), input.planDigest,
        JSON.stringify(input.assessment), input.approval === undefined ? null : JSON.stringify(input.approval),
        configDigest, configId, configRevision, null, input.now,
      )
      this.db.prepare(`
        INSERT INTO occupancies(occupancy_id, project_id, operation_id, state, revision, acquired_at, updated_at)
        VALUES (?, ?, ?, 'active', 1, ?, ?)
      `).run(occupancyId, projectId, id, input.now, input.now)
      this.db.prepare(`
        UPDATE operations SET lifecycle = 'running', run_token = ?, dispatch_seq = ?, awaiting_reason = NULL,
          updated_at = ?, record_revision = record_revision + 1
        WHERE operation_id = ?
      `).run(input.runToken, dispatchSeq, input.now, id)
      this.db.prepare('DELETE FROM pending_dispatches WHERE operation_id = ?').run(id)
      this.db.exec('COMMIT')
      return {
        record: this.requireRecord(id),
        occupancy: { occupancyId, projectId, operationId: id, state: 'active', revision: 1 },
        attempt: this.requireAttempt(id, input.runToken),
      }
    } catch (error) {
      this.db.exec('ROLLBACK')
      throw error
    }
  }

  setAttemptArchive(operationId: string, runToken: string, archiveDir: string): void {
    this.assertOpen()
    this.db.prepare('UPDATE execution_attempts SET archive_dir = ? WHERE operation_id = ? AND run_token = ?')
      .run(archiveDir, operationId, runToken)
  }

  markAttemptStarted(operationId: string, runToken: string, startedAt: string): void {
    this.assertOpen()
    this.db.prepare('UPDATE execution_attempts SET started_at = ? WHERE operation_id = ? AND run_token = ?')
      .run(startedAt, operationId, runToken)
  }

  /** 派发前的取消/拒绝/过期：只允许从等待或待确认进入 `cancelled`。 */
  /** 新提交替代同会话的待确认/等待项：旧项转 cancelled 并记录 replaced_by。 */
  replaceOperation(operationId: string, result: OperationResult, replacedBy: string, now: string, reason: string): OperationRecord {
    this.assertOpen()
    const id = requiredText(operationId, 'operationId')
    const replacement = requiredText(replacedBy, 'replacedBy')
    this.db.exec('BEGIN IMMEDIATE')
    try {
      const row = this.requireRow(id)
      const lifecycle = String(row['lifecycle'])
      if (lifecycle !== 'waiting' && lifecycle !== 'awaiting_confirmation') {
        throw new StoreError('INVALID_STATE', `operation cannot be replaced from ${lifecycle}`)
      }
      this.insertResult(id, result, now)
      this.db.prepare(`
        UPDATE operations SET lifecycle = 'cancelled', reason = ?, replaced_by = ?, awaiting_reason = NULL,
          updated_at = ?, record_revision = record_revision + 1
        WHERE operation_id = ?
      `).run(reason, replacement, now, id)
      this.db.prepare('DELETE FROM pending_dispatches WHERE operation_id = ?').run(id)
      this.db.exec('COMMIT')
      return this.requireRecord(id)
    } catch (error) {
      this.db.exec('ROLLBACK')
      throw error
    }
  }

  /** 同工程、同会话下仍可被新提交替代的项。 */
  listReplaceableOperations(projectId: string, sessionId: string, excludeOperationId: string): OperationRecord[] {
    this.assertOpen()
    const rows = this.db.prepare(`
      SELECT * FROM operations
      WHERE project_id = ? AND session_id = ?
        AND lifecycle IN ('waiting', 'awaiting_confirmation')
        AND operation_id <> ?
      ORDER BY created_at ASC
    `).all(projectId, sessionId, excludeOperationId) as Array<Record<string, unknown>>
    return rows.map(operationFromRow)
  }

  cancelOperation(operationId: string, result: OperationResult, now: string, reason: string): OperationRecord {
    this.assertOpen()
    const id = requiredText(operationId, 'operationId')
    this.db.exec('BEGIN IMMEDIATE')
    try {
      const row = this.requireRow(id)
      const lifecycle = String(row['lifecycle'])
      if (lifecycle !== 'waiting' && lifecycle !== 'awaiting_confirmation') {
        throw new StoreError('INVALID_STATE', `operation cannot be cancelled from ${lifecycle}`)
      }
      this.insertResult(id, result, now)
      this.db.prepare(`
        UPDATE operations SET lifecycle = 'cancelled', reason = ?, awaiting_reason = NULL, updated_at = ?, record_revision = record_revision + 1
        WHERE operation_id = ?
      `).run(reason, now, id)
      // 取消是终态：待确认计划不能继续被查询或派发。
      this.db.prepare('DELETE FROM pending_dispatches WHERE operation_id = ?').run(id)
      this.db.exec('COMMIT')
      return this.requireRecord(id)
    } catch (error) {
      this.db.exec('ROLLBACK')
      throw error
    }
  }

  requestStop(operationId: string, stop: StopRecord, now: string): OperationRecord {
    this.assertOpen()
    const id = requiredText(operationId, 'operationId')
    const row = this.requireRow(id)
    if (String(row['lifecycle']) !== 'running') throw new StoreError('INVALID_STATE', `operation cannot stop from ${String(row['lifecycle'])}`)
    this.db.prepare(`
      UPDATE operations SET lifecycle = 'stopping', stop_json = ?, updated_at = ?, record_revision = record_revision + 1 WHERE operation_id = ?
    `).run(JSON.stringify(stop), now, id)
    return this.requireRecord(id)
  }

  /** 终态写入：结果追加、生命周期更新、占用释放或保持待核对。 */
  settleOperation(input: SettleOperationInput): { record: OperationRecord; result: OperationResult; occupancy?: OccupancyView } {
    this.assertOpen()
    const id = requiredText(input.operationId, 'operationId')
    this.db.exec('BEGIN IMMEDIATE')
    try {
      const row = this.requireRow(id)
      const currentLifecycle = String(row['lifecycle'])
      if (currentLifecycle !== 'running' && currentLifecycle !== 'stopping') {
        throw new StoreError('INVALID_STATE', `operation cannot settle from ${currentLifecycle}`)
      }
      const occupancyRow = this.db.prepare('SELECT * FROM occupancies WHERE operation_id = ? ORDER BY acquired_at DESC LIMIT 1')
        .get(id) as Record<string, unknown> | undefined
      if (occupancyRow === undefined) throw new StoreError('INVALID_STATE', 'operation has no occupancy to settle')
      const occupancy: OccupancyView = {
        occupancyId: String(occupancyRow['occupancy_id']),
        projectId: String(occupancyRow['project_id']),
        operationId: String(occupancyRow['operation_id']),
        state: String(occupancyRow['state']) as OccupancyView['state'],
        revision: Number(occupancyRow['revision']),
        ...(optionalString(occupancyRow['evidence']) === undefined ? {} : { evidence: String(occupancyRow['evidence']) }),
      }
      this.insertResult(id, input.result, input.result.finalizedAt)
      this.db.prepare(`
        UPDATE operations SET lifecycle = ?, updated_at = ?, record_revision = record_revision + 1 WHERE operation_id = ?
      `).run(input.lifecycle, input.result.finalizedAt, id)
      if (input.attempt !== undefined) {
        this.db.prepare(`
          UPDATE execution_attempts SET
            started_at = COALESCE(?, started_at),
            ended_at = COALESCE(?, ended_at),
            attempt_json = COALESCE(?, attempt_json),
            archive_dir = COALESCE(?, archive_dir)
          WHERE operation_id = ? AND run_token = (SELECT run_token FROM operations WHERE operation_id = ?)
        `).run(
          input.attempt.startedAt ?? null,
          input.attempt.endedAt ?? null,
          input.attempt.facts === undefined ? null : JSON.stringify(input.attempt.facts),
          input.attempt.archiveDir ?? null,
          id, id,
        )
      }
      if (input.release === 'release') {
        this.db.prepare(`
          UPDATE occupancies SET state = 'released', revision = revision + 1, updated_at = ?, released_at = ?, evidence = ?
          WHERE occupancy_id = ?
        `).run(input.result.finalizedAt, input.result.finalizedAt, requiredText(input.evidence ?? 'released', 'release evidence'), occupancy.occupancyId)
        occupancy.state = 'released'
        occupancy.revision += 1
        occupancy.evidence = input.evidence ?? 'released'
      } else if (input.release === 'release_pending') {
        this.db.prepare(`
          UPDATE occupancies SET state = 'release_pending', revision = revision + 1, updated_at = ? WHERE occupancy_id = ?
        `).run(input.result.finalizedAt, occupancy.occupancyId)
        occupancy.state = 'release_pending'
        occupancy.revision += 1
      }
      this.db.exec('COMMIT')
      return { record: this.requireRecord(id), result: input.result, occupancy }
    } catch (error) {
      this.db.exec('ROLLBACK')
      throw error
    }
  }

  /** 恢复核实：追加核实记录与结果，释放占用；生命周期仍是 `result_unknown`。 */
  recordRecoveryVerification(input: {
    operationId: string
    evidence: string
    decidedBy: { kind: 'user' | 'operator'; id: string }
    notes?: string
    now: string
  }): { record: OperationRecord; verification: RecoveryVerification; result: OperationResult } {
    this.assertOpen()
    const id = requiredText(input.operationId, 'operationId')
    this.db.exec('BEGIN IMMEDIATE')
    try {
      const row = this.requireRow(id)
      if (String(row['lifecycle']) !== 'result_unknown') throw new StoreError('INVALID_STATE', 'only result_unknown operations can be rechecked')
      const projection = this.latestProjection(id)
      const occupancyRow = this.db.prepare(`
        SELECT * FROM occupancies WHERE operation_id = ? AND state IN ('active', 'release_pending') ORDER BY acquired_at DESC LIMIT 1
      `).get(id) as Record<string, unknown> | undefined
      if (occupancyRow === undefined) throw new StoreError('INVALID_STATE', 'operation has no open occupancy')
      if (projection === undefined) throw new StoreError('INVALID_STATE', 'operation has no recovery projection')
      const attempt = this.latestAttempt(id)
      const verificationId = `ver-${randomUUID()}`
      const revisionRow = this.db.prepare('SELECT COALESCE(MAX(revision), 0) AS revision FROM recovery_verifications WHERE operation_id = ?')
        .get(id) as Record<string, unknown>
      const revision = Number(revisionRow['revision']) + 1
      const evidenceRefs = [{
        evidenceId: `ev-${randomUUID()}`,
        kind: 'report' as const,
        source: 'main-process-release-check',
        capturedAt: input.now,
        locator: input.evidence,
      }]
      const verification: RecoveryVerification = {
        verificationId,
        revision,
        operationId: id,
        projectionRef: { recoveryId: projection.recoveryId, revision: projection.revision },
        verifiedAt: input.now,
        // 主进程只能证明原 Job 已归零，不能证明 Make 是否执行过：只能定案为不可判定。
        conclusion: 'undecidable',
        evidenceRefs,
        decidedBy: input.decidedBy,
        ...(input.notes === undefined ? {} : { notes: input.notes }),
      }
      this.db.prepare(`
        INSERT INTO recovery_verifications(
          verification_id, operation_id, revision, projection_id, projection_revision, verified_at,
          conclusion, evidence_json, decided_by_json, notes, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        verificationId, id, revision, projection.recoveryId, projection.revision, input.now,
        verification.conclusion, JSON.stringify(evidenceRefs), JSON.stringify(input.decidedBy), input.notes ?? null, input.now,
      )
      const plan = attempt?.plan
      const common = {
        operationId: id,
        disposition: 'unknown' as const,
        termination: 'completed' as const,
        executionState: 'unknown' as const,
        finalizedAt: input.now,
        releaseRef: { occupancyId: String(occupancyRow['occupancy_id']), revision: Number(occupancyRow['revision']) },
        recoveryRef: { verificationId, revision },
        evidenceRefs,
      }
      const result = plan === undefined
        ? assembleBuildResult({ ...common, targetEffect: 'unknown', steps: [] })
        : assembleBuildResult({
          ...common,
          targetEffect: 'not_applicable',
          planSteps: plan.steps,
          steps: plan.steps.map(step => ({ stepId: step.stepId, required: step.required, status: 'unknown' as const, evidenceRefs })),
        })
      this.insertResult(id, result, input.now)
      this.db.prepare(`
        UPDATE occupancies SET state = 'released', revision = revision + 1, updated_at = ?, released_at = ?, evidence = ?
        WHERE occupancy_id = ?
      `).run(input.now, input.now, requiredText(input.evidence, 'release evidence'), String(occupancyRow['occupancy_id']))
      this.db.prepare('UPDATE operations SET updated_at = ?, record_revision = record_revision + 1 WHERE operation_id = ?').run(input.now, id)
      this.db.exec('COMMIT')
      return { record: this.requireRecord(id), verification, result }
    } catch (error) {
      this.db.exec('ROLLBACK')
      throw error
    }
  }

  /** 闸口在派发前拒绝：记录已定案，不得删号，也不得假装“没有这次提交”。 */
  blockOperation(operationId: string, result: OperationResult, now: string, reason: string): OperationRecord {
    this.assertOpen()
    const id = requiredText(operationId, 'operationId')
    this.db.exec('BEGIN IMMEDIATE')
    try {
      const row = this.requireRow(id)
      const lifecycle = String(row['lifecycle'])
      if (lifecycle !== 'waiting' && lifecycle !== 'awaiting_confirmation') {
        throw new StoreError('INVALID_STATE', `operation cannot be blocked from ${lifecycle}`)
      }
      this.insertResult(id, result, now)
      this.db.prepare(`
        UPDATE operations SET lifecycle = 'ended', reason = ?, awaiting_reason = NULL, updated_at = ?, record_revision = record_revision + 1
        WHERE operation_id = ?
      `).run(reason, now, id)
      this.db.exec('COMMIT')
      return this.requireRecord(id)
    } catch (error) {
      this.db.exec('ROLLBACK')
      throw error
    }
  }

  /**
   * 执行终态无法核实：转 `result_unknown`，追加恢复投影并保持占用。
   * 这里不写结果——投影不是结果，只有核实后才能追加结果。
   */
  settleUnknown(operationId: string, input: {
    reason: string
    now: string
    startedAt?: string
    facts?: unknown
    archiveDir?: string
    /** 投影原因：停止超时用 `stop_unconfirmed`，其他不可核实路径用 `lost_result`。 */
    projectionReason?: 'lost_result' | 'stop_unconfirmed'
  }): OperationRecord {
    this.assertOpen()
    const id = requiredText(operationId, 'operationId')
    this.db.exec('BEGIN IMMEDIATE')
    try {
      const row = this.requireRow(id)
      const lifecycle = String(row['lifecycle'])
      if (lifecycle !== 'running' && lifecycle !== 'stopping') {
        throw new StoreError('INVALID_STATE', `operation cannot become unknown from ${lifecycle}`)
      }
      this.db.prepare(`
        UPDATE operations SET lifecycle = 'result_unknown', reason = ?, updated_at = ?, record_revision = record_revision + 1
        WHERE operation_id = ?
      `).run(requiredText(input.reason, 'reason'), input.now, id)
      const revisionRow = this.db.prepare('SELECT COALESCE(MAX(revision), 0) AS revision FROM recovery_projections WHERE operation_id = ?')
        .get(id) as Record<string, unknown>
      this.db.prepare(`
        INSERT INTO recovery_projections(
          recovery_id, operation_id, revision, projected_at, reason, evidence_json, occupancy_decision, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, 'keep', ?)
      `).run(`rec-${randomUUID()}`, id, Number(revisionRow['revision']) + 1, input.now, input.projectionReason ?? 'lost_result', '[]', input.now)
      this.db.prepare(`
        UPDATE occupancies SET state = 'release_pending', revision = revision + 1, updated_at = ?
        WHERE operation_id = ? AND state IN ('active', 'release_pending')
      `).run(input.now, id)
      this.db.prepare(`
        UPDATE execution_attempts SET
          started_at = COALESCE(?, started_at),
          ended_at = ?,
          attempt_json = COALESCE(?, attempt_json),
          archive_dir = COALESCE(?, archive_dir)
        WHERE operation_id = ? AND run_token = (SELECT run_token FROM operations WHERE operation_id = ?)
      `).run(
        input.startedAt ?? null,
        input.now,
        input.facts === undefined ? null : JSON.stringify(input.facts),
        input.archiveDir ?? null,
        id, id,
      )
      this.db.exec('COMMIT')
      return this.requireRecord(id)
    } catch (error) {
      this.db.exec('ROLLBACK')
      throw error
    }
  }

  appendLog(operationId: string, text: string): number {
    this.assertOpen()
    const id = requiredText(operationId, 'operationId')
    if (typeof text !== 'string' || text.length > 1_000_000) throw new Error('invalid log text')
    this.requireRow(id)
    const result = this.db.prepare('INSERT INTO operation_logs(operation_id, text, created_at) VALUES (?, ?, ?)')
      .run(id, text, new Date().toISOString())
    return Number(result.lastInsertRowid)
  }

  getOperation(operationId: string, options: { afterLogSeq?: number; limit?: number } = {}): OperationReadModel {
    this.assertOpen()
    const id = requiredText(operationId, 'operationId')
    const after = options.afterLogSeq ?? 0
    const limit = options.limit ?? 200
    if (!Number.isSafeInteger(after) || after < 0) throw new Error('invalid afterLogSeq')
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 500) throw new Error('invalid log limit')
    const operation = this.requireRecord(id)
    const buildToolchain = this.recordedBuildToolchain(operation)
    const rows = this.db.prepare(`
      SELECT seq, text, created_at FROM operation_logs
      WHERE operation_id = ? AND seq > ? ORDER BY seq LIMIT ?
    `).all(id, after, limit + 1) as Array<Record<string, unknown>>
    const hasMore = rows.length > limit
    const logs = rows.slice(0, limit).map(row => ({ seq: Number(row['seq']), text: String(row['text']), createdAt: String(row['created_at']) }))
    const results = (this.db.prepare(`
      SELECT * FROM operation_results WHERE operation_id = ? ORDER BY finalized_at ASC, revision ASC
    `).all(id) as Array<Record<string, unknown>>).map(resultFromRow)
    const occupancyRow = this.db.prepare('SELECT * FROM occupancies WHERE operation_id = ? ORDER BY acquired_at DESC LIMIT 1')
      .get(id) as Record<string, unknown> | undefined
    const projection = this.latestProjection(id)
    const verification = this.latestVerification(id)
    const attempt = this.latestAttempt(id)
    const pending = this.loadPendingDispatch(id)
    const current = results.at(-1)
    return {
      operation,
      ...(buildToolchain === undefined ? {} : { buildToolchain }),
      ...(current === undefined ? {} : { result: current }),
      results,
      logs,
      nextAfterLogSeq: logs.at(-1)?.seq ?? after,
      hasMore,
      ...(occupancyRow === undefined ? {} : {
        occupancy: {
          occupancyId: String(occupancyRow['occupancy_id']),
          projectId: String(occupancyRow['project_id']),
          operationId: String(occupancyRow['operation_id']),
          state: String(occupancyRow['state']) as OccupancyView['state'],
          revision: Number(occupancyRow['revision']),
          ...(optionalString(occupancyRow['evidence']) === undefined ? {} : { evidence: String(occupancyRow['evidence']) }),
        },
      }),
      ...(attempt === undefined ? {} : { attempt }),
      ...(pending === undefined ? {} : { pending }),
      ...(projection === undefined && verification === undefined ? {} : {
        recovery: { ...(projection === undefined ? {} : { projection }), ...(verification === undefined ? {} : { verification }) },
      }),
    }
  }

  listOperations(projectId: string, options: { sessionId?: string; cursor?: string; limit?: number } = {}): { operations: OperationRecord[]; nextCursor?: string } {
    this.assertOpen()
    const project = requiredText(projectId, 'projectId')
    const limit = options.limit ?? 50
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 200) throw new Error('invalid operation limit')
    const params: unknown[] = [project]
    let where = 'project_id = ?'
    if (options.sessionId !== undefined) {
      where += ' AND session_id = ?'
      params.push(requiredText(options.sessionId, 'sessionId'))
    }
    if (options.cursor !== undefined) {
      const separator = options.cursor.lastIndexOf('|')
      if (separator < 1) throw new Error('invalid cursor')
      const createdAt = options.cursor.slice(0, separator)
      const operationId = options.cursor.slice(separator + 1)
      where += ' AND (created_at < ? OR (created_at = ? AND operation_id < ?))'
      params.push(createdAt, createdAt, operationId)
    }
    const rows = this.db.prepare(`SELECT * FROM operations WHERE ${where} ORDER BY created_at DESC, operation_id DESC LIMIT ?`)
      .all(...params as Array<string>, limit + 1) as Array<Record<string, unknown>>
    const page = rows.slice(0, limit).map(operationFromRow)
    const last = page.at(-1)
    return {
      operations: page,
      ...(rows.length > limit && last !== undefined ? { nextCursor: `${last.createdAt}|${last.operationId}` } : {}),
    }
  }

  /**
   * 未完成清单：等待、待确认、运行中、停止中，以及释放未核实的 `result_unknown`。
   * `projectIds` 省略表示全部工程；空数组表示没有登记工程。
   */
  listPendingOperations(projectIds: readonly string[] | undefined, limit = 200): OperationRecord[] {
    this.assertOpen()
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 500) throw new Error('invalid operation limit')
    const lifecyclePlaceholders = OPEN_LIFECYCLES.map(() => '?').join(',')
    const clause = `(o.lifecycle IN (${lifecyclePlaceholders})
      OR (o.lifecycle = 'result_unknown' AND NOT EXISTS (
        SELECT 1 FROM occupancies c WHERE c.operation_id = o.operation_id AND c.state = 'released'
      )))`
    if (projectIds === undefined) {
      return (this.db.prepare(`
        SELECT o.* FROM operations o WHERE ${clause} ORDER BY o.created_at ASC, o.operation_id ASC LIMIT ?
      `).all(...OPEN_LIFECYCLES, limit) as Array<Record<string, unknown>>).map(operationFromRow)
    }
    if (projectIds.length > 100) throw new Error('too many projects')
    if (projectIds.length === 0) return []
    const projectSql = projectIds.map(() => '?').join(',')
    return (this.db.prepare(`
      SELECT o.* FROM operations o WHERE ${clause} AND o.project_id IN (${projectSql})
      ORDER BY o.created_at ASC, o.operation_id ASC LIMIT ?
    `).all(...OPEN_LIFECYCLES, ...projectIds.map(value => requiredText(value, 'projectId')), limit) as Array<Record<string, unknown>>)
      .map(operationFromRow)
  }

  /** 同工程是否仍有未释放占用；派发前用它做串行判断。 */
  openOccupancy(projectId: string): OccupancyView | undefined {
    this.assertOpen()
    const row = this.db.prepare(`
      SELECT * FROM occupancies WHERE project_id = ? AND state IN ('active', 'release_pending') LIMIT 1
    `).get(requiredText(projectId, 'projectId')) as Record<string, unknown> | undefined
    if (row === undefined) return undefined
    return {
      occupancyId: String(row['occupancy_id']),
      projectId: String(row['project_id']),
      operationId: String(row['operation_id']),
      state: String(row['state']) as OccupancyView['state'],
      revision: Number(row['revision']),
      ...(optionalString(row['evidence']) === undefined ? {} : { evidence: String(row['evidence']) }),
    }
  }

  /** 取某工程最早的可派发操作；只排队，不派发。`awaiting_confirmation` 不再出队。 */
  nextWaiting(projectId: string): OperationRecord | undefined {
    this.assertOpen()
    const row = this.db.prepare(`
      SELECT * FROM operations WHERE project_id = ? AND lifecycle = 'waiting'
      ORDER BY created_at ASC, operation_id ASC LIMIT 1
    `).get(requiredText(projectId, 'projectId')) as Record<string, unknown> | undefined
    return row === undefined ? undefined : operationFromRow(row)
  }

  listProjectIdsWithWaiting(): string[] {
    this.assertOpen()
    return (this.db.prepare(`
      SELECT DISTINCT project_id FROM operations WHERE lifecycle = 'waiting'
    `).all() as Array<Record<string, unknown>>).map(row => String(row['project_id']))
  }

  close(): void {
    if (this.closed) return
    this.db.close()
    this.closed = true
  }

  // ---- 恢复 --------------------------------------------------------------

  /**
   * 重启后不重放：等待项按守卫取消；有派发意图但没有可核实结果的转「结果未知」，
   * 追加恢复投影并保持占用，直到取得释放证据。
   */
  private recoverAfterRestart(): void {
    const now = new Date().toISOString()
    const waiting = this.db.prepare(`
      SELECT * FROM operations WHERE lifecycle IN ('waiting', 'awaiting_confirmation')
    `).all() as Array<Record<string, unknown>>
    const open = this.db.prepare(`
      SELECT * FROM operations WHERE lifecycle IN ('running', 'stopping')
    `).all() as Array<Record<string, unknown>>
    const unknown = this.db.prepare(`
      SELECT o.* FROM operations o WHERE o.lifecycle = 'result_unknown'
        AND NOT EXISTS (SELECT 1 FROM recovery_projections p WHERE p.operation_id = o.operation_id)
    `).all() as Array<Record<string, unknown>>
    this.db.exec('BEGIN IMMEDIATE')
    try {
      for (const row of waiting) {
        const id = String(row['operation_id'])
        const result = assembleBuildResult({
          operationId: id,
          disposition: 'not_evaluated',
          termination: 'cancelled',
          executionState: 'not_started',
          targetEffect: 'unchanged',
          steps: [],
          finalizedAt: now,
          releaseRef: null,
        })
        this.insertResult(id, result, now)
        this.db.prepare(`
          UPDATE operations SET lifecycle = 'cancelled', reason = 'host_restarted_before_dispatch', updated_at = ?, record_revision = record_revision + 1
          WHERE operation_id = ?
        `).run(now, id)
      }
      for (const row of [...open, ...unknown]) {
        const id = String(row['operation_id'])
        const alreadyUnknown = String(row['lifecycle']) === 'result_unknown'
        if (!alreadyUnknown) {
          this.db.prepare(`
            UPDATE operations SET lifecycle = 'result_unknown', reason = 'host_restarted_with_execution_possibly_active',
              updated_at = ?, record_revision = record_revision + 1 WHERE operation_id = ?
          `).run(now, id)
        }
        this.db.prepare(`
          INSERT INTO recovery_projections(
            recovery_id, operation_id, revision, projected_at, reason, evidence_json, occupancy_decision, created_at
          ) VALUES (?, ?, ?, ?, ?, ?, 'keep', ?)
        `).run(`rec-${randomUUID()}`, id, 1, now, 'host_restart', '[]', now)
        this.db.prepare(`
          UPDATE occupancies SET state = 'release_pending', revision = revision + 1, updated_at = ?
          WHERE operation_id = ? AND state = 'active'
        `).run(now, id)
      }
      this.db.exec('COMMIT')
    } catch (error) {
      this.db.exec('ROLLBACK')
      throw error
    }
  }

  // ---- 内部 --------------------------------------------------------------

  private insertResult(operationId: string, result: OperationResult, now: string): void {
    const revisionRow = this.db.prepare('SELECT COALESCE(MAX(revision), 0) AS revision FROM operation_results WHERE operation_id = ?')
      .get(operationId) as Record<string, unknown>
    const revision = Number(revisionRow['revision']) + 1
    this.db.prepare(`
      INSERT INTO operation_results(result_id, operation_id, revision, result_json, finalized_at, supersedes_result_id, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `).run(
      result.resultId, operationId, revision, JSON.stringify(result), result.finalizedAt,
      result.supersedesResultId ?? null, now,
    )
  }

  private latestAttempt(operationId: string): OperationAttemptView | undefined {
    const row = this.db.prepare(`
      SELECT * FROM execution_attempts WHERE operation_id = ? ORDER BY dispatch_seq DESC LIMIT 1
    `).get(operationId) as Record<string, unknown> | undefined
    if (row === undefined) return undefined
    const approvalJson = optionalString(row['approval_json'])
    const attemptJson = optionalString(row['attempt_json'])
    return {
      runToken: String(row['run_token']),
      dispatchSeq: Number(row['dispatch_seq']),
      plan: JSON.parse(String(row['plan_json'])) as ResolvedPlan,
      planDigest: String(row['plan_digest']),
      assessment: JSON.parse(String(row['assessment_json'])) as ImpactAssessment,
      ...(approvalJson === undefined ? {} : { approval: JSON.parse(approvalJson) as ApprovalRecord }),
      configDigest: String(row['config_digest']),
      buildConfigId: String(row['build_config_id']),
      buildConfigRevision: Number(row['build_config_revision']),
      ...(optionalString(row['archive_dir']) === undefined ? {} : { archiveDir: String(row['archive_dir']) }),
      ...(optionalString(row['started_at']) === undefined ? {} : { startedAt: String(row['started_at']) }),
      ...(optionalString(row['ended_at']) === undefined ? {} : { endedAt: String(row['ended_at']) }),
      ...(attemptJson === undefined ? {} : { facts: JSON.parse(attemptJson) as unknown }),
    }
  }

  private requireAttempt(operationId: string, runToken: string): OperationAttemptView {
    const row = this.db.prepare('SELECT * FROM execution_attempts WHERE operation_id = ? AND run_token = ?')
      .get(operationId, runToken) as Record<string, unknown> | undefined
    if (row === undefined) throw new StoreError('NOT_FOUND', 'operation attempt not found')
    return {
      runToken: String(row['run_token']),
      dispatchSeq: Number(row['dispatch_seq']),
      plan: JSON.parse(String(row['plan_json'])) as ResolvedPlan,
      planDigest: String(row['plan_digest']),
      assessment: JSON.parse(String(row['assessment_json'])) as ImpactAssessment,
      ...(optionalString(row['approval_json']) === undefined ? {} : { approval: JSON.parse(String(row['approval_json'])) as ApprovalRecord }),
      configDigest: String(row['config_digest']),
      buildConfigId: String(row['build_config_id']),
      buildConfigRevision: Number(row['build_config_revision']),
      ...(optionalString(row['archive_dir']) === undefined ? {} : { archiveDir: String(row['archive_dir']) }),
      ...(optionalString(row['started_at']) === undefined ? {} : { startedAt: String(row['started_at']) }),
      ...(optionalString(row['ended_at']) === undefined ? {} : { endedAt: String(row['ended_at']) }),
    }
  }

  private latestProjection(operationId: string): RecoveryProjection | undefined {
    const row = this.db.prepare(`
      SELECT * FROM recovery_projections WHERE operation_id = ? ORDER BY revision DESC, created_at DESC LIMIT 1
    `).get(operationId) as Record<string, unknown> | undefined
    if (row === undefined) return undefined
    return {
      recoveryId: String(row['recovery_id']),
      revision: Number(row['revision']),
      operationId: String(row['operation_id']),
      projectedAt: String(row['projected_at']),
      reason: String(row['reason']) as RecoveryProjection['reason'],
      evidenceRefs: JSON.parse(String(row['evidence_json'])) as RecoveryProjection['evidenceRefs'],
      occupancyDecision: String(row['occupancy_decision']) as RecoveryProjection['occupancyDecision'],
    }
  }

  private latestVerification(operationId: string): RecoveryVerification | undefined {
    const row = this.db.prepare(`
      SELECT * FROM recovery_verifications WHERE operation_id = ? ORDER BY revision DESC, created_at DESC LIMIT 1
    `).get(operationId) as Record<string, unknown> | undefined
    if (row === undefined) return undefined
    return {
      verificationId: String(row['verification_id']),
      revision: Number(row['revision']),
      operationId: String(row['operation_id']),
      projectionRef: { recoveryId: String(row['projection_id']), revision: Number(row['projection_revision']) },
      verifiedAt: String(row['verified_at']),
      conclusion: String(row['conclusion']) as RecoveryVerification['conclusion'],
      evidenceRefs: JSON.parse(String(row['evidence_json'])) as RecoveryVerification['evidenceRefs'],
      decidedBy: JSON.parse(String(row['decided_by_json'])) as RecoveryVerification['decidedBy'],
      ...(optionalString(row['notes']) === undefined ? {} : { notes: String(row['notes']) }),
    }
  }

  private requireRecord(operationId: string): OperationRecord {
    return operationFromRow(this.requireRow(operationId))
  }

  private requireRow(operationId: string): Record<string, unknown> {
    const row = this.db.prepare('SELECT * FROM operations WHERE operation_id = ?').get(operationId) as Record<string, unknown> | undefined
    if (row === undefined) throw new StoreError('NOT_FOUND', `operation not found: ${operationId}`)
    return row
  }

  private assertOpen(): void {
    if (this.closed) throw new Error('operation store is closed')
  }
}

export function isLifecycle(value: unknown): value is OperationLifecycle {
  return typeof value === 'string' && (LIFECYCLES as readonly string[]).includes(value)
}
