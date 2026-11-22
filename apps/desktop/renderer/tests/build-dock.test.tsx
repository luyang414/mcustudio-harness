import type { BuildRecordView } from '@agent-desktop/desktop-protocol'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import {
  BuildRecordDetails, prepareSessionBuild, ProjectBuildHistory, readBuildDetail, readSessionBuildPage, requestBuildAction, SessionBuildView,
} from '../src/adapters/desktop-client/build-dock'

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

function desktopView(sessionId = 'session', workspaceId = 'workspace') {
  return { snapshot: { coding: { workspaceId, sessionId } } }
}

describe('session build history', () => {
  it('offers one build submission control while the first page loads', () => {
    const html = renderToStaticMarkup(<SessionBuildView sessionId="workspace:session" openDetails={() => {}} />)
    expect(html.match(/aria-label="构建"/gu)).toHaveLength(1)
    expect(html).toContain('读取构建记录…')
    expect(html).not.toContain('构建记录范围')
    expect(html).not.toContain('mcustudio.json')
  })

  it('renders the project history without a second build action', () => {
    const html = renderToStaticMarkup(<ProjectBuildHistory sessionId="workspace:session" openDetails={() => {}} />)
    expect(html).toContain('data-project-build-history')
    expect(html).not.toContain('aria-label="构建"')
  })

  it('uses the plain Host session ID and keeps the Host cursor across pages', async () => {
    const recent = record({ operationId: 'recent' })
    const older = record({ operationId: 'older' })
    const foreign = record({ operationId: 'foreign', sessionId: 'other' })
    const api = {
      getView: async () => desktopView(),
      listOperations: async (query: { sessionId?: string; limit?: number; cursor?: string }) => {
        expect(query.sessionId).toBe('session')
        expect(query.limit).toBe(20)
        if (query.cursor === undefined) return { records: [foreign, recent], nextCursor: 'next' }
        expect(query.cursor).toBe('next')
        return { records: [older] }
      },
      getOperation: async (): Promise<never> => { throw new Error('history renders summary records') },
    }
    await expect(readSessionBuildPage(api, 'workspace:session', true))
      .resolves.toMatchObject({ records: [recent], nextCursor: 'next' })
    await expect(readSessionBuildPage(api, 'workspace:session', true, 'next'))
      .resolves.toMatchObject({ records: [older] })
  })

  it('requests one same-session build for the dock and checks the detail identity', async () => {
    const latest = record()
    const api = {
      getView: async () => desktopView(),
      listOperations: async (query: unknown) => {
        expect(query).toEqual({ sessionId: 'session', limit: 1 })
        return { records: [latest] }
      },
      getOperation: async (query: unknown) => {
        expect(query).toEqual({ operationId: 'op-build', limit: 1 })
        return { view: latest }
      },
    }
    await expect(readSessionBuildPage(api, 'workspace:session', false)).resolves.toMatchObject({ latest })
    await expect(readSessionBuildPage({ ...api, getOperation: async () => ({ view: record({ operationId: 'wrong' }) }) },
      'workspace:session', false)).resolves.not.toHaveProperty('latest')
  })

  it('can read the project history without changing the current-session dock', async () => {
    const foreignSessionRecord = record({ sessionId: 'other' })
    const api = {
      getView: async () => desktopView(),
      listOperations: async (query: unknown) => {
        expect(query).toEqual({ limit: 20 })
        return { records: [foreignSessionRecord] }
      },
      getOperation: async (): Promise<never> => { throw new Error('history renders summary records') },
    }
    await expect(readSessionBuildPage(api, 'workspace:session', true, undefined, 'project'))
      .resolves.toMatchObject({ records: [foreignSessionRecord] })
  })

  it('discards a page that returns after the Host switches sessions', async () => {
    let sessionId = 'session'
    const api = {
      getView: async () => desktopView(sessionId),
      listOperations: async () => {
        sessionId = 'other'
        return { records: [record()] }
      },
      getOperation: async (): Promise<never> => { throw new Error('history renders summary records') },
    }
    await expect(readSessionBuildPage(api, 'workspace:session', true)).resolves.toBeUndefined()
  })
})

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
    const bridge = {
      confirmOperation: async (): Promise<never> => { throw new Error('unexpected confirmation') },
      buildAction: send,
      confirmRelease: send,
    }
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

describe('session build submission', () => {
  const requestId = 'req-12345678'
  const candidate = { id: 'candidate-42', entryPath: 'Makefile', target: 'all', toolchain: 'gcc' as const,
    displayName: 'Make', toolPath: 'D:/tools/make.exe', toolVersion: 'GNU Make 4' }

  it('passes the active Host session ID as a separate bridge argument', async () => {
    const api = {
      getView: async () => desktopView(),
      prepareBuild: vi.fn(async () => ({ status: 'ready' as const, candidate })),
      submitBuild: async (candidateId: string, receivedRequestId: string, expectedSessionId: string) => {
        expect(candidateId).toBe(candidate.id)
        expect(receivedRequestId).toBe(requestId)
        expect(expectedSessionId).toBe('session')
        return { operationId: 'submitted' }
      },
    }
    await expect(prepareSessionBuild(api, 'workspace:session', undefined, requestId, () => true))
      .resolves.toEqual({ status: 'submitted', operationId: 'submitted' })
    expect(api.prepareBuild).toHaveBeenCalledWith('session')
  })

  it('rejects a different active workspace or a detached submission control', async () => {
    const api = {
      getView: async () => desktopView(),
      prepareBuild: vi.fn(async () => ({ status: 'ready' as const, candidate })),
      submitBuild: async (): Promise<never> => { throw new Error('submission should not reach the bridge') },
    }
    await expect(prepareSessionBuild(api, 'other:session', undefined, requestId, () => true)).rejects.toThrow('当前会话已切换')
    await expect(prepareSessionBuild(api, 'workspace:session', undefined, requestId, () => false)).rejects.toThrow('当前会话已切换')
    expect(api.prepareBuild).not.toHaveBeenCalled()
  })

  it('returns candidate choices without submitting a build', async () => {
    const choices = { status: 'choose' as const, entries: [candidate] }
    const api = {
      getView: async () => desktopView(),
      prepareBuild: async () => choices,
      submitBuild: vi.fn(),
    }
    await expect(prepareSessionBuild(api, 'workspace:session', undefined, requestId, () => true)).resolves.toEqual(choices)
    expect(api.submitBuild).not.toHaveBeenCalled()
  })

  it('discards preparation when the active session changes before submission', async () => {
    let active = 'session'
    const api = {
      getView: async () => desktopView(active),
      prepareBuild: async () => {
        active = 'other'
        return { status: 'ready' as const, candidate }
      },
      submitBuild: vi.fn(),
    }
    await expect(prepareSessionBuild(api, 'workspace:session', undefined, requestId, () => true)).rejects.toThrow('当前会话已切换')
    expect(api.submitBuild).not.toHaveBeenCalled()
  })
})
