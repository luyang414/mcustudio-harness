import { describe, expect, it } from 'vitest'
import {
  MAX_PROMPT_CHARS,
  PROTOCOL_VERSION,
  frameBytes,
  parseHostFrame,
  parseHostParams,
  parseHostResult,
  parseMainFrame,
} from '@mcustudio/desktop-protocol'
import { eventFrame, expectErr, expectOk, snapshotRecord } from './fixture.js'

const CALL_ID = 'call-1'
const INSTANCE = 'host-1'

function call(method: string, params?: unknown, overrides: Record<string, unknown> = {}) {
  return { t: 'call', hostInstanceId: INSTANCE, id: CALL_ID, method, params, ...overrides }
}

describe('parseMainFrame', () => {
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

  it('retains and validates the optional request to prepare a new Coding startup session', () => {
    const hello = { t: 'hello', protocol: PROTOCOL_VERSION, hostInstanceId: INSTANCE,
      workspaceRoot: 'C:\\w', mode: 'coding', sessionId: 'fresh' }
    expect(expectOk(parseMainFrame({ ...hello, createInitialSession: true }))).toMatchObject({ createInitialSession: true })
    expect(expectErr(parseMainFrame({ ...hello, createInitialSession: 'true' })).path).toBe('frame.createInitialSession')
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

  it('parses a saved session board receipt for the active Coding context', () => {
    const context = { hostInstanceId: 'host-1', workspaceId: 'workspace-1', sessionId: 'session-1' }
    const saved = { context, previewId: 'preview-1', proposalId: '4aa725b6-f3a4-417f-a72c-c6fa5e127706',
      name: 'START', revision: 'V2', componentRef: 'U18' }
    expect(expectOk(parseHostParams('codingBoardBindingSaved', saved))).toEqual(saved)
    const { proposalId: _proposalId, ...previewOnly } = saved
    expect(expectOk(parseHostParams('codingBoardBindingSaved', previewOnly))).toEqual(previewOnly)
    expect(expectErr(parseHostParams('codingBoardBindingSaved', { ...saved, previewId: '' })).path).toBe('params.previewId')
    expect(expectErr(parseHostParams('codingBoardBindingSaved', { ...saved, name: ' ' })).path).toBe('params.name')
    expect(expectErr(parseHostParams('codingBoardBindingSaved', { ...saved, context: { ...context, sessionId: '' } })).path)
      .toBe('params.context.sessionId')
  })
})

describe('parseHostResult', () => {
  it('parses the session board save acknowledgement', () => {
    expect(expectOk(parseHostResult('codingBoardBindingSaved', { retired: true }))).toEqual({ retired: true })
    expect(expectErr(parseHostResult('codingBoardBindingSaved', { retired: 'yes' })).path).toBe('result.retired')
  })

  it('保留队列操作失败码供 renderer 感知', () => {
    expect(expectOk(parseHostResult('codingAction', {
      sessionId: 'session-1',
      queueError: 'session/queue-item-not-found',
    }))).toEqual({ sessionId: 'session-1', queueError: 'session/queue-item-not-found' })
    expect(expectErr(parseHostResult('codingAction', {
      sessionId: 'session-1',
      queueError: 'session/unknown',
    })).path).toBe('result.queueError')
    expect(expectOk(parseHostResult('codingAction', {
      sessionId: 'session-1', compact: 'already-compacted',
    }))).toEqual({ sessionId: 'session-1', compact: 'already-compacted' })
    expect(expectErr(parseHostResult('codingAction', {
      sessionId: 'session-1', compact: 'unknown',
    })).path).toBe('result.compact')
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

  it('round-trips custom endpoint model metadata through provider frames', () => {
    const model = {
      id: 'auto/glm-5.3', name: 'GLM-5.3', contextWindow: 1000000, maxTokens: 64000,
      reasoning: true, reasoningEfforts: ['low', 'high', 'max'], vision: true,
    }
    const probe = expectOk(parseHostResult('providers', {
      op: 'probeEndpoint', result: { ok: true, models: [{ ...model, apiKey: 'must-not-cross-the-protocol' }] },
    }))
    expect(probe).toEqual({ op: 'probeEndpoint', result: { ok: true, models: [model] } })
    expect(JSON.stringify(probe)).not.toContain('must-not-cross-the-protocol')

    const saved = expectOk(parseHostParams('providers', {
      op: 'saveEndpoint', endpoint: { name: 'Magpie', baseUrl: 'http://127.0.0.1:3425/v1', models: [model] },
    }))
    expect(saved).toEqual({ op: 'saveEndpoint', endpoint: { name: 'Magpie', baseUrl: 'http://127.0.0.1:3425/v1', models: [model] } })
  })

  it('parses refreshModelCatalog requests and results', () => {
    expect(expectOk(parseHostParams('providers', { op: 'refreshModelCatalog' }))).toEqual({ op: 'refreshModelCatalog' })
    expect(expectOk(parseHostParams('providers', { op: 'refreshModelCatalog', providerId: 'opencode-go' }))).toEqual({
      op: 'refreshModelCatalog', providerId: 'opencode-go',
    })
    expect(expectOk(parseHostResult('providers', {
      op: 'refreshModelCatalog',
      models: [{
        providerId: 'opencode-go', providerName: 'OpenCode Go', modelId: 'deepseek-v4.1-flash', modelName: 'DeepSeek V4.1 Flash',
        reasoningEfforts: ['low', 'high'],
      }],
      aborted: false,
      failedProviders: ['broken-provider'],
      apiKey: 'must-not-cross-the-protocol',
    }))).toEqual({
      op: 'refreshModelCatalog',
      models: [{
        providerId: 'opencode-go', providerName: 'OpenCode Go', modelId: 'deepseek-v4.1-flash', modelName: 'DeepSeek V4.1 Flash',
        reasoningEfforts: ['low', 'high'],
      }],
      aborted: false,
      failedProviders: ['broken-provider'],
    })
    expect(parseHostResult('providers', { op: 'refreshModelCatalog', models: [], aborted: 'no', failedProviders: [] }).ok).toBe(false)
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
