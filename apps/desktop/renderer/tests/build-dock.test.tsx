import type { BuildRecordView } from '@agent-desktop/desktop-protocol'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { BuildRecordDetails, readBuildDetail, requestBuildAction } from '../src/adapters/desktop-client/build-dock'

function record(overrides: Partial<BuildRecordView> = {}): BuildRecordView {
  return {
    operationId: 'op-build', shortId: '#1', projectId: 'project', sessionId: 'session', requestId: 'request',
    configLabel: 'gcc@1', lifecycle: 'result_unknown', lifecycleLabel: '结果未知', outcome: 'unknown',
    outcomeLabel: '结果未知', failureCode: null, recordRevision: 1, createdAt: '', updatedAt: '', hexAvailable: false,
    artifacts: [], evidence: [], notices: [], logs: [], nextAfterLogSeq: 0, hasMoreLogs: false,
    release: { state: 'release_pending' }, canCancel: false, canStop: false, canConfirm: false,
    canRecheckRelease: true,
    ...overrides,
  }
}

function render(recordView: BuildRecordView): string {
  return renderToStaticMarkup(<BuildRecordDetails view={recordView} busy={false} onAction={() => {}} />)
}

describe('session build details', () => {
  it('shows release evidence separately while the build result stays unknown', () => {
    expect(render(record())).toContain('重新核对释放')
    const released = render(record({ release: { state: 'released', evidence: 'job-empty' }, canRecheckRelease: false }))
    expect(released).toContain('已核实释放')
    expect(released).toContain('job-empty')
    expect(released).toContain('结果未知')
    expect(released).toContain('暂无已确认产物')
    expect(released).not.toContain('重新核对释放')
  })

  it('shows only controls authorized for the record state and offers the next log page', () => {
    const waiting = render(record({ lifecycle: 'awaiting_confirmation', canCancel: true, canRecheckRelease: false }))
    expect(waiting).toContain('取消构建')
    expect(waiting).not.toContain('停止构建')
    const running = render(record({ lifecycle: 'running', canStop: true, canRecheckRelease: false, hasMoreLogs: true }))
    expect(running).toContain('停止构建')
    expect(running).toContain('加载更多日志')
    expect(running).not.toContain('取消构建')
  })

  it('reads the next log cursor on the same record and preserves earlier lines', async () => {
    const first = { seq: 1, text: 'started', createdAt: '' }
    const second = { seq: 2, text: 'stopped', createdAt: '' }
    const current = record({ logs: [first], nextAfterLogSeq: 1, hasMoreLogs: true })
    const result = await readBuildDetail(async (query) => {
      expect(query).toEqual({ operationId: 'op-build', afterLogSeq: 1 })
      return { view: record({ logs: [second], nextAfterLogSeq: 2, release: { state: 'released' } }) }
    }, 'session', 'op-build', current)
    expect(result.logs).toEqual([first, second])
    expect(result.nextAfterLogSeq).toBe(2)
    expect(result.release.state).toBe('released')
    expect(result.outcome).toBe('unknown')
  })

  it('rejects a detail returned for a different session', async () => {
    await expect(readBuildDetail(async () => ({ view: record({ sessionId: 'other' }) }), 'session', 'op-build'))
      .rejects.toThrow('操作不属于当前会话')
  })

  it('sends the displayed record ID for each enabled bridge action', async () => {
    const requests: unknown[] = []
    const send = async (input: unknown): Promise<void> => { requests.push(input) }
    const bridge = { confirmOperation: send, buildAction: send, confirmRelease: send }
    await requestBuildAction(bridge, record({ canCancel: true }), 'cancel')
    await requestBuildAction(bridge, record({ canStop: true }), 'stop')
    await requestBuildAction(bridge, record(), 'recheck')
    await requestBuildAction(bridge, record({ canStop: false }), 'stop')
    expect(requests).toEqual([
      { operationId: 'op-build', action: 'cancel' },
      { operationId: 'op-build', action: 'stop' },
      { operationId: 'op-build' },
    ])
  })

  it('keeps unconfirmed HEX out of details even if the response supplies a fingerprint', () => {
    const artifact = { artifactId: 'hex', label: 'HEX', size: 12, sha256: 'c1a5' }
    const unconfirmed = record({ outcome: 'unverified', outcomeLabel: '产物未确认', artifacts: [artifact] })
    expect(render(unconfirmed)).toContain('产物未确认')
    expect(render(unconfirmed)).not.toContain(artifact.sha256)
    const confirmed = record({ lifecycle: 'ended', outcome: 'succeeded', artifacts: [artifact], hexAvailable: true })
    expect(render(confirmed)).toContain(artifact.sha256)
  })
})
