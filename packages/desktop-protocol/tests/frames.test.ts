import { describe, expect, it } from 'vitest'
import {
  MAX_PROMPT_CHARS,
  PROTOCOL_VERSION,
  frameBytes,
  parseHostFrame,
  parseHostParams,
  parseHostResult,
  parseMainFrame,
  parseProjectBuildSelection,
} from '@agent-desktop/desktop-protocol'
import { eventFrame, expectErr, expectOk, snapshotRecord } from './fixture.js'

const CALL_ID = 'call-1'
const INSTANCE = 'host-1'

function call(method: string, params?: unknown, overrides: Record<string, unknown> = {}) {
  return { t: 'call', hostInstanceId: INSTANCE, id: CALL_ID, method, params, ...overrides }
}

it('accepts only bounded build candidate IDs and known backends for desktop selection', () => {
  expect(expectOk(parseProjectBuildSelection({ candidateId: 'candidate-42' }))).toEqual({ candidateId: 'candidate-42' })
  expect(expectOk(parseProjectBuildSelection({ action: 'build', requestedBackend: 'keil' }))).toEqual({ action: 'build', requestedBackend: 'keil' })
  for (const input of [
    { candidateId: '../Makefile' }, { candidateId: null }, { candidateId: 'debug', action: 'build' },
    { action: 'build', requestedBackend: 'shell' }, { action: 'build', argv: ['all'] },
  ]) expect(parseProjectBuildSelection(input).ok).toBe(false)
})

describe('parseMainFrame', () => {
  it('preserves the toolchain in build history and accepts legacy records without it', () => {
    const legacy = { operationId: 'op-old', lifecycle: 'ended', hexAvailable: false }
    const keil = { ...legacy, operationId: 'op-keil', toolchain: 'keil-mdk', outcome: 'succeeded',
      diagnostics: { phase: 'build', logEvidenceId: 'ev-keil', errors: 0, warnings: 1, flashBytes: 13113, ramBytes: 1324 } }
    const make = { ...legacy, operationId: 'op-make', toolchain: 'gcc', outcome: 'succeeded', hexAvailable: true,
      artifacts: [{ artifactId: 'hex', label: 'HEX', sha256: '1'.repeat(64), size: 5657 }] }
    const cmake = { ...legacy, operationId: 'op-cmake', toolchain: 'cmake-gcc', outcome: 'partial_success',
      phases: [{ phase: 'configure', status: 'succeeded' }, { phase: 'build', status: 'failed' }],
      diagnostics: { phase: 'build', logEvidenceId: 'ev-log', first: { severity: 'error', message: 'compiler failure' } } }
    const iar = { ...legacy, operationId: 'op-iar', toolchain: 'iar-ewarm', outcome: 'failed' }
    const reply = { t: 'project-build-reply', hostInstanceId: INSTANCE, id: CALL_ID, records: [legacy, keil, make, cmake, iar] }
    expect(expectOk(parseMainFrame(reply))).toEqual(reply)
    expect(parseMainFrame({ ...reply, records: [{ ...make, hexAvailable: false }] }).ok).toBe(false)
    expect(parseMainFrame({ ...reply, records: [{ ...keil, toolchain: 'unknown' }] }).ok).toBe(false)
    expect(parseMainFrame({ ...reply, records: [{ ...keil, diagnostics: { ...keil.diagnostics, ramBytes: -1 } }] }).ok).toBe(false)
    expect(parseMainFrame({ ...reply, records: [{ ...cmake, phases: [cmake.phases[0], cmake.phases[0]] }] }).ok).toBe(false)
  })

  it('requires an explicit project knowledge revision and rejects extra change fields', () => {
    const context = { hostInstanceId: INSTANCE, workspaceId: 'workspace-1', sessionId: 'session-1' }
    const change = { expectedRevision: null, catalogKey: 'catalog-key', part: 'demo001' }
    expect(expectOk(parseHostParams('projectKnowledge', { context, change }))).toEqual({ context, change })
    expect(expectErr(parseHostParams('projectKnowledge', { context, change: { catalogKey: change.catalogKey, part: change.part } })).path)
      .toBe('params.change.expectedRevision')
    expect(expectErr(parseHostParams('projectKnowledge', { context, change: { ...change, expectedRevision: 0 } })).path)
      .toBe('params.change.expectedRevision')
    expect(expectErr(parseHostParams('projectKnowledge', { context, change: { ...change, base: { id: 'base:a' } } })).path)
      .toBe('params.change.base')
  })

  it('accepts a hello frame and keeps the handshake fields', () => {
    const frame = expectOk(
      parseMainFrame({
        t: 'hello',
        protocol: PROTOCOL_VERSION,
        hostInstanceId: INSTANCE,
        workspaceRoot: 'C:\\work\\mcu-blink',
        mode: 'task',
        sessionId: 'session-1',
      }),
    )
    expect(frame).toMatchObject({ t: 'hello', mode: 'task', sessionId: 'session-1' })
  })

  it('reports protocol-mismatch instead of bad-params', () => {
    const error = expectErr(
      parseMainFrame({
        t: 'hello',
        protocol: 2,
        hostInstanceId: INSTANCE,
        workspaceRoot: 'C:\\w',
        mode: 'task',
        sessionId: 'session-1',
      }),
    )
    expect(error.code).toBe('protocol-mismatch')
    expect(error.path).toBe('frame.protocol')
  })

  it('rejects a hello frame without a workspace root', () => {
    const error = expectErr(
      parseMainFrame({
        t: 'hello',
        protocol: PROTOCOL_VERSION,
        hostInstanceId: INSTANCE,
        mode: 'task',
        sessionId: 'session-1',
      }),
    )
    expect(error.path).toBe('frame.workspaceRoot')
    expect(error.message).toBe('required')
  })

  it('accepts a prompt call and returns typed params', () => {
    const frame = expectOk(parseMainFrame(call('prompt', { text: '改一下延时' })))
    expect(frame).toMatchObject({ t: 'call', method: 'prompt' })
    if (frame.t !== 'call') throw new Error('unreachable')
    expect(frame.params).toEqual({ text: '改一下延时' })
  })

  it('rejects a prompt longer than the limit', () => {
    const error = expectErr(parseMainFrame(call('prompt', { text: 'a'.repeat(MAX_PROMPT_CHARS + 1) })))
    expect(error.code).toBe('bad-params')
    expect(error.path).toBe('params.text')
  })

  it('rejects a blank prompt', () => {
    expect(expectErr(parseMainFrame(call('prompt', { text: '   ' }))).path).toBe('params.text')
  })

  it('rejects an unknown method', () => {
    const error = expectErr(parseMainFrame(call('restart')))
    expect(error.path).toBe('frame.method')
    expect(error.message).toContain('expected one of')
  })

  it('requires approval identity on decide', () => {
    const error = expectErr(parseMainFrame(call('decide', { runId: 'run-1', decision: 'approved' })))
    expect(error.path).toBe('params.approvalId')
  })

  it('rejects params on a no-arg method', () => {
    expect(expectErr(parseMainFrame(call('snapshot', {}))).path).toBe('params')
  })

  it('rejects a non-string call id', () => {
    const error = expectErr(parseMainFrame(call('abort', { runId: 'run-1' }, { id: 7 })))
    expect(error.path).toBe('frame.id')
  })

  it('rejects unknown frame types and non-object values', () => {
    expect(expectErr(parseMainFrame({ t: 'bye' })).path).toBe('frame.t')
    expect(expectErr(parseMainFrame(null)).path).toBe('frame')
    expect(expectErr(parseMainFrame([])).path).toBe('frame')
  })
})

describe('parseHostFrame', () => {
  it('accepts a ready frame', () => {
    const frame = expectOk(
      parseHostFrame({ t: 'ready', protocol: PROTOCOL_VERSION, hostInstanceId: INSTANCE, pid: 4242, hostVersion: '0.0.0' }),
    )
    expect(frame).toMatchObject({ t: 'ready', pid: 4242 })
  })

  it('rejects a non-positive pid and a mismatched protocol', () => {
    expect(
      expectErr(
        parseHostFrame({ t: 'ready', protocol: PROTOCOL_VERSION, hostInstanceId: INSTANCE, pid: 0, hostVersion: 'x' }),
      ).path,
    ).toBe('frame.pid')
    expect(
      expectErr(
        parseHostFrame({ t: 'ready', protocol: 2, hostInstanceId: INSTANCE, pid: 1, hostVersion: 'x' }),
      ).code,
    ).toBe('protocol-mismatch')
  })

  it('accepts ok and error results', () => {
    expect(
      expectOk(parseHostFrame({ t: 'result', hostInstanceId: INSTANCE, id: CALL_ID, ok: true, value: 1 })),
    ).toMatchObject({ ok: true, value: 1 })
    const failure = expectOk(
      parseHostFrame({
        t: 'result',
        hostInstanceId: INSTANCE,
        id: CALL_ID,
        ok: false,
        error: { code: 'busy', message: 'run in progress' },
      }),
    )
    expect(failure).toMatchObject({ ok: false, error: { code: 'busy' } })
  })

  it('requires value on ok results and a known code on failures', () => {
    expect(
      expectErr(parseHostFrame({ t: 'result', hostInstanceId: INSTANCE, id: CALL_ID, ok: true })).path,
    ).toBe('frame.value')
    expect(
      expectErr(
        parseHostFrame({
          t: 'result',
          hostInstanceId: INSTANCE,
          id: CALL_ID,
          ok: false,
          error: { code: 'exploded', message: 'x' },
        }),
      ).path,
    ).toBe('frame.error.code')
  })

  it('accepts an event frame with a valid snapshot', () => {
    const frame = expectOk(parseHostFrame(eventFrame(0)))
    expect(frame).toMatchObject({ t: 'event', seq: 0 })
  })

  it('rejects negative or fractional seq', () => {
    expect(expectErr(parseHostFrame(eventFrame(-1))).path).toBe('frame.seq')
    expect(expectErr(parseHostFrame(eventFrame(1.5))).path).toBe('frame.seq')
  })

  it('rejects a broken snapshot inside an event', () => {
    const frame = eventFrame(3)
    frame['snapshot'] = { ...snapshotRecord(), runState: undefined }
    expect(expectErr(parseHostFrame(frame)).path).toBe('frame.snapshot.runState')
  })
})

describe('parseHostParams', () => {
  it('accepts and bounds a configured model context window', () => {
    expect(expectOk(parseHostParams('configureModel', { providerId: 'command-go', modelId: 'deepseek/deepseek-v4.1-flash',
      api: 'openai-completions', contextWindow: 1_000_000 }))).toMatchObject({ contextWindow: 1_000_000 })
    expect(expectErr(parseHostParams('configureModel', { providerId: 'command-go', modelId: 'deepseek/deepseek-v4.1-flash',
      api: 'openai-completions', contextWindow: 1 })).path).toBe('params.contextWindow')
  })

  it('returns typed params per method', () => {
    expect(expectOk(parseHostParams('switchMode', { mode: 'chat' }))).toEqual({ mode: 'chat' })
    expect(expectOk(parseHostParams('buildLog', { runId: 'run-1', executionId: 'call-9' }))).toEqual({
      runId: 'run-1',
      executionId: 'call-9',
    })
    expect(expectOk(parseHostParams('human', { runId: 'run-1', decision: 'rejected' }))).toEqual({
      runId: 'run-1',
      decision: 'rejected',
    })
  })

  it('rejects a human decision that belongs to approval', () => {
    expect(expectErr(parseHostParams('human', { runId: 'run-1', decision: 'denied' })).path).toBe(
      'params.decision',
    )
  })
})

describe('parseHostResult', () => {
  it('保留队列操作失败码供 renderer 感知', () => {
    expect(expectOk(parseHostResult('codingAction', {
      sessionId: 'session-1',
      queueError: 'session/queue-item-not-found',
    }))).toEqual({ sessionId: 'session-1', queueError: 'session/queue-item-not-found' })
    expect(expectErr(parseHostResult('codingAction', {
      sessionId: 'session-1',
      queueError: 'session/unknown',
    })).path).toBe('result.queueError')
  })

  it('preserves per-file revert outcomes and host refusal codes in coding actions', () => {
    expect(expectOk(parseHostResult('codingAction', {
      sessionId: 'session-1', revertChanges: { reverted: ['src/a.ts'], conflicts: ['src/b.ts'] },
    }))).toEqual({ sessionId: 'session-1', revertChanges: { reverted: ['src/a.ts'], conflicts: ['src/b.ts'] } })
    expect(expectOk(parseHostResult('codingAction', {
      sessionId: 'session-1', revertChanges: { reverted: [], conflicts: ['src/a.ts'], code: 'changes/revision-stale' },
    }))).toEqual({ sessionId: 'session-1', revertChanges: { reverted: [], conflicts: ['src/a.ts'], code: 'changes/revision-stale' } })
    expect(expectErr(parseHostResult('codingAction', {
      sessionId: 'session-1', revertChanges: { reverted: [], conflicts: [], code: 'unknown' },
    })).path).toBe('result.revertChanges.code')
  })

  it('parses provider catalog results without forwarding unexpected credentials', () => {
    const result = expectOk(parseHostResult('providers', {
      op: 'modelCatalog',
      models: [{
        providerId: 'local', providerName: 'Local', modelId: 'test-model', modelName: 'Test model',
        reasoningEfforts: ['low'], apiKey: 'must-not-cross-the-protocol',
        defaults: { name: 'Original', contextWindow: 100_000, maxTokens: 4096, vision: false, reasoning: { low: 'api-low' }, apiKey: 'must-not-cross-the-protocol' },
      }],
    }))
    expect(result).toEqual({ op: 'modelCatalog', models: [{
      providerId: 'local', providerName: 'Local', modelId: 'test-model', modelName: 'Test model', reasoningEfforts: ['low'],
      defaults: { name: 'Original', contextWindow: 100_000, maxTokens: 4096, vision: false, reasoning: { low: 'api-low' } },
    }] })
    expect(JSON.stringify(result)).not.toContain('must-not-cross-the-protocol')
    expect(parseHostResult('providers', { op: 'modelCatalog', models: [{ providerId: 'local' }] }).ok).toBe(false)
  })

  it('accepts a snapshot result and its seq', () => {
    const value = expectOk(parseHostResult('snapshot', { seq: 7, snapshot: snapshotRecord() }))
    expect(value.seq).toBe(7)
    expect(Array.isArray(value.snapshot.pending)).toBe(true)
  })

  it('accepts a prompt result only when accepted is true', () => {
    expect(expectOk(parseHostResult('prompt', { accepted: true, runId: 'run-1' }))).toEqual({
      accepted: true,
      runId: 'run-1',
    })
    expect(expectErr(parseHostResult('prompt', { accepted: false, runId: 'run-1' })).path).toBe(
      'result.accepted',
    )
  })

  it('accepts booleans for decision methods', () => {
    expect(expectOk(parseHostResult('decide', true))).toBe(true)
    expect(expectErr(parseHostResult('decide', 'yes')).path).toBe('result')
  })

  it('accepts the active task list', () => {
    const tasks = expectOk(
      parseHostResult('activeTasks', [
        { sessionId: 'session-1', runId: 'run-1', state: 'awaiting_approval' },
      ]),
    )
    expect(tasks).toHaveLength(1)
  })

  it('rejects a build log over the byte limit', () => {
    const error = expectErr(
      parseHostResult('buildLog', {
        stdout: 'a'.repeat(64 * 1024),
        stderr: 'b'.repeat(1),
        truncated: false,
      }),
    )
    expect(error.code).toBe('bad-params')
    expect(error.path).toBe('result')
  })

  it('rejects a shutdown result without disposed', () => {
    expect(expectErr(parseHostResult('shutdown', { disposed: false })).path).toBe('result.disposed')
  })
})

describe('frameBytes', () => {
  it('measures the JSON encoding', () => {
    expect(frameBytes({ a: 1 })).toBe(7)
    expect(frameBytes(undefined)).toBe(Number.POSITIVE_INFINITY)
  })

  it('returns infinity for cyclic values', () => {
    const cyclic: Record<string, unknown> = {}
    cyclic['self'] = cyclic
    expect(frameBytes(cyclic)).toBe(Number.POSITIVE_INFINITY)
  })
})
