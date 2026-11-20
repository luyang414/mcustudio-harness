import { describe, expect, it } from 'vitest'
import { MAX_TEXT_CHARS, parseSnapshot } from '@agent-desktop/desktop-protocol'
import { expectErr, expectOk, snapshotRecord } from './fixture.js'

describe('parseSnapshot', () => {
  it('保留实际命令时限并拒绝无效审批时限', () => {
    const record = snapshotRecord()
    const pending = record['pending'] as Record<string, unknown>[]
    pending[0]!['timeoutMs'] = 120000
    expect(expectOk(parseSnapshot(record)).pending[0]?.timeoutMs).toBe(120000)
    pending[0]!['timeoutMs'] = 86_400_000
    expect(expectOk(parseSnapshot(record)).pending[0]?.timeoutMs).toBe(86_400_000)
    for (const timeoutMs of [0, 1.5, 86_400_001]) {
      pending[0]!['timeoutMs'] = timeoutMs
      expect(expectErr(parseSnapshot(record)).path).toBe('snapshot.pending[0].timeoutMs')
    }
  })
  it('accepts the fixture and keeps approval identity per run', () => {
    const snapshot = expectOk(parseSnapshot(snapshotRecord()))
    expect(snapshot.runState).toBe('awaiting_approval')
    expect(snapshot.pending[0]?.runId).toBe('run-1')
    expect(snapshot.pending[0]?.command).toBeNull()
    expect(snapshot.build).toMatchObject({ status: 'running', command: 'node' })
  })

  it('accepts a snapshot without optional sections', () => {
    const record = snapshotRecord()
    delete record['build']
    const snapshot = expectOk(parseSnapshot(record))
    expect(snapshot.build).toBeUndefined()
    expect(snapshot.verification).toBeUndefined()
    expect(snapshot.transcript[0]?.role).toBe('user')
  })

  it('requires runId on pending approvals', () => {
    const record = snapshotRecord()
    const pending = record['pending'] as Record<string, unknown>[]
    delete pending[0]?.['runId']
    const error = expectErr(parseSnapshot(record))
    expect(error.path).toBe('snapshot.pending[0].runId')
  })

  it('rejects unknown run states', () => {
    const record = snapshotRecord()
    record['runState'] = 'paused'
    expect(expectErr(parseSnapshot(record)).path).toBe('snapshot.runState')
  })

  it('rejects a missing command field instead of treating it as null', () => {
    const record = snapshotRecord()
    const pending = record['pending'] as Record<string, unknown>[]
    delete pending[0]?.['command']
    expect(expectErr(parseSnapshot(record)).path).toBe('snapshot.pending[0].command')
  })

  it('rejects an enforcement level outside the known set', () => {
    const record = snapshotRecord()
    record['enforcement'] = { mode: 'workspace-write', level: 'sandboxed', reasons: [] }
    expect(expectErr(parseSnapshot(record)).path).toBe('snapshot.enforcement.level')
  })

  it('rejects a session without mode', () => {
    const record = snapshotRecord()
    record['session'] = { status: 'ready' }
    expect(expectErr(parseSnapshot(record)).path).toBe('snapshot.session.mode')
  })

  it('rejects unknown transcript roles', () => {
    const record = snapshotRecord()
    record['transcript'] = [{ role: 'system', text: 'x' }]
    expect(expectErr(parseSnapshot(record)).path).toBe('snapshot.transcript[0].role')
  })

  it('validates verification verdicts', () => {
    const record = snapshotRecord()
    record['verification'] = {
      verdict: 'unknown',
      retryable: true,
      unmetItems: ['build'],
      repairConditions: [],
      evaluatedAt: 1,
    }
    expect(expectErr(parseSnapshot(record)).path).toBe('snapshot.verification.verdict')
  })

  it('validates build status and reason shape', () => {
    const record = snapshotRecord()
    record['build'] = { runId: 'run-1', status: 'skipped', command: 'node', args: [] }
    expect(expectErr(parseSnapshot(record)).path).toBe('snapshot.build.status')

    record['build'] = {
      runId: 'run-1',
      status: 'unavailable',
      command: 'node',
      args: ['build.mjs'],
      reason: { code: 'command-not-found', message: 'node is not in the trusted PATH' },
    }
    const snapshot = expectOk(parseSnapshot(record))
    expect(snapshot.build?.reason?.code).toBe('command-not-found')
  })

  it('rejects an oversized diff', () => {
    const record = snapshotRecord()
    const pending = record['pending'] as Record<string, unknown>[]
    pending[0] = { ...pending[0], diff: 'a'.repeat(MAX_TEXT_CHARS + 1) }
    expect(expectErr(parseSnapshot(record)).path).toBe('snapshot.pending[0].diff')
  })

  it('rejects a human verification without runId', () => {
    const record = snapshotRecord()
    record['humanVerification'] = {}
    expect(expectErr(parseSnapshot(record)).path).toBe('snapshot.humanVerification.runId')
  })

  it('accepts and validates the complete todo list on the coding view', () => {
    const record = snapshotRecord()
    record['coding'] = {
      workspaceRoot: 'C:/work', workspaceId: 'ws', sessionId: 'session', permissionMode: 'workspace-write',
      toolCalls: [], messages: [], todos: [
        { content: 'inspect', status: 'completed' },
        { content: 'edit', status: 'in_progress' },
      ],
    }
    expect(expectOk(parseSnapshot(record)).coding?.todos).toEqual([
      { content: 'inspect', status: 'completed' },
      { content: 'edit', status: 'in_progress' },
    ])
    ;(record['coding'] as Record<string, unknown>)['todos'] = [
      { content: 'same', status: 'pending' }, { content: 'same', status: 'completed' },
    ]
    expect(expectErr(parseSnapshot(record)).path).toBe('snapshot.coding.todos')
  })

  it('rejects non-plain objects', () => {
    class Snapshot {
      connected = true
    }
    expect(expectErr(parseSnapshot(new Snapshot())).path).toBe('snapshot')
  })
})
