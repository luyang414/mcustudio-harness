import { describe, expect, it } from 'vitest'
import { buildRecordView, summarizeOperation, type McuOperationReadDto } from '../src/build-record-view.ts'

function read(overrides: {
  lifecycle?: McuOperationReadDto['operation']['lifecycle']
  result?: McuOperationReadDto['result']
  occupancy?: McuOperationReadDto['occupancy']
  recovery?: McuOperationReadDto['recovery']
  attempt?: McuOperationReadDto['attempt']
} = {}): McuOperationReadDto {
  return {
    operation: {
      operationId: 'op-12345678-aaaa-bbbb-cccc-dddddddddddd',
      projectId: 'proj-a',
      sessionId: 's1',
      requestId: 'req-abcdefgh',
      entry: 'page',
      lifecycle: overrides.lifecycle ?? 'running',
      createdAt: '2026-11-19T07:00:00Z',
      updatedAt: '2026-11-19T07:00:10Z',
      recordRevision: 3,
      buildConfigId: 'gcc-make',
      buildConfigRevision: 1,
      ...(overrides.occupancy === undefined ? {} : {}),
    },
    ...(overrides.result === undefined ? {} : { result: overrides.result }),
    results: overrides.result === undefined ? [] : [overrides.result],
    logs: [],
    nextAfterLogSeq: 0,
    hasMore: false,
    ...(overrides.occupancy === undefined ? {} : { occupancy: overrides.occupancy }),
    ...(overrides.recovery === undefined ? {} : { recovery: overrides.recovery }),
    ...(overrides.attempt === undefined ? {} : { attempt: overrides.attempt }),
  }
}

const succeededResult = {
  schemaVersion: '0.1',
  resultId: 'res-1',
  operationId: 'op-12345678-aaaa-bbbb-cccc-dddddddddddd',
  outcome: 'succeeded' as const,
  termination: 'completed' as const,
  executionState: 'started' as const,
  targetEffect: 'not_applicable' as const,
  steps: [],
  failureCode: null,
  artifacts: [{ artifactId: 'hex-1', role: 'hex' as const, sha256: 'a'.repeat(64), size: 5657 }],
  evidenceRefs: [{ evidenceId: 'ev-1', kind: 'log' as const, source: 'make', capturedAt: '2026-11-19T07:00:10Z', locator: 'build.log' }],
  releaseRef: null,
  finalizedAt: '2026-11-19T07:00:10Z',
}

describe('构建记录视图', () => {
  it('只有成功终态才提供可用 HEX 与产物', () => {
    const view = buildRecordView(read({ lifecycle: 'ended', result: succeededResult }))
    expect(view.hexAvailable).toBe(true)
    expect(view.artifacts).toHaveLength(1)
    expect(view.artifacts[0]?.label).toContain('HEX')
    expect(view.outcomeLabel).toBe('构建成功')
  })

  it('被新提交替代时显示替代提示且不提供操作', () => {
    const dto = read({ lifecycle: 'cancelled' })
    dto.operation.replacedBy = 'op-new-0000-0000-0000-000000000000'
    const view = buildRecordView(dto)
    expect(view.replacedBy).toBe('op-new-0000-0000-0000-000000000000')
    expect(view.notices.join('')).toContain('已被新提交替代')
    expect(view.canCancel).toBe(false)
    expect(view.canStop).toBe(false)
  })

  it('产物未确认时隐藏产物并给出提示', () => {
    const view = buildRecordView(read({
      lifecycle: 'ended',
      result: { ...succeededResult, outcome: 'unverified', failureCode: 'artifact_missing', artifacts: [] },
    }))
    expect(view.hexAvailable).toBe(false)
    expect(view.artifacts).toEqual([])
    expect(view.failureLabel).toBe('产物缺失或归属不明')
    expect(view.notices.join('')).toContain('产物未确认')
  })

  it('拒绝把“未确认”的产物当成可用 HEX', () => {
    const view = buildRecordView(read({
      lifecycle: 'ended',
      result: { ...succeededResult, outcome: 'unverified', failureCode: 'internal' },
    }))
    expect(view.hexAvailable).toBe(false)
  })

  it('运行中只允许停止，等待中只允许取消', () => {
    const running = buildRecordView(read({ lifecycle: 'running' }))
    expect(running.canCancel).toBe(false)
    expect(running.canStop).toBe(true)
    const waiting = buildRecordView(read({ lifecycle: 'waiting' }))
    expect(waiting.canCancel).toBe(true)
    expect(waiting.canStop).toBe(false)
    const ended = buildRecordView(read({ lifecycle: 'ended', result: succeededResult }))
    expect(ended.canCancel).toBe(false)
    expect(ended.canStop).toBe(false)
  })

  it('结果未知且仍占用时提供重新核对，已释放的历史项不再阻塞', () => {
    const pending = buildRecordView(read({
      lifecycle: 'result_unknown',
      occupancy: { occupancyId: 'occ-1', projectId: 'proj-a', operationId: 'op-1', state: 'release_pending', revision: 2 },
      recovery: { projection: { recoveryId: 'rec-1', revision: 1, operationId: 'op-1', projectedAt: '2026-11-19T07:01:00Z', reason: 'host_restart', evidenceRefs: [], occupancyDecision: 'keep' } },
    }))
    expect(pending.canRecheckRelease).toBe(true)
    expect(pending.release.state).toBe('release_pending')
    expect(pending.notices.join('')).toContain('结果未知')

    const released = buildRecordView(read({
      lifecycle: 'result_unknown',
      occupancy: { occupancyId: 'occ-1', projectId: 'proj-a', operationId: 'op-1', state: 'released', revision: 3, evidence: 'job-active-processes:0' },
      recovery: {
        projection: { recoveryId: 'rec-1', revision: 1, operationId: 'op-1', projectedAt: '2026-11-19T07:01:00Z', reason: 'host_restart', evidenceRefs: [], occupancyDecision: 'keep' },
        verification: { verificationId: 'ver-1', revision: 1, operationId: 'op-1', projectionRef: { recoveryId: 'rec-1', revision: 1 }, verifiedAt: '2026-11-19T07:02:00Z', conclusion: 'undecidable', evidenceRefs: [], decidedBy: { kind: 'user', id: 'local' } },
      },
    }))
    expect(released.canRecheckRelease).toBe(false)
    expect(released.release.state).toBe('released')
    expect(released.recovery?.conclusion).toBe('undecidable')
    expect(released.notices.join('')).toContain('释放已核实')
  })

  it('等待项显示配置与短编号，摘要带工程归属', () => {
    const view = buildRecordView(read({ lifecycle: 'waiting' }))
    expect(view.configLabel).toBe('gcc-make@1')
    expect(view.shortId).toBe('#12345678')
    const summary = summarizeOperation(read({ lifecycle: 'ended', result: succeededResult }))
    expect(summary).toMatchObject({ projectId: 'proj-a', hexAvailable: true, outcomeLabel: '构建成功' })
  })

  it('展示实际 ACL 隔离等级，部分生效时给出警告', () => {
    const pending = {
      plan: {
        planId: 'plan-1',
        executable: { path: 'C:/tools/make.exe', version: '3.81', size: 1, sha256: 'a'.repeat(64) },
        argv: ['-j1', 'all'],
        cwd: 'C:/work/A/EIDE',
        resources: { projectRoot: 'C:/work/A', writeScopes: ['C:/work/A'], outputScope: 'C:/work/A/.mcu-desktop/mcu/builds/op-1/output' },
        inputSnapshot: { coverage: { fileCount: 3, gaps: [] } },
      },
      planDigest: 'd'.repeat(64),
      assessment: { requiredConfirmation: 'standard' as const },
      facts: { enforcement: { level: 'acl-partial', reasons: ['integrity-label-denied'] } },
      createdAt: '2026-11-19T07:00:00Z',
    }
    const awaiting = buildRecordView({ ...read({ lifecycle: 'awaiting_confirmation' }), pending: pending as never })
    expect(awaiting.pendingPlan?.isolation).toEqual({ level: 'acl-partial', reasons: ['integrity-label-denied'] })
    expect(awaiting.isolation?.level).toBe('acl-partial')
    expect(awaiting.notices.join('')).toContain('ACL 仅部分生效')

    const finished = buildRecordView(read({
      lifecycle: 'ended',
      result: succeededResult,
      attempt: {
        runToken: 'run-1', dispatchSeq: 1, planDigest: 'd'.repeat(64), configDigest: 'c'.repeat(64),
        buildConfigId: 'gcc-make', buildConfigRevision: 1,
        facts: { enforcement: { level: 'acl', reasons: [] } },
      },
    }))
    expect(finished.isolation).toEqual({ level: 'acl', reasons: [] })
    expect(finished.notices.join('')).not.toContain('部分生效')
  })
  it('待确认记录带出实际命令与范围，并只在标准档提供确认', () => {
    const pending = {
      plan: {
        planId: 'plan-1',
        planDigest: 'd'.repeat(64),
        executable: { path: 'C:/tools/make.exe', version: '3.81', size: 1, sha256: 'a'.repeat(64) },
        argv: ['-j1', 'all'],
        cwd: 'C:/work/A/EIDE',
        resources: { projectRoot: 'C:/work/A', writeScopes: ['C:/work/A'], outputScope: 'C:/work/A/.mcu-desktop/mcu/builds/op-1/output' },
        inputSnapshot: { coverage: { fileCount: 463, gaps: [] } },
      },
      planDigest: 'd'.repeat(64),
      assessment: { requiredConfirmation: 'standard' as const },
      createdAt: '2026-11-19T07:00:00Z',
    }
    const view = buildRecordView({
      ...read({ lifecycle: 'awaiting_confirmation' }),
      pending: pending as never,
    })
    expect(view.canConfirm).toBe(true)
    expect(view.pendingPlan).toMatchObject({
      executable: 'C:/tools/make.exe',
      argv: ['-j1', 'all'],
      cwd: 'C:/work/A/EIDE',
      writeScopes: ['C:/work/A'],
      inputFileCount: 463,
      requiredConfirmation: 'standard',
    })
    const strong = buildRecordView({
      ...read({ lifecycle: 'awaiting_confirmation' }),
      pending: { ...pending, assessment: { requiredConfirmation: 'strong' } } as never,
    })
    expect(strong.canConfirm).toBe(false)
    expect(strong.pendingPlan?.requiredConfirmation).toBe('strong')
  })

  it('证据引用带来源与定位，但不带证据等级', () => {
    const view = buildRecordView(read({ lifecycle: 'ended', result: succeededResult }))
    expect(view.evidence[0]).toMatchObject({ source: 'make', locator: 'build.log' })
    expect(JSON.stringify(view.evidence)).not.toContain('grade')
  })
})
