import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { OperationStore } from '../src/store.ts'
import { assembleBuildResult } from '../src/contract/result.ts'
import { assessBuildPlan } from '../src/contract/plan.ts'
import { GOLDEN_BUILD_PLAN } from './fixtures/build-plan.ts'

const roots: string[] = []

function openStore(): OperationStore {
  const root = mkdtempSync(join(tmpdir(), 'mcu-pending-operations-'))
  roots.push(root)
  return OperationStore.open(join(root, 'operations.sqlite'))
}

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
})

function planFor(operationId: string) {
  return { ...GOLDEN_BUILD_PLAN, operationId }
}

function dispatch(store: OperationStore, operationId: string, runToken: string): void {
  const assessment = assessBuildPlan(planFor(operationId), '2026-11-19T07:00:05Z')
  store.beginDispatch({
    operationId,
    plan: planFor(operationId),
    planDigest: 'f'.repeat(64),
    assessment: assessment.assessment,
    runToken,
    now: '2026-11-19T07:00:10Z',
  })
}

function finishSucceeded(store: OperationStore, operationId: string): void {
  const result = assembleBuildResult({
    operationId,
    disposition: 'succeeded',
    termination: 'completed',
    executionState: 'started',
    targetEffect: 'not_applicable',
    planSteps: planFor(operationId).steps,
    steps: [
      { stepId: 'b1', required: true, status: 'succeeded', evidenceRefs: [] },
      { stepId: 'b2', required: true, status: 'succeeded', evidenceRefs: [] },
    ],
    startedAt: '2026-11-19T07:00:11Z',
    finalizedAt: '2026-11-19T07:00:20Z',
    processExit: { exitCode: 0 },
    releaseRef: null,
  })
  store.settleOperation({ operationId, lifecycle: 'ended', result, release: 'release', evidence: 'job-active-processes:0' })
}

describe('未完成操作清单', () => {
  it('列出等待、运行中与释放未知，排除已成功结束的操作', () => {
    const store = openStore()
    try {
      const waiting = store.createOperation({ projectId: 'project-a', sessionId: 'sa', requestId: 'req-waiting', entry: 'page' }, '2026-11-19T07:00:00Z').record
      const running = store.createOperation({ projectId: 'project-b', sessionId: 'sb', requestId: 'req-running', entry: 'page' }, '2026-11-19T07:00:01Z').record
      dispatch(store, running.operationId, 'run-a')
      const success = store.createOperation({ projectId: 'project-c', sessionId: 'sc', requestId: 'req-success', entry: 'page' }, '2026-11-19T07:00:02Z').record
      dispatch(store, success.operationId, 'run-b')
      finishSucceeded(store, success.operationId)
      const unknown = store.createOperation({ projectId: 'project-d', sessionId: 'sd', requestId: 'req-unknown', entry: 'page' }, '2026-11-19T07:00:03Z').record
      dispatch(store, unknown.operationId, 'run-c')
      store.settleUnknown(unknown.operationId, { reason: 'host lost', now: '2026-11-19T07:01:00Z' })

      const pending = store.listPendingOperations(undefined).map(record => record.operationId)
      expect(pending).toContain(waiting.operationId)
      expect(pending).toContain(running.operationId)
      expect(pending).toContain(unknown.operationId)
      expect(pending).not.toContain(success.operationId)
    } finally {
      store.close()
    }
  })

  it('按工程过滤；空工程清单返回空而不是全部', () => {
    const store = openStore()
    try {
      store.createOperation({ projectId: 'project-a', sessionId: 'sa', requestId: 'req-aaa', entry: 'page' }, '2026-11-19T07:00:00Z')
      store.createOperation({ projectId: 'project-b', sessionId: 'sb', requestId: 'req-bbb', entry: 'page' }, '2026-11-19T07:00:01Z')
      expect(store.listPendingOperations(['project-a'])).toHaveLength(1)
      expect(store.listPendingOperations(['project-a', 'project-b'])).toHaveLength(2)
      expect(store.listPendingOperations([])).toEqual([])
    } finally {
      store.close()
    }
  })

  it('已释放的历史未知项不进入清单，也不会挤掉更早的待核对项', () => {
    const store = openStore()
    try {
      // 一条更早的、没有释放证据的 unknown：应当被拦住。
      const oldest = store.createOperation({ projectId: 'project-old', sessionId: 's', requestId: 'req-oldest', entry: 'page' }, '2026-11-19T06:00:00Z').record
      dispatch(store, oldest.operationId, 'run-old')
      store.settleUnknown(oldest.operationId, { reason: 'host lost', now: '2026-11-19T06:01:00Z' })

      // 200 条较新的 unknown，全部登记释放证据后不应占满默认分页。
      for (let index = 0; index < 200; index += 1) {
        const record = store.createOperation({
          projectId: `project-${index}`, sessionId: 's', requestId: `req-new-${index}`, entry: 'page',
        }, `2026-11-19T07:00:${String(index % 60).padStart(2, '0')}Z`).record
        dispatch(store, record.operationId, `run-${index}`)
        store.settleUnknown(record.operationId, { reason: 'host lost', now: '2026-11-19T07:05:00Z' })
        store.recordRecoveryVerification({
          operationId: record.operationId,
          evidence: 'job-active-processes:0',
          decidedBy: { kind: 'user', id: 'local' },
          now: '2026-11-19T07:06:00Z',
        })
      }
      const stillPending = store.listPendingOperations(undefined)
      expect(stillPending.map(record => record.operationId)).toEqual([oldest.operationId])
    } finally {
      store.close()
    }
  })

  it('拒绝越界的条数与工程数量', () => {
    const store = openStore()
    try {
      expect(() => store.listPendingOperations(undefined, 0)).toThrow(/limit/)
      expect(() => store.listPendingOperations(undefined, 501)).toThrow(/limit/)
      expect(() => store.listPendingOperations(Array.from({ length: 101 }, (_, index) => `p${index}`))).toThrow(/too many/)
    } finally {
      store.close()
    }
  })
})
