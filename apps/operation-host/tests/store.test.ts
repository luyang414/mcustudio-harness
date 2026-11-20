import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { OperationStore, StoreError } from '../src/store.ts'
import { assembleBuildResult } from '../src/contract/result.ts'
import { createBuildApproval, assessBuildPlan } from '../src/contract/plan.ts'
import type { BuildConfigSnapshot } from '../src/config-snapshot.ts'
import { configDigestOf } from '../src/config-snapshot.ts'
import { GOLDEN_BUILD_PLAN } from './fixtures/build-plan.ts'

function withDigest(value: BuildConfigSnapshot): BuildConfigSnapshot {
  const { configDigest: _ignored, ...body } = value
  return { ...body, configDigest: configDigestOf(body) }
}

function planFor(operationId: string) { return { ...GOLDEN_BUILD_PLAN, operationId } }

const roots: string[] = []
const stores: OperationStore[] = []

afterEach(() => {
  for (const store of stores.splice(0)) {
    try {
      store.close()
    } catch {
      // 已关闭。
    }
  }
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

function openStore(): OperationStore {
  const root = mkdtempSync(join(tmpdir(), 'mcu-operation-store-'))
  roots.push(root)
  const store = OperationStore.open(join(root, 'operations.sqlite'))
  stores.push(store)
  return store
}

function snapshot(revision: number, overrides: Partial<BuildConfigSnapshot> = {}): BuildConfigSnapshot {
  return {
    projectId: 'd04',
    projectRoot: 'D:\\work\\EXTI_ToggleLed_IT',
    buildConfigId: 'gcc-make',
    revision,
    displayName: 'GCC / Make（EIDE）',
    entryType: 'makefile',
    entryPath: 'EIDE\\Makefile',
    workdir: 'EIDE',
    target: 'all',
    toolchain: 'gcc',
    projectConfigRevision: 3,
    executable: { path: 'D:\\tools\\arm\\bin\\arm-none-eabi-gcc.exe', version: '12.2.1', size: 100, sha256: 'a'.repeat(64) },
    argv: ['-j1', 'all'],
    cwd: 'D:\\work\\EXTI_ToggleLed_IT\\EIDE',
    envWhitelist: [{ name: 'GCC_PATH', valueRef: 'binding:gcc' }],
    writeScopes: ['D:\\work\\EXTI_ToggleLed_IT'],
    outputScopeTemplate: 'D:\\work\\EXTI_ToggleLed_IT\\.mcu-desktop\\mcu\\builds\\{operationId}\\output',
    externalRoots: [],
    macros: ['USE_HAL_DRIVER'],
    configDigest: 'b'.repeat(64),
    ...overrides,
  }
}

describe('config snapshots', () => {
  it('confirms the first revision and resolves it by id and revision', () => {
    const store = openStore()
    const registered = store.registerConfigSnapshot(snapshot(1), '2026-11-19T07:00:00Z')
    expect(registered.supersededRevisions).toEqual([])
    expect(store.resolveConfigSnapshot('d04', 'gcc-make', 1)?.revision).toBe(1)
    expect(store.latestConfigRevision('d04', 'gcc-make')).toBe(1)
  })

  it('rejects a same revision with a different digest', () => {
    const store = openStore()
    store.registerConfigSnapshot(withDigest(snapshot(1)), '2026-11-19T07:00:00Z')
    expect(() => store.registerConfigSnapshot(withDigest(snapshot(1, { argv: ['-j8', 'all'] })), '2026-11-19T07:01:00Z'))
      .toThrow(StoreError)
  })

  it('supersedes older revisions so old references become stale', () => {
    const store = openStore()
    store.registerConfigSnapshot(withDigest(snapshot(1)), '2026-11-19T07:00:00Z')
    const second = store.registerConfigSnapshot(withDigest(snapshot(2)), '2026-11-19T07:02:00Z')
    expect(second.supersededRevisions).toEqual([1])
    expect(store.resolveConfigSnapshot('d04', 'gcc-make', 1)).toBeUndefined()
    expect(store.resolveConfigSnapshot('d04', 'gcc-make', 2)?.revision).toBe(2)
  })

  it('refuses to register an older revision after a newer one', () => {
    const store = openStore()
    store.registerConfigSnapshot(withDigest(snapshot(2)), '2026-11-19T07:00:00Z')
    expect(() => store.registerConfigSnapshot(withDigest(snapshot(1)), '2026-11-19T07:01:00Z')).toThrow(/older/u)
  })
})

describe('operations and dedup', () => {
  it('dedups by project and request id and refuses conflicting parameters', () => {
    const store = openStore()
    const first = store.createOperation({
      projectId: 'd04', sessionId: 's1', requestId: 'req-00000001', entry: 'page', requestDigest: 'd1',
    }, '2026-11-19T07:00:00Z')
    expect(first.created).toBe(true)
    const retry = store.createOperation({
      projectId: 'd04', sessionId: 's1', requestId: 'req-00000001', entry: 'page', requestDigest: 'd1',
    }, '2026-11-19T07:00:01Z')
    expect(retry.created).toBe(false)
    expect(retry.record.operationId).toBe(first.record.operationId)
    expect(() => store.createOperation({
      projectId: 'd04', sessionId: 's2', requestId: 'req-00000001', entry: 'page', requestDigest: 'd2',
    }, '2026-11-19T07:00:02Z')).toThrow(/different parameters/u)
  })

  it('keeps one operation per request id even across sessions', () => {
    const store = openStore()
    const first = store.createOperation({ projectId: 'd04', sessionId: 's1', requestId: 'req-00000002', entry: 'page', requestDigest: 'd1' }, '2026-11-19T07:00:00Z')
    const second = store.createOperation({ projectId: 'd04', sessionId: 's2', requestId: 'req-00000002', entry: 'page', requestDigest: 'd1' }, '2026-11-19T07:00:01Z')
    expect(second.created).toBe(false)
    expect(second.record.operationId).toBe(first.record.operationId)
    expect(second.record.sessionId).toBe('s1')
  })
})

describe('dispatch, results and occupancy', () => {
  it('writes the dispatch intent, attempt and occupancy in one transaction', () => {
    const store = openStore()
    const { record } = store.createOperation({
      projectId: 'd04', sessionId: 's1', requestId: 'req-00000003', entry: 'page',
      buildConfigId: 'gcc-make', buildConfigRevision: 1, configDigest: 'c'.repeat(64), requestDigest: 'd3',
    }, '2026-11-19T07:00:00Z')
    const plan = planFor(record.operationId)
    const assessment = assessBuildPlan(plan, '2026-11-19T07:00:05Z')
    const approval = createBuildApproval({
      plan, assessment: assessment.assessment, decidedBy: 'user:page-submit',
      decidedAt: '2026-11-19T07:00:00Z', expiresAt: '2026-11-19T07:10:00Z',
    })
    const dispatched = store.beginDispatch({
      operationId: record.operationId,
      plan,
      planDigest: 'f'.repeat(64),
      assessment: assessment.assessment,
      approval,
      runToken: 'run-1',
      now: '2026-11-19T07:00:10Z',
    })
    expect(dispatched.record).toMatchObject({ lifecycle: 'running', runToken: 'run-1', dispatchSeq: 1 })
    expect(dispatched.record.recordRevision).toBe(2)
    expect(dispatched.occupancy.state).toBe('active')
    expect(store.openOccupancy('d04')?.operationId).toBe(record.operationId)
    expect(dispatched.attempt.plan.planId).toBe(plan.planId)
  })

  it('refuses dispatch when the caller read a pending plan that no longer exists', () => {
    const store = openStore()
    const { record } = store.createOperation({ projectId: 'd04', sessionId: 's1', requestId: 'req-00000012', entry: 'page' }, '2026-11-19T07:00:00Z')
    const plan = planFor(record.operationId)
    const assessment = assessBuildPlan(plan, '2026-11-19T07:00:05Z')
    expect(() => store.beginDispatch({
      operationId: record.operationId, plan, planDigest: 'f'.repeat(64),
      assessment: assessment.assessment, runToken: 'run-missing', now: '2026-11-19T07:00:10Z',
      pendingCreatedAt: '2026-11-19T07:00:00Z',
    })).toThrow(/pending plan is no longer available/u)
    expect(store.getOperation(record.operationId).operation.lifecycle).toBe('waiting')
  })

  it('refuses dispatch when the pending plan was replaced after the caller read it', () => {
    const store = openStore()
    const { record } = store.createOperation({ projectId: 'd04', sessionId: 's1', requestId: 'req-00000013', entry: 'page' }, '2026-11-19T07:00:00Z')
    const plan = planFor(record.operationId)
    const assessment = assessBuildPlan(plan, '2026-11-19T07:00:05Z')
    store.savePendingDispatch({
      operationId: record.operationId, plan, planDigest: 'a'.repeat(64), assessment: assessment.assessment,
      reason: 'confirmation_required:standard', now: '2026-11-19T07:00:01Z',
    })
    const first = store.getOperation(record.operationId).pending
    if (first === undefined) throw new Error('pending plan was not saved')
    store.savePendingDispatch({
      operationId: record.operationId, plan, planDigest: 'b'.repeat(64), assessment: assessment.assessment,
      reason: 'confirmation_required:standard', now: '2026-11-19T07:00:02Z',
    })
    expect(() => store.beginDispatch({
      operationId: record.operationId, plan, planDigest: first.planDigest,
      assessment: assessment.assessment, runToken: 'run-stale', now: '2026-11-19T07:00:10Z',
      pendingCreatedAt: first.createdAt,
    })).toThrow(/pending plan was replaced/u)
  })

  it('keeps the dispatch sequence increasing across store reopen', () => {
    const root = mkdtempSync(join(tmpdir(), 'mcu-operation-sequence-'))
    roots.push(root)
    const path = join(root, 'operations.sqlite')
    const first = OperationStore.open(path)
    stores.push(first)
    const dispatch = (store: OperationStore, projectId: string, requestId: string, runToken: string) => {
      const { record } = store.createOperation({ projectId, sessionId: 's1', requestId, entry: 'page' }, '2026-11-19T07:00:00Z')
      const plan = planFor(record.operationId)
      const assessment = assessBuildPlan(plan, '2026-11-19T07:00:05Z')
      return store.beginDispatch({
        operationId: record.operationId, plan, planDigest: 'f'.repeat(64),
        assessment: assessment.assessment, runToken, now: '2026-11-19T07:00:10Z',
      })
    }
    expect(dispatch(first, 'd04', 'req-00000020', 'run-a').record.dispatchSeq).toBe(1)
    first.close()
    const second = OperationStore.open(path)
    stores.push(second)
    expect(dispatch(second, 'd05', 'req-00000021', 'run-b').record.dispatchSeq).toBe(2)
  })

  it('refuses a second dispatch while the project is occupied', () => {
    const store = openStore()
    const first = store.createOperation({ projectId: 'd04', sessionId: 's1', requestId: 'req-00000010', entry: 'page' }, '2026-11-19T07:00:00Z')
    const second = store.createOperation({ projectId: 'd04', sessionId: 's1', requestId: 'req-00000011', entry: 'page' }, '2026-11-19T07:00:01Z')
    const assessment = assessBuildPlan(planFor(first.record.operationId), '2026-11-19T07:00:05Z')
    const dispatch = (operationId: string, runToken: string) => store.beginDispatch({
      operationId, plan: planFor(operationId), planDigest: 'f'.repeat(64), assessment: assessment.assessment,
      runToken, now: '2026-11-19T07:00:10Z',
    })
    dispatch(first.record.operationId, 'run-a')
    expect(() => dispatch(second.record.operationId, 'run-b')).toThrow(/occupied/u)
  })

  it('appends results and releases the occupancy with evidence', () => {
    const store = openStore()
    const { record } = store.createOperation({
      projectId: 'd04', sessionId: 's1', requestId: 'req-00000004', entry: 'page',
      buildConfigId: 'gcc-make', buildConfigRevision: 1, requestDigest: 'd4',
    }, '2026-11-19T07:00:00Z')
    const plan = planFor(record.operationId)
    const assessment = assessBuildPlan(plan, '2026-11-19T07:00:05Z')
    const dispatched = store.beginDispatch({
      operationId: record.operationId, plan, planDigest: 'f'.repeat(64),
      assessment: assessment.assessment, runToken: 'run-2', now: '2026-11-19T07:00:10Z',
    })
    const result = assembleBuildResult({
      operationId: record.operationId,
      disposition: 'succeeded',
      termination: 'completed',
      executionState: 'started',
      targetEffect: 'not_applicable',
      planSteps: plan.steps,
      steps: [
        { stepId: 'b1', required: true, status: 'succeeded', evidenceRefs: [] },
        { stepId: 'b2', required: true, status: 'succeeded', evidenceRefs: [] },
      ],
      artifacts: [{ artifactId: 'hex-1', role: 'hex', sha256: 'c'.repeat(64), size: 5657 }],
      startedAt: '2026-11-19T07:00:11Z',
      finalizedAt: '2026-11-19T07:00:30Z',
      processExit: { exitCode: 0 },
      releaseRef: { occupancyId: dispatched.occupancy.occupancyId, revision: dispatched.occupancy.revision },
    })
    store.settleOperation({ operationId: record.operationId, lifecycle: 'ended', result, release: 'release', evidence: 'job-active-processes:0' })
    const read = store.getOperation(record.operationId)
    expect(read.operation.lifecycle).toBe('ended')
    expect(read.result?.outcome).toBe('succeeded')
    expect(read.results).toHaveLength(1)
    expect(read.occupancy?.state).toBe('released')
    expect(read.occupancy?.evidence).toBe('job-active-processes:0')
    expect(store.openOccupancy('d04')).toBeUndefined()
  })

  it('keeps the occupancy when the result is unknown', () => {
    const store = openStore()
    const { record } = store.createOperation({ projectId: 'd04', sessionId: 's1', requestId: 'req-00000005', entry: 'page' }, '2026-11-19T07:00:00Z')
    const plan = planFor(record.operationId)
    const assessment = assessBuildPlan(plan, '2026-11-19T07:00:05Z')
    store.beginDispatch({
      operationId: record.operationId, plan, planDigest: 'f'.repeat(64),
      assessment: assessment.assessment, runToken: 'run-3', now: '2026-11-19T07:00:10Z',
    })
    store.settleUnknown(record.operationId, { reason: 'stop was not confirmed', now: '2026-11-19T07:01:00Z' })
    const read = store.getOperation(record.operationId)
    expect(read.operation.lifecycle).toBe('result_unknown')
    expect(read.result).toBeUndefined()
    expect(read.recovery?.projection?.reason).toBe('lost_result')
    expect(read.recovery?.projection?.occupancyDecision).toBe('keep')
    expect(read.occupancy?.state).toBe('release_pending')
    expect(store.openOccupancy('d04')?.state).toBe('release_pending')
  })
})

describe('restart recovery', () => {
  it('cancels waiting operations and never re-dispatches them', () => {
    const root = mkdtempSync(join(tmpdir(), 'mcu-operation-recovery-'))
    roots.push(root)
    const path = join(root, 'operations.sqlite')
    const first = OperationStore.open(path)
    const { record } = first.createOperation({ projectId: 'd04', sessionId: 's1', requestId: 'req-00000006', entry: 'page' }, '2026-11-19T07:00:00Z')
    first.close()
    const second = OperationStore.open(path)
    stores.push(second)
    const read = second.getOperation(record.operationId)
    expect(read.operation.lifecycle).toBe('cancelled')
    expect(read.operation.reason).toBe('host_restarted_before_dispatch')
    expect(read.result?.outcome).toBe('not_evaluated')
    expect(second.nextWaiting('d04')).toBeUndefined()
  })

  it('turns a dispatched operation into result_unknown and keeps the occupancy', () => {
    const root = mkdtempSync(join(tmpdir(), 'mcu-operation-recovery-'))
    roots.push(root)
    const path = join(root, 'operations.sqlite')
    const first = OperationStore.open(path)
    const { record } = first.createOperation({ projectId: 'd04', sessionId: 's1', requestId: 'req-00000007', entry: 'page' }, '2026-11-19T07:00:00Z')
    const plan = planFor(record.operationId)
    const assessment = assessBuildPlan(plan, '2026-11-19T07:00:05Z')
    first.beginDispatch({
      operationId: record.operationId, plan, planDigest: 'f'.repeat(64),
      assessment: assessment.assessment, runToken: 'run-4', now: '2026-11-19T07:00:10Z',
    })
    first.close()
    const second = OperationStore.open(path)
    stores.push(second)
    const read = second.getOperation(record.operationId)
    expect(read.operation.lifecycle).toBe('result_unknown')
    expect(read.recovery?.projection?.reason).toBe('host_restart')
    expect(read.occupancy?.state).toBe('release_pending')
    expect(second.listPendingOperations(['d04']).map(item => item.operationId)).toContain(record.operationId)
  })
})

describe('schema 3 -> 4 migration', () => {
  it('maps legacy statuses, keeps logs and legacy results, and never fabricates DD-06 results', async () => {
    const { DatabaseSync } = await import('node:sqlite')
    const root = mkdtempSync(join(tmpdir(), 'mcu-operation-migrate-'))
    roots.push(root)
    const path = join(root, 'operations.sqlite')
    const legacy = new DatabaseSync(path)
    legacy.exec(`
      CREATE TABLE operations (
        operation_id TEXT PRIMARY KEY, project_id TEXT NOT NULL, session_id TEXT NOT NULL, request_id TEXT NOT NULL,
        status TEXT NOT NULL, reason TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, revision INTEGER NOT NULL,
        release_evidence TEXT, result_json TEXT, request_json TEXT, UNIQUE(project_id, session_id, request_id)
      );
      CREATE TABLE operation_logs (
        seq INTEGER PRIMARY KEY AUTOINCREMENT, operation_id TEXT NOT NULL REFERENCES operations(operation_id) ON DELETE CASCADE,
        text TEXT NOT NULL, created_at TEXT NOT NULL
      );
      CREATE TABLE project_locks (
        project_id TEXT PRIMARY KEY, operation_id TEXT NOT NULL UNIQUE REFERENCES operations(operation_id),
        state TEXT NOT NULL CHECK(state IN ('active','unknown')), updated_at TEXT NOT NULL
      );
      INSERT INTO operations VALUES ('op-old-1','proj-old','s1','req-old-1','success','done','2026-11-18T07:00:00Z','2026-11-18T07:01:00Z',3,'job-active-processes:0','{"exitCode":0,"pid":42}','{"kind":"build"}');
      INSERT INTO operations VALUES ('op-old-2','proj-old','s1','req-old-2','unknown','host-lost','2026-11-18T07:00:00Z','2026-11-18T07:01:00Z',2,NULL,'{"reason":"host-lost"}',NULL);
      INSERT INTO operation_logs(operation_id, text, created_at) VALUES ('op-old-1','legacy log line','2026-11-18T07:00:30Z');
      INSERT INTO project_locks VALUES ('proj-old','op-old-2','unknown','2026-11-18T07:01:00Z');
    `)
    legacy.exec('PRAGMA user_version = 3')
    legacy.close()

    const store = OperationStore.open(path)
    stores.push(store)
    const migrated = store.getOperation('op-old-1')
    expect(migrated.operation).toMatchObject({ lifecycle: 'ended', entry: 'legacy', recordRevision: 3 })
    expect(migrated.operation.legacyResult).toEqual({ exitCode: 0, pid: 42 })
    expect(migrated.results).toEqual([])
    expect(migrated.logs[0]?.text).toBe('legacy log line')
    const unknown = store.getOperation('op-old-2')
    expect(unknown.operation.lifecycle).toBe('result_unknown')
    expect(unknown.recovery?.projection?.reason).toBe('host_restart')
    expect(unknown.occupancy?.state).toBe('release_pending')
    expect(store.openOccupancy('proj-old')?.state).toBe('release_pending')
    // 迁移出来的未完成项可以用释放证据核实并解除占用。
    const verified = store.recordRecoveryVerification({
      operationId: 'op-old-2',
      evidence: 'job-active-processes:0',
      decidedBy: { kind: 'user', id: 'local' },
      now: '2026-11-18T08:00:00Z',
    })
    expect(verified.result).toMatchObject({ outcome: 'unknown', executionState: 'unknown' })
    expect(store.openOccupancy('proj-old')).toBeUndefined()
  })
})

describe('recovery verification', () => {
  it('appends a verification and result, then releases the occupancy', () => {
    const store = openStore()
    const { record } = store.createOperation({ projectId: 'd04', sessionId: 's1', requestId: 'req-00000008', entry: 'page' }, '2026-11-19T07:00:00Z')
    const plan = planFor(record.operationId)
    const assessment = assessBuildPlan(plan, '2026-11-19T07:00:05Z')
    store.beginDispatch({
      operationId: record.operationId, plan, planDigest: 'f'.repeat(64),
      assessment: assessment.assessment, runToken: 'run-5', now: '2026-11-19T07:00:10Z',
    })
    store.settleUnknown(record.operationId, { reason: 'host restarted', now: '2026-11-19T07:01:00Z' })
    const verified = store.recordRecoveryVerification({
      operationId: record.operationId,
      evidence: 'job-active-processes:0',
      decidedBy: { kind: 'user', id: 'local' },
      now: '2026-11-19T07:02:00Z',
    })
    expect(verified.verification.conclusion).toBe('undecidable')
    expect(verified.result).toMatchObject({ outcome: 'unknown', executionState: 'unknown' })
    expect(verified.result.recoveryRef?.verificationId).toBe(verified.verification.verificationId)
    expect(verified.result.supersedesResultId).toBeUndefined()
    const read = store.getOperation(record.operationId)
    expect(read.operation.lifecycle).toBe('result_unknown')
    expect(read.results).toHaveLength(1)
    expect(read.occupancy?.state).toBe('released')
    expect(store.openOccupancy('d04')).toBeUndefined()
    expect(store.listPendingOperations(['d04'])).toHaveLength(0)
  })

  it('only rechecks operations whose result is unknown', () => {
    const store = openStore()
    const { record } = store.createOperation({ projectId: 'd04', sessionId: 's1', requestId: 'req-00000009', entry: 'page' }, '2026-11-19T07:00:00Z')
    expect(() => store.recordRecoveryVerification({
      operationId: record.operationId, evidence: 'x', decidedBy: { kind: 'user', id: 'local' }, now: '2026-11-19T07:02:00Z',
    })).toThrow(/only result_unknown/u)
  })
})
