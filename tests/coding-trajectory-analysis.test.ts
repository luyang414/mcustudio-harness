import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { zstdCompressSync } from 'node:zlib'
import { afterEach, expect, it } from 'vitest'
import { createEventBridge, ModelEventTracker, type BridgeContext } from '../packages/runtime-pi/src/events.ts'
import { ApprovalLedger } from '../packages/runtime-pi/src/tools.ts'
import { descriptor, fakeEvent, gate } from '../packages/runtime-pi/tests/helpers.ts'
import { analyzeTrajectory, compareSummaries, conditionsFrom, parseArgs } from '../scripts/analyze-coding-trajectory.ts'

const roots: string[] = []
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }) })

function tempFile(name: string, lines: readonly unknown[]): string {
  const root = roots[0] ?? (() => { const next = mkdtempSync(join(tmpdir(), 'trajectory-test-')); roots.push(next); return next })()
  const path = join(root, name)
  writeFileSync(path, lines.map(value => JSON.stringify(value)).join('\n') + '\n', 'utf8')
  return path
}

it('locates model latency, build latency, retries and unknown outcomes in two comparable sessions', () => {
  const conditions = { model: 'fixed-model', question: 'build-demo' }
  const report = (host: string, modelMs: number, toolMs: number) => {
    const input = tempFile(`${host}-session.jsonl`, [{ type: 'session', id: `pi-${host}` }])
    const turn = { runId: 'run', turnId: 'turn-1' }
    const attempt = { ...turn, logicalStepId: 'step-1' }
    const call = { ...turn, attemptId: 'a2', toolName: 'mcu_build' }
    const rows: [string, Record<string, unknown>][] = [
      ['error', { runId: 'run', code: 'auto-retry-start', delayMs: 999 }],
      ['turn.started', turn],
      ['model.attempt.started', { ...attempt, attemptId: 'a1' }],
      ['model.attempt.ended', { ...attempt, attemptId: 'a1', status: 'failed', durationMs: 40, error: 'private raw provider error' }],
      ['error', { runId: 'run', code: 'auto-retry-start', delayMs: 200 }],
      ['context.compacted', { runId: 'run', trigger: 'overflow', summaryRef: 'C:/private/session.jsonl#c1' }],
      ['model.attempt.started', { ...attempt, attemptId: 'a2', request: { version: 2, historyLeaf: 'entry-1', compactionEntry: 'c1', raw: 'private prompt' } }],
      ['model.attempt.ended', { ...attempt, attemptId: 'a2', status: 'completed', durationMs: modelMs, responseMs: 20,
        usage: { inputTokens: 30, outputTokens: 10, cacheReadTokens: 60, cacheWriteTokens: 0, totalTokens: 100 } }],
      ['tool.call', { ...call, toolCallId: 'c1', args: 'private tool args' }],
      ['tool.result', { ...call, toolCallId: 'c1', status: 'completed', exitCode: 2, durationMs: toolMs }],
      ['tool.call', { ...call, toolCallId: 'c2' }],
      ['tool.result', { ...call, toolCallId: 'c2', status: 'completed', exitCode: 0, durationMs: 30 }],
      ['tool.call', { ...call, toolCallId: 'c3' }],
      ['model.attempt.started', { ...turn, attemptId: 'a3' }],
      ['error', { runId: 'run', code: 'auto-retry-start' }],
      ['turn.completed', { ...turn, status: 'completed' }],
      ['turn.started', { ...turn, turnId: 'turn-2' }],
      ['tool.call', { ...call, turnId: 'turn-2', toolCallId: 'c1' }],
      ['turn.completed', { ...turn, turnId: 'turn-2', status: 'cancelled' }],
    ]
    const events = tempFile(`${host}-events.jsonl`, rows.map(([type, payload], seq) => ({ sessionId: host, seq, type, payload })))
    expect(analyzeTrajectory({ format: 'pi', input, events }).insights).toBeUndefined()
    return analyzeTrajectory({ format: 'pi', input, events, insights: true }, conditions)
  }
  const modelSlow = report('model-slow', 900, 50)
  const buildSlow = report('build-slow', 60, 1200)
  expect(modelSlow.conditions).toEqual(buildSlow.conditions)
  expect(modelSlow.insights).toMatchObject({ source: 'pi-semantic-events', unscopedEvents: 1, turns: [{
    hostSessionId: 'model-slow', runId: 'run', turnId: 'turn-1', status: 'completed', startSeq: 1, endSeq: 15,
    attempts: [{ attemptId: 'a1', status: 'failed', durationMs: 40, startSeq: 2, endSeq: 3 }, {
      attemptId: 'a2', logicalStepId: 'step-1', status: 'completed', durationMs: 900, responseMs: 20, startSeq: 6, endSeq: 7,
      request: { version: 2, historyLeaf: 'entry-1', compactionEntry: 'c1' },
      usage: { uncachedInputTokens: 30, outputTokens: 10, cacheReadTokens: 60, cacheWriteTokens: 0, totalTokens: 100 },
    }, { attemptId: 'a3', status: 'unknown' }],
    tools: [{ toolCallId: 'c1', status: 'failed', toolName: 'mcu_build', durationMs: 50, startSeq: 8, endSeq: 9 },
      { toolCallId: 'c2', status: 'completed' }, { toolCallId: 'c3', status: 'unknown' }],
    retries: [{ seq: 4, scheduledDelayMs: 200 }, { seq: 14 }],
    compactions: [{ seq: 5, trigger: 'overflow', status: 'completed' }],
  }, { turnId: 'turn-2', status: 'cancelled', tools: [{ toolCallId: 'c1', status: 'unknown' }] }] })
  expect(modelSlow.insights?.turns[0]?.attempts[1]?.ttftMs).toBeUndefined()
  expect(modelSlow.insights?.turns[0]?.attempts[2]?.usage).toBeUndefined()
  expect(modelSlow.insights?.turns[0]?.retries[1]?.scheduledDelayMs).toBeUndefined()
  expect(buildSlow.insights?.turns[0]?.attempts[1]?.durationMs).toBe(60)
  expect(buildSlow.insights?.turns[0]?.tools[0]?.durationMs).toBe(1200)
  expect(JSON.stringify(modelSlow)).not.toMatch(/private|summaryRef|raw provider/u)
})

it('reports missing semantic evidence and refuses to attach ambiguous legacy retry events', () => {
  const input = tempFile('legacy.jsonl', [{ type: 'session', id: 'legacy' }, { type: 'message', message: { role: 'assistant' } }])
  expect(analyzeTrajectory({ format: 'pi', input, insights: true }).insights).toEqual({ source: 'unavailable', turns: [], unscopedEvents: 0, unscopedCompactions: [] })
  const legacyEvents = tempFile('legacy-events.jsonl', [
    { type: 'run.started', sessionId: 'host', payload: { runId: 'r', mode: 'task' } },
    { type: 'turn.started', sessionId: 'host', payload: { runId: 'r', turnIndex: 0 } },
    { type: 'model.attempt.ended', sessionId: 'host', payload: { runId: 'r', attemptId: 'old', durationMs: 5 } },
  ])
  expect(analyzeTrajectory({ format: 'pi', input, events: legacyEvents, insights: true }).insights)
    .toEqual({ source: 'unavailable', turns: [], unscopedEvents: 2, unscopedCompactions: [] })
  const events = tempFile('partial.jsonl', [
    { type: 'model.attempt.ended', sessionId: 'host', payload: { runId: 'r', attemptId: 'old', durationMs: 5 } },
    ...['one', 'two'].map(turnId => ({ type: 'turn.started', sessionId: 'host', payload: { runId: 'r', turnId } })),
    { type: 'error', sessionId: 'host', payload: { runId: 'r', code: 'auto-retry-start', delayMs: 10 } },
  ])
  expect(analyzeTrajectory({ format: 'pi', input, events, insights: true }).insights).toMatchObject({
    unscopedEvents: 2, turns: [{ turnId: 'one', retries: [] }, { turnId: 'two', retries: [] }],
  })
  expect(parseArgs(['--format', 'pi', '--input', 'session.jsonl', '--insights', 'true']).insights).toBe(true)
  expect(() => parseArgs(['--format', 'dsh', '--input', 'dsh.jsonl', '--insights', 'true'])).toThrow(/requires --format pi/u)
})

it('keeps manual compactions outside turns with token evidence', () => {
  const input = tempFile('manual-compaction.jsonl', [{ type: 'session', id: 'legacy' }])
  const events = tempFile('manual-compaction-events.jsonl', [
    { type: 'context.compacted', sessionId: 'host', seq: 1, payload: {
      runId: 'run-manual', trigger: 'manual', beforeTokens: 335021, estimatedAfterTokens: 30455,
      summaryRef: 'C:/private/session.jsonl#7fb39c34',
    } },
    { type: 'error', sessionId: 'host', seq: 2, payload: { runId: 'run-manual', code: 'compaction-failed', reason: 'manual' } },
  ])
  expect(analyzeTrajectory({ format: 'pi', input, events, insights: true }).insights).toEqual({
    source: 'unavailable',
    unscopedEvents: 2,
    unscopedCompactions: [
      { seq: 1, runId: 'run-manual', trigger: 'manual', status: 'completed', beforeTokens: 335021, estimatedAfterTokens: 30455 },
      { seq: 2, runId: 'run-manual', trigger: 'manual', status: 'failed' },
    ],
    turns: [],
  })
  expect(JSON.stringify(analyzeTrajectory({ format: 'pi', input, events, insights: true }).insights)).not.toContain('summaryRef')
})

it('keeps the first start locations and does not reopen a completed turn on replay', () => {
  const input = tempFile('replay.jsonl', [{ type: 'session', id: 'pi-session' }])
  const turn = { runId: 'r', turnId: 't' }
  const attempt = { ...turn, attemptId: 'a' }
  const tool = { ...attempt, toolCallId: 'c' }
  const rows = [
    ['turn.started', turn],
    ['model.attempt.started', attempt],
    ['tool.call', tool],
    ['model.attempt.started', attempt],
    ['tool.call', tool],
    ['turn.started', turn],
    ['turn.completed', { ...turn, status: 'completed' }],
    ['turn.started', turn],
    ['error', { runId: 'r', code: 'auto-retry-start' }],
  ] as const
  const events = tempFile('replayed-events.jsonl', rows.map(([type, payload], seq) => ({ sessionId: 'host', seq, type, payload })))
  expect(analyzeTrajectory({ format: 'pi', input, events, insights: true }).insights).toMatchObject({
    unscopedEvents: 1,
    turns: [{ startSeq: 0, endSeq: 6, status: 'completed', attempts: [{ startSeq: 1 }], tools: [{ startSeq: 2 }], retries: [] }],
  })
})

it('reads turn IDs and runtime-scoped retry and compaction from the Pi event emitter', () => {
  const events: { sessionId: string; seq: number; type: string; payload: Record<string, unknown> }[] = []
  const context = {
    sessionId: 'host-runtime', runId: 'runtime-run', mode: 'coding',
    sink: { append: (sessionId, type, payload) => { events.push({ sessionId, seq: events.length, type, payload }) } },
    ledger: new ApprovalLedger(), approval: gate(), descriptor: descriptor(),
  } satisfies BridgeContext
  const turnId = 'host-turn'
  const tracker = new ModelEventTracker({ ...context, codingTurnId: () => turnId })
  const bridge = createEventBridge({ ...context, timing: tracker })
  bridge(fakeEvent('agent_start'))
  tracker.providerRequest()
  bridge(fakeEvent('auto_retry_start', { attempt: 1, maxAttempts: 2, delayMs: 50 }))
  bridge(fakeEvent('compaction_end', { reason: 'overflow', result: { firstKeptEntryId: 'entry-1', summary: 'compacted' } }))
  tracker.providerRequest()
  bridge(fakeEvent('message_end', { message: { role: 'assistant', stopReason: 'toolUse' } }))
  const tool = { toolCallId: 'call-1', toolName: 'read_file' }
  tracker.toolStart(tool)
  tracker.toolEnd({ ...tool, result: { details: { exitCode: 0 } } })
  bridge(fakeEvent('message_end', { message: { ...tool, role: 'toolResult' } }))
  bridge(fakeEvent('agent_settled', { aborted: false }))

  const retry = events.find(event => event.payload['code'] === 'auto-retry-start')
  const compaction = events.find(event => event.type === 'context.compacted')
  expect(retry?.payload).toMatchObject({ runId: 'runtime-run', delayMs: 50 })
  expect(compaction?.payload).toMatchObject({ runId: 'runtime-run', trigger: 'overflow' })
  expect(retry?.payload).not.toHaveProperty('turnId')
  expect(compaction?.payload).not.toHaveProperty('turnId')
  const input = tempFile('runtime-session.jsonl', [{ type: 'session', id: 'pi-session' }])
  const eventFile = tempFile('runtime-events.jsonl', events)
  expect(analyzeTrajectory({ format: 'pi', input, events: eventFile, insights: true }).insights).toMatchObject({
    source: 'pi-semantic-events', unscopedEvents: 0,
    turns: [{ hostSessionId: 'host-runtime', runId: 'runtime-run', turnId, status: 'completed',
      startSeq: 0, endSeq: events.length - 1,
      attempts: [{ status: 'failed', startSeq: expect.any(Number), endSeq: expect.any(Number) },
        { status: 'completed', startSeq: expect.any(Number), endSeq: expect.any(Number) }],
      tools: [{ ...tool, status: 'completed', exitCode: 0, startSeq: expect.any(Number), endSeq: expect.any(Number) }],
      retries: [{ seq: retry?.seq, scheduledDelayMs: 50 }],
      compactions: [{ seq: compaction?.seq, trigger: 'overflow', status: 'completed' }],
    }],
  })
})

it('scopes events to the Host session and preserves failed and cancelled compaction outcomes', () => {
  const input = tempFile('reopened.jsonl', [{ type: 'session', id: 'pi-session' }])
  const run = { runId: 'r' }
  const turn = { ...run, turnId: 't' }
  const events = tempFile('host-sessions.jsonl', [
    { type: 'turn.started', sessionId: 'host-a', seq: 1, payload: turn },
    { type: 'turn.started', sessionId: 'host-b', seq: 1, payload: turn },
    { type: 'error', sessionId: 'host-a', seq: 2, payload: { ...run, code: 'compaction-failed', reason: 'threshold' } },
    { type: 'error', sessionId: 'host-b', seq: 2, payload: { ...run, code: 'compaction-aborted', reason: 'overflow' } },
    { type: 'turn.completed', sessionId: 'host-a', seq: 3, payload: { ...turn, status: 'failed' } },
    { type: 'error', sessionId: 'host-a', seq: 4, payload: { ...run, code: 'auto-retry-start', delayMs: 20 } },
  ])
  expect(analyzeTrajectory({ format: 'pi', input, events, insights: true }).insights?.turns).toMatchObject([
    { hostSessionId: 'host-a', turnId: 't', status: 'failed', retries: [], compactions: [{ seq: 2, trigger: 'threshold', status: 'failed' }] },
    { hostSessionId: 'host-b', turnId: 't', status: 'unknown', retries: [], compactions: [{ seq: 2, trigger: 'overflow', status: 'cancelled' }] },
  ])
})

it('exports child usage separately from parent statistics and includes cancelled consumption', () => {
  const pi = tempFile('delegation.jsonl', [
    { type: 'message', message: { role: 'assistant', content: [{ type: 'toolCall', id: 'child-call', name: 'Agent' }],
      usage: { input: 10, output: 2, cacheRead: 3, cacheWrite: 0, totalTokens: 15 } } },
    { type: 'message', message: { role: 'toolResult', toolName: 'Agent', toolCallId: 'child-call', details: {
      childSessionId: 'child', status: 'aborted', usage: { input: 20, output: 4, cacheRead: 6, cacheWrite: 0, cost: 0, turns: 2, modelAttempts: 2, toolCalls: 1, measured: true },
    } } },
  ])
  const result = analyzeTrajectory({ format: 'pi', input: pi })
  expect(result.usage?.totalTokens).toBe(15)
  expect(result.delegation?.combined.totalTokens).toBe(45)
  expect(result.delegation?.children.toolCalls).toBe(1)
  expect(result.delegation?.statuses).toEqual({ aborted: 1 })
})

it('does not aggregate a known child total with an unknown child total', () => {
  const base = { format: 'pi', conditions: { model: 'fixed', question: 'fixed-task' }, counts: {}, latency: {}, delegation: { combined: { totalTokens: 45 }, children: { toolCalls: 1 }, delegations: 1 } }
  const complete = tempFile('complete.json', [base])
  const partial = tempFile('partial.json', [{ ...base, delegation: { ...base.delegation, combined: {}, children: {} } }])
  const summary = compareSummaries([complete, partial])
  expect(summary.aggregates['parentAndChildTokens']).toBeUndefined()
  expect(summary.aggregates['childToolCalls']).toBeUndefined()
})

it('汇总 Pi 步骤、工具分布、重复读取窗口、用量和有证据的延迟', () => {
  const pi = tempFile('session.jsonl', [
    { type: 'session', id: 'sess-1' },
    { type: 'message', message: { role: 'assistant', content: [
      { type: 'toolCall', id: 'c1', name: 'read_file', arguments: { path: 'src/a.c', offset: 1, limit: 20 } },
      { type: 'toolCall', id: 'c2', name: 'read_file', arguments: { path: 'src/a.c', offset: 1, limit: 20 } },
      { type: 'toolCall', id: 'c3', name: 'search_files', arguments: { pattern: 'GPIO' } },
    ] } },
    { type: 'message', message: { role: 'assistant', content: [], usage: { input: 100, output: 20, cacheRead: 40, cacheWrite: 0, totalTokens: 160 } } },
  ])
  const events = tempFile('events.jsonl', [
    { type: 'turn.started', payload: { runId: 'r', turnIndex: 0 }, ts: '2026-11-14T01:00:00Z' },
    { type: 'model.attempt.started', payload: { runId: 'r', attemptId: 'r:0:1:1', turnIndex: 0, stepIndex: 1, attempt: 1 }, ts: '2026-11-14T01:00:01Z' },
    { type: 'tool.call', payload: { runId: 'r', toolCallId: 'c1', toolName: 'read_file', turnIndex: 0, stepIndex: 1, argsHash: 'h' }, ts: '2026-11-14T01:00:02Z' },
    { type: 'tool.call', payload: { runId: 'r', toolCallId: 'c2', toolName: 'read_file', turnIndex: 0, stepIndex: 1, argsHash: 'h' }, ts: '2026-11-14T01:00:03Z' },
    { type: 'tool.result', payload: { runId: 'r', toolCallId: 'c1', toolName: 'read_file', status: 'completed', durationMs: 12 }, ts: '2026-11-14T01:00:04Z' },
    { type: 'model.attempt.ended', payload: { runId: 'r', attemptId: 'r:0:1:1', turnIndex: 0, stepIndex: 1, attempt: 1, status: 'completed', durationMs: 1000, ttftMs: 300, responseMs: 200 }, ts: '2026-11-14T01:00:05Z' },
    { type: 'turn.completed', payload: { runId: 'r', turnIndex: 0, status: 'completed' }, ts: '2026-11-14T01:00:06Z' },
  ])
  const result = analyzeTrajectory({ format: 'pi', input: pi, events })
  expect(result.counts).toMatchObject({ turns: 1, modelAttempts: 1, steps: 1, toolCalls: 2, toolSteps: 1, errors: 0 })
  expect(result.toolDistribution).toEqual({ read_file: 2 })
  expect(result.toolBatchDensity).toBe(2)
  expect(result.repeatedReadWindows).toMatchObject({ total: 2, distinctPaths: 1, exactDuplicates: 1, overlappingWindows: 1 })
  expect(result.latency.ttft).toMatchObject({ samples: 1, medianMs: 300 })
  expect(result.latency.tool).toMatchObject({ samples: 1, medianMs: 12 })
  expect(result.usage).toMatchObject({ measured: true, uncachedInputTokens: 100, outputTokens: 20, cacheReadTokens: 40, totalTokens: 160 })
  expect(result.endReason).toBe('completed')
})

it('缺少 attempt 计时时保持未知，不从消息时间补造 ttft', () => {
  const pi = tempFile('session.jsonl', [{ type: 'session', id: 's' }, { type: 'message', message: { role: 'assistant', content: [] } }])
  const events = tempFile('events.jsonl', [{ type: 'turn.started', payload: { turnIndex: 0 }, ts: '2026-11-14T01:00:00Z' }])
  const result = analyzeTrajectory({ format: 'pi', input: pi, events })
  expect(result.latency.ttft).toBeUndefined()
  expect(result.counts.modelAttempts).toBe(1)
})

it('跨循环不合并步骤，显式重试仍属于原逻辑步骤', () => {
  const pi = tempFile('session.jsonl', [{ type: 'session', id: 's' }])
  const events = tempFile('events.jsonl', [
    { type: 'turn.started', payload: { turnId: 'u1', cycleId: 'a', turnIndex: 0 } },
    { type: 'model.attempt.started', payload: { cycleId: 'a', turnIndex: 0, stepIndex: 1, logicalStepId: 'a:0:1' } },
    { type: 'model.attempt.ended', payload: { cycleId: 'a', status: 'failed' } },
    { type: 'error', payload: { code: 'auto-retry-start' } },
    { type: 'model.attempt.started', payload: { cycleId: 'b', turnIndex: 0, stepIndex: 1, logicalStepId: 'a:0:1' } },
    { type: 'turn.completed', payload: { turnId: 'u1', cycleId: 'b', status: 'completed' } },
    { type: 'turn.started', payload: { turnId: 'u2', cycleId: 'c', turnIndex: 0 } },
    { type: 'model.attempt.started', payload: { cycleId: 'c', turnIndex: 0, stepIndex: 1, logicalStepId: 'c:0:1' } },
  ])
  expect(analyzeTrajectory({ format: 'pi', input: pi, events }).counts).toMatchObject({
    turns: 2, cycles: 3, modelAttempts: 3, steps: 2, retries: 1, failedAttempts: 1,
  })
})

it('DSH 按 turn/step 统计失败尝试及可证明的重试', () => {
  const input = tempFile('dsh.jsonl', [
    { type: 'session', id: 'd' },
    { type: 'step/start', data: { turn: 1, step: 1 } },
    { type: 'assistant/attempt', data: { turn: 1, step: 1, stream: [{ type: 'chunk', chunk: { type: 'finish', reason: { kind: 'error' } } }] } },
    { type: 'assistant/message', data: { turn: 1, step: 1 } },
    { type: 'assistant/attempt', data: { turn: 2, step: 1, stream: [] } },
  ])
  expect(analyzeTrajectory({ format: 'dsh', input }).counts).toMatchObject({
    modelAttempts: 3, retries: 1, failedAttempts: 1, unknownAttemptOutcomes: 1,
  })
})

it('按真实 DSH 事件结构读取用量、工具区间和终态，批次密度只按有工具的步骤计', () => {
  const input = tempFile('dsh-live-shape.jsonl', [
    { type: 'session', id: 'd' },
    { type: 'turn/start', time: 100, data: { turn: 0 } },
    { type: 'step/start', time: 120, data: { turn: 0, step: 0 } },
    { type: 'assistant/message', time: 150, data: { turn: 0, step: 0, usage: { inputTokens: 80, outputTokens: 5, totalTokens: 85 } } },
    { type: 'tool/call', time: 151, data: { turn: 0, step: 0, callId: 'a', name: 'read', arguments: '{}' } },
    { type: 'tool/result', time: 158, data: { turn: 0, step: 0, message: { toolCallId: 'a' } } },
    { type: 'step/start', time: 160, data: { turn: 0, step: 1 } },
    { type: 'assistant/message', time: 180, data: { turn: 0, step: 1, usage: { inputTokens: 90, outputTokens: 12, cacheReadTokens: 20, totalTokens: 122 } } },
    { type: 'turn/end', time: 181, data: { turn: 0, reason: { kind: 'completed' } } },
  ])
  const result = analyzeTrajectory({ format: 'dsh', input })
  expect(result).toMatchObject({ counts: { steps: 2, toolCalls: 1, toolSteps: 1 }, toolBatchDensity: 1,
    latency: { totalWallMs: 81, tool: { samples: 1, medianMs: 7 } }, endReason: 'completed',
    usage: { measured: true, uncachedInputTokens: 170, outputTokens: 17, cacheReadTokens: 20, cacheWriteTokens: 0, totalTokens: 207 } })
  expect(result.latency.ttft).toBeUndefined()
})

it('Pi 和 DSH 全零用量占位均不算实测', () => {
  const pi = tempFile('pi-zero.jsonl', [{ type: 'session', id: 'p' }, { type: 'message', message: {
    role: 'assistant', usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0 },
  } }])
  const dsh = tempFile('dsh-zero.jsonl', [{ type: 'session', id: 'd' }, { type: 'assistant/message', data: {
    usage: { inputTokens: 0, outputTokens: 0, totalTokens: 0 },
  } }])
  expect(analyzeTrajectory({ format: 'pi', input: pi }).usage).toBeUndefined()
  expect(analyzeTrajectory({ format: 'dsh', input: dsh }).usage).toBeUndefined()
})

it('支持 DSH 压缩事件格式的只读计数', () => {
  const root = mkdtempSync(join(tmpdir(), 'trajectory-test-'))
  roots.push(root)
  const raw = [
    { type: 'session', id: 'dsh-s' },
    { type: 'turn/start', time: 1 },
    { type: 'step/start', time: 2 },
    { type: 'assistant/message', time: 3, data: { message: { role: 'assistant', content: [] } } },
    { type: 'tool/call', time: 4, data: { name: 'read', arguments: '{}' } },
    { type: 'turn/end', time: 5 },
  ].map(value => JSON.stringify(value)).join('\n') + '\n'
  const path = join(root, 'dsh.jsonl.zstd')
  writeFileSync(path, zstdCompressSync(Buffer.from(raw, 'utf8')))
  const result = analyzeTrajectory({ format: 'dsh', input: path })
  expect(result).toMatchObject({ format: 'dsh', sessionId: 'dsh-s' })
  expect(result.counts).toMatchObject({ turns: 1, modelAttempts: 1, steps: 1, toolCalls: 1 })
  expect(result.toolDistribution).toEqual({ read: 1 })
})

it('参数解析拒绝缺项与非法格式', () => {
  expect(() => parseArgs(['--format', 'nope', '--input', 'x'])).toThrow(/format/)
  expect(() => parseArgs(['--format', 'pi'])).toThrow(/input/)
  expect(parseArgs(['--format', 'pi', '--input', 'a', '--events', 'b'])).toMatchObject({ format: 'pi', input: 'a', events: 'b' })
})

it('离线 HAR-06：两次提交之间有压缩，失败重试与后续成功独立计数', () => {
  const pi = tempFile('mixed-pi.jsonl', [
    { type: 'session', id: 'pi' },
    { type: 'message', message: { role: 'user' } },
    { type: 'compaction', id: 'compact' },
    { type: 'message', message: { role: 'user' } },
  ])
  const events = tempFile('mixed-events.jsonl', [
    { type: 'turn.started', payload: { turnId: 'first', cycleId: 'c1' } },
    { type: 'model.attempt.started', payload: { logicalStepId: 's1', cycleId: 'c1' } },
    { type: 'model.attempt.ended', payload: { status: 'failed', attemptId: 'a1' } },
    { type: 'error', payload: { code: 'auto-retry-start' } },
    { type: 'model.attempt.started', payload: { logicalStepId: 's1', cycleId: 'c2' } },
    { type: 'model.attempt.ended', payload: { status: 'completed', attemptId: 'a2' } },
    { type: 'turn.completed', payload: { turnId: 'first', status: 'completed' } },
    { type: 'context.compacted', payload: { trigger: 'manual', beforeTokens: 1234 } },
    { type: 'turn.started', payload: { turnId: 'second', cycleId: 'c3' } },
    { type: 'model.attempt.started', payload: { logicalStepId: 's2', cycleId: 'c3' } },
    { type: 'model.attempt.ended', payload: { status: 'completed', attemptId: 'a3' } },
    { type: 'turn.completed', payload: { turnId: 'second', status: 'completed' } },
  ])
  const dsh = tempFile('mixed-dsh.jsonl', [
    { type: 'session', id: 'dsh' },
    { type: 'turn/start', time: 0, data: { turn: 0 } },
    { type: 'step/start', data: { turn: 0, step: 0 } },
    { type: 'assistant/attempt', data: { turn: 0, step: 0, stream: [{ type: 'chunk', chunk: { type: 'finish', reason: { kind: 'error' } } }] } },
    { type: 'assistant/message', data: { turn: 0, step: 0 } },
    { type: 'turn/end', time: 10, data: { turn: 0 } },
    { type: 'compaction/start', data: { compactionId: 'compact' } },
    { type: 'compaction/summary', data: { compactionId: 'compact' } },
    { type: 'compaction/end', data: { compactionId: 'compact' } },
    { type: 'turn/start', time: 20, data: { turn: 1 } },
    { type: 'step/start', data: { turn: 1, step: 0 } },
    { type: 'assistant/message', data: { turn: 1, step: 0 } },
    { type: 'turn/end', time: 25, data: { turn: 1 } },
  ])
  const expected = { turns: 2, modelAttempts: 3, steps: 2, retries: 1, failedAttempts: 1 }
  expect(analyzeTrajectory({ format: 'pi', input: pi, events })).toMatchObject({ counts: { ...expected, cycles: 3 },
    compaction: { completed: 1, failed: 0, triggers: { manual: 1 } }, endReason: 'completed', incompleteTail: false })
  expect(analyzeTrajectory({ format: 'dsh', input: dsh })).toMatchObject({ counts: expected,
    compaction: { completed: 1, failed: 0 }, incompleteTail: false })
})

it('02′ 按 attemptId 合并结果分类，modelAttempts 只按开始事件计数', () => {
  const pi = tempFile('outcomes-pi.jsonl', [
    { type: 'session', id: 's' },
    { type: 'message', message: { role: 'user' } },
    { type: 'message', message: { role: 'user' } },
  ])
  const events = tempFile('outcomes-events.jsonl', [
    { type: 'turn.started', payload: { turnId: 'u1', cycleId: 'c1' } },
    { type: 'model.attempt.started', payload: { attemptId: 'a1', logicalStepId: 's1', cycleId: 'c1' } },
    { type: 'model.attempt.ended', payload: { attemptId: 'a1', status: 'failed', outcome: 'no-assistant-message' } },
    { type: 'error', payload: { code: 'auto-retry-start' } },
    { type: 'model.attempt.started', payload: { attemptId: 'a2', logicalStepId: 's1', cycleId: 'c2' } },
    { type: 'model.attempt.ended', payload: { attemptId: 'a2', status: 'completed' } },
    { type: 'turn.completed', payload: { turnId: 'u1', status: 'completed' } },
    { type: 'turn.started', payload: { turnId: 'u2', cycleId: 'c3' } },
    { type: 'model.attempt.started', payload: { attemptId: 'a3', logicalStepId: 's2', cycleId: 'c3' } },
    { type: 'model.attempt.ended', payload: { attemptId: 'a3', status: 'cancelled', outcome: 'no-assistant-message' } },
    { type: 'model.attempt.started', payload: { attemptId: 'a4', logicalStepId: 's3', cycleId: 'c3' } },
    { type: 'turn.completed', payload: { turnId: 'u2', status: 'completed' } },
  ])
  const result = analyzeTrajectory({ format: 'pi', input: pi, events })
  expect(result.counts.modelAttempts).toBe(4)
  expect(result.counts).toMatchObject({
    failedAttempts: 1,
    cancelledAttempts: 1,
    noAssistantMessageAttempts: 2,
    missingEndAttempts: 1,
    attemptEvidence: 'event',
  })
})

it('02′ 旧记录缺 attemptId 时结果分类保持未知，不猜测', () => {
  const pi = tempFile('legacy-pi.jsonl', [{ type: 'session', id: 's' }])
  const events = tempFile('legacy-events.jsonl', [
    { type: 'turn.started', payload: { turnIndex: 0 } },
    { type: 'model.attempt.started', payload: { turnIndex: 0, stepIndex: 1 } },
    { type: 'model.attempt.ended', payload: { status: 'failed' } },
  ])
  const result = analyzeTrajectory({ format: 'pi', input: pi, events })
  expect(result.counts.modelAttempts).toBe(1)
  expect(result.counts.attemptEvidence).toBe('legacy')
  expect(result.counts).not.toHaveProperty('cancelledAttempts')
  expect(result.counts).not.toHaveProperty('noAssistantMessageAttempts')
  expect(result.counts).not.toHaveProperty('missingEndAttempts')
})

it('09′ 固定条件只保留白名单标识，不复制问题正文、绝对路径或凭据', () => {
  const conditions = conditionsFrom({
    project: 'chip-template-v3', model: 'deepseek/deepseek-v4.1-flash', api: 'openai-completions',
    maxTokens: 16384, runIndex: 2,
    questionText: 'SECRET_QUESTION_BODY', absPath: 'D:\\WorkSpace\\secret\\file.c', apiKey: 'SECRET_KEY',
  })
  expect(conditions).toEqual({
    project: 'chip-template-v3', model: 'deepseek/deepseek-v4.1-flash', api: 'openai-completions',
    maxTokens: 16384, runIndex: 2,
  })
  expect(JSON.stringify(conditions)).not.toContain('SECRET')
  expect(conditionsFrom({ nonsense: 'x' })).toBeUndefined()
})

it('09′ --compare 汇总多轮 min/median/max，条件不一致只标记不混算', () => {
  const root = mkdtempSync(join(tmpdir(), 'trajectory-compare-'))
  roots.push(root)
  const base = {
    format: 'pi' as const, toolDistribution: {},
    repeatedReadWindows: { total: 0, distinctPaths: 0, exactDuplicates: 0, overlappingWindows: 0 },
    latency: {}, incompleteTail: false,
    counts: { turns: 1, modelAttempts: 0, steps: 0, toolCalls: 0 },
    conditions: { project: 'p', model: 'm', runIndex: 1 },
  }
  const write = (name: string, attempts: number, tools: number, wall: number, runIndex: number, project = 'p') => {
    const path = join(root, name)
    writeFileSync(path, JSON.stringify({ ...base,
      conditions: { ...base.conditions, project, runIndex },
      counts: { ...base.counts, modelAttempts: attempts, toolCalls: tools },
      latency: { totalWallMs: wall },
    }), 'utf8')
    return path
  }
  const paths = [write('a.json', 50, 80, 300_000, 1), write('b.json', 60, 110, 340_000, 2), write('c.json', 57, 82, 336_000, 3)]
  const result = compareSummaries(paths)
  expect(result.runs).toBe(3)
  expect(result.conditionsEnforced).toBe(true)
  expect(result.qualityGate).toBe('not-evaluated')
  expect(result.aggregates.modelAttempts).toEqual({ min: 50, median: 57, max: 60 })
  expect(result.aggregates.toolCalls).toEqual({ min: 80, median: 82, max: 110 })
  expect(result.aggregates.totalWallMs).toEqual({ min: 300_000, median: 336_000, max: 340_000 })
  // 09′ P2：不同固定条件必须拒绝汇总，不能把不同模型/工程的样本合成一组中位数。
  expect(() => compareSummaries([...paths, write('d.json', 1, 1, 1, 4, 'other-project')])).toThrow(/conditions differ/)
  const other = join(roots[0]!, 'mixed-model.json')
  writeFileSync(other, JSON.stringify({ format: 'pi', conditions: { project: 'p', model: 'another-model' },
    counts: { turns: 1, modelAttempts: 1, steps: 1, toolCalls: 0 }, toolDistribution: {},
    repeatedReadWindows: { total: 0, distinctPaths: 0, exactDuplicates: 0, overlappingWindows: 0 },
    latency: { totalWallMs: 1 }, incompleteTail: false }), 'utf8')
  expect(() => compareSummaries([paths[0]!, other])).toThrow(/conditions differ/)
  expect(() => compareSummaries([])).toThrow(/compare/)
})

it('审核 P2-1：缺少固定条件的结果同样拒绝汇总', () => {
  const root = mkdtempSync(join(tmpdir(), 'trajectory-noconds-'))
  roots.push(root)
  const base = { format: 'pi', toolDistribution: {}, repeatedReadWindows: { total: 0, distinctPaths: 0, exactDuplicates: 0, overlappingWindows: 0 }, latency: {}, incompleteTail: false }
  const paths = [1, 2].map(index => {
    const path = join(root, `n${index}.json`)
    writeFileSync(path, JSON.stringify({ ...base, counts: { turns: 1, modelAttempts: index, steps: 1, toolCalls: 0 } }), 'utf8')
    return path
  })
  expect(() => compareSummaries(paths)).toThrow(/must carry fixed conditions/)
})

it('审核 P3：conditionsFrom 只接受问题标识符，不接收问题正文', () => {
  expect(conditionsFrom({ question: 'prompt-section-order-and-override' })).toEqual({ question: 'prompt-section-order-and-override' })
  expect(conditionsFrom({ question: '请说明这个项目里的 GPIO 外设是怎么配置的，UI 和代码生成逻辑是什么' })).toBeUndefined()
  expect(conditionsFrom({ question: 'has spaces and 中文' })).toBeUndefined()
})

it('复审 P2：偶数样本中位数取中间两值均值', () => {
  const root = mkdtempSync(join(tmpdir(), 'trajectory-median-'))
  roots.push(root)
  const conditions = { project: 'p', model: 'm' }
  const write = (name: string, attempts: number) => {
    const path = join(root, name)
    writeFileSync(path, JSON.stringify({ format: 'pi', conditions, counts: { turns: 1, modelAttempts: attempts, steps: 1, toolCalls: 0 },
      toolDistribution: {}, repeatedReadWindows: { total: 0, distinctPaths: 0, exactDuplicates: 0, overlappingWindows: 0 }, latency: {}, incompleteTail: false }), 'utf8')
    return path
  }
  const result = compareSummaries([write('a.json', 10), write('b.json', 20), write('c.json', 30), write('d.json', 40)])
  expect(result.aggregates.modelAttempts).toEqual({ min: 10, median: 25, max: 40 })
})

it('复审 P2：只有 runIndex 的固定条件视为空条件并拒绝汇总', () => {
  const root = mkdtempSync(join(tmpdir(), 'trajectory-runindex-'))
  roots.push(root)
  const write = (name: string, runIndex: number) => {
    const path = join(root, name)
    writeFileSync(path, JSON.stringify({ format: 'pi', conditions: { runIndex },
      counts: { turns: 1, modelAttempts: runIndex, steps: 1, toolCalls: 0 }, toolDistribution: {},
      repeatedReadWindows: { total: 0, distinctPaths: 0, exactDuplicates: 0, overlappingWindows: 0 }, latency: {}, incompleteTail: false }), 'utf8')
    return path
  }
  expect(conditionsFrom({ runIndex: 1 })).toBeUndefined()
  expect(() => compareSummaries([write('a.json', 1), write('b.json', 2)])).toThrow(/more than runIndex/)
})

it('09′ parseArgs 支持 --config 与 --compare', () => {
  expect(parseArgs(['--format', 'pi', '--compare', 'a.json,b.json', '--config', 'c.json']))
    .toMatchObject({ format: 'pi', compare: ['a.json', 'b.json'], config: 'c.json' })
  expect(() => parseArgs(['--format', 'pi', '--compare', ''])).toThrow(/compare/)
})
