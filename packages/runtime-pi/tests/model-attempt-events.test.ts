import { describe, expect, it } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createEventBridge, createHostExtension, mapSessionEvent, ModelEventTracker, type BridgeContext } from '../src/events.ts'
import { ApprovalLedger } from '../src/tools.ts'
import { descriptor, fakeEvent, gate } from './helpers.ts'

function harness(options: { keyDir?: string; requestEvidenceV2?: boolean; contextSuffix?: () => readonly string[] } = {}) {
  const events: Array<{ type: string; payload: Record<string, unknown> }> = []
  const handlers = new Map<string, (event: Record<string, unknown>) => unknown>()
  const timing = new ModelEventTracker({
    sessionId: 's1',
    runId: 'run-1',
    mode: 'coding',
    sink: { append: (_session, type, payload) => events.push({ type, payload: payload as Record<string, unknown> }) },
  })
  const ctx: BridgeContext = {
    sessionId: 's1',
    runId: 'run-1',
    mode: 'coding',
    timing,
    sink: { append: (_session, type, payload) => events.push({ type, payload: payload as Record<string, unknown> }) },
    ledger: new ApprovalLedger(),
    approval: gate(),
    descriptor: descriptor(),
    ...(options.keyDir === undefined ? {} : { evidenceKeyDir: options.keyDir }),
    ...(options.requestEvidenceV2 === undefined ? {} : { requestEvidenceV2: options.requestEvidenceV2 }),
    ...(options.contextSuffix === undefined ? {} : { contextSuffix: options.contextSuffix }),
  }
  const bridge = createEventBridge(ctx)
  const extension = createHostExtension(ctx)
  const pi = {
    on: (name: string, handler: (event: Record<string, unknown>) => unknown) => {
      handlers.set(name, handler)
      return () => {}
    },
  }
  ;(extension as unknown as (api: typeof pi) => void)(pi)
  return {
    events,
    bridge,
    call(name: string, event: Record<string, unknown> = {}, context?: Record<string, unknown>) {
      const handler = handlers.get(name)
      if (handler === undefined) throw new Error(`missing extension handler: ${name}`)
      return (handler as (value: Record<string, unknown>, ctx?: Record<string, unknown>) => unknown)(event, context)
    },
  }
}

const assistant = (fields: Record<string, unknown> = {}) => ({
  role: 'assistant',
  id: 'assistant-1',
  timestamp: 1_730_000_000_000,
  stopReason: 'stop',
  usage: { input: 100, output: 20, cacheRead: 40, cacheWrite: 0, totalTokens: 160 },
  ...fields,
})

describe('HAR-01 Coding 模型尝试与工具计时', () => {
  it('请求证据区分系统重写、有效工具和历史形状，且不保存正文、参数或凭据', () => {
    const h = harness()
    h.bridge(fakeEvent('agent_start'))
    const model = { provider: 'local-model', api: 'anthropic-messages', id: 'model-x' }
    const context = { model, thinkingLevel: 'low' }
    const system = { role: 'system', content: 'private system sentinel', sections: { project_context: 'private first rule' } }
    const messages = [system, { role: 'user', content: [{ type: 'text', text: 'private user sentinel' }, { type: 'image', data: 'private image sentinel' }] }]
    const payload = { apiKey: 'private credential sentinel', tools: [{ name: 'read', input_schema: { description: 'private schema sentinel' } }] }
    h.call('context_with_system', { messages }, context)
    h.call('before_provider_request', { payload }, context)
    h.bridge(fakeEvent('message_end', { message: assistant({ provider: model.provider, api: model.api, model: model.id }) }))
    h.call('context_with_system', { messages: [{ ...system, sections: { project_context: 'private second rule' } }, ...messages.slice(1)] }, context)
    h.call('before_provider_request', { payload: { ...payload, tools: [] } }, context)
    const requests = h.events.filter(event => event.type === 'model.attempt.started')
    const evidence = requests.map(row => row.payload['request'])
    expect(evidence[0]).toMatchObject({ version: 2, keyEpoch: 'process-local', configuredRoute: { provider: 'local-model', api: 'anthropic-messages', model: 'model-x', effort: 'low' },
      roles: { system: 1, user: 1 }, blocks: { text: 1, image: 1 }, toolCount: 1 })
    expect(evidence[1]).toMatchObject({ toolCount: 0 })
    expect((evidence[0] as Record<string, unknown>)['systemVersion']).not.toBe((evidence[1] as Record<string, unknown>)['systemVersion'])
    expect((evidence[0] as Record<string, unknown>)['toolSchemaVersion']).not.toBe((evidence[1] as Record<string, unknown>)['toolSchemaVersion'])
    expect(h.events.find(event => event.type === 'model.attempt.ended')?.payload['observedRoute']).toEqual({ provider: 'local-model', api: 'anthropic-messages', model: 'model-x' })
    expect(JSON.stringify(h.events)).not.toContain('private')
  })
  it('请求起点、响应到达、首个内容、结束与用量按同一 attempt 关联', () => {
    const h = harness()
    h.bridge(fakeEvent('agent_start'))
    h.call('before_provider_request', { payload: {} })
    h.call('after_provider_response', { status: 200, headers: {} })
    h.bridge(fakeEvent('message_start', { message: assistant() }))
    h.call('message_update', {
      message: assistant(),
      assistantMessageEvent: { type: 'text_delta', delta: 'hello' },
    })
    h.bridge(fakeEvent('message_end', { message: assistant() }))
    h.bridge(fakeEvent('agent_settled', { aborted: false }))

    const started = h.events.find(event => event.type === 'model.attempt.started')
    const response = h.events.find(event => event.type === 'model.attempt.response')
    const firstContent = h.events.find(event => event.type === 'model.attempt.first-content')
    const ended = h.events.find(event => event.type === 'model.attempt.ended')
    const turnStarted = h.events.find(event => event.type === 'turn.started')
    const turnCompleted = h.events.find(event => event.type === 'turn.completed')

    const cycleId = started?.payload['cycleId']
    expect(typeof cycleId).toBe('string')
    const attemptId = `${String(cycleId)}:0:1:1`
    expect(started?.payload).toMatchObject({ runId: 'run-1', attemptId, turnIndex: 0, stepIndex: 1, attempt: 1 })
    expect(typeof started?.payload['requestStartedAt']).toBe('string')
    expect(response?.payload).toMatchObject({ attemptId, httpStatus: 200 })
    expect(typeof response?.payload['responseReceivedAt']).toBe('string')
    expect(firstContent?.payload).toMatchObject({ attemptId, kind: 'text_delta' })
    expect(ended?.payload).toMatchObject({
      attemptId, messageId: 'assistant-1', status: 'completed', stopReason: 'stop',
      usage: { inputTokens: 100, outputTokens: 20, cacheReadTokens: 40, cacheWriteTokens: 0, totalTokens: 160 },
    })
    expect(Date.parse(String(ended?.payload['requestStartedAt']))).toBeLessThanOrEqual(Date.parse(String(ended?.payload['endedAt'])))
    expect(turnStarted?.payload).toMatchObject({ turnIndex: 0 })
    expect(turnCompleted?.payload).toMatchObject({ turnIndex: 0, status: 'completed' })
  })

  it('空 start 不产生 firstContent；没有内容片段的尝试不伪造 TTFT', () => {
    const h = harness()
    h.bridge(fakeEvent('agent_start'))
    h.call('before_provider_request')
    h.bridge(fakeEvent('message_start', { message: assistant() }))
    h.call('message_update', { message: assistant(), assistantMessageEvent: { type: 'text_start', contentIndex: 0 } })
    h.bridge(fakeEvent('message_end', { message: assistant() }))

    expect(h.events.some(event => event.type === 'model.attempt.first-content')).toBe(false)
    const ended = h.events.find(event => event.type === 'model.attempt.ended')
    expect(ended?.payload).not.toHaveProperty('firstContentAt')
    expect(ended?.payload).not.toHaveProperty('ttftMs')
  })

  it('失败尝试与后续重试使用不同 attemptId，但保持同一 stepIndex', () => {
    const h = harness()
    h.bridge(fakeEvent('agent_start'))
    h.call('before_provider_request')
    h.bridge(fakeEvent('message_start', { message: assistant() }))
    h.bridge(fakeEvent('message_end', { message: assistant({ stopReason: 'error' }) }))
    h.bridge(fakeEvent('auto_retry_start', { attempt: 1, maxAttempts: 3, delayMs: 100 }))
    h.call('before_provider_request')
    h.bridge(fakeEvent('message_start', { message: assistant({ id: 'assistant-2' }) }))
    h.bridge(fakeEvent('message_end', { message: assistant({ id: 'assistant-2' }) }))
    h.bridge(fakeEvent('auto_retry_end', { success: true, attempt: 1 }))

    const attempts = h.events.filter(event => event.type === 'model.attempt.started')
    expect(attempts).toHaveLength(2)
    expect(new Set(attempts.map(event => event.payload['attemptId'])).size).toBe(2)
    expect(new Set(attempts.map(event => event.payload['logicalStepId'])).size).toBe(1)
    expect(attempts.every(event => event.payload['stepIndex'] === 1)).toBe(true)
    const ended = h.events.filter(event => event.type === 'model.attempt.ended')
    expect(ended.map(event => event.payload['status'])).toEqual(['failed', 'completed'])
  })

  it('工具开始与结果按 toolCallId 关联，只写参数 hash 和结果字节数', () => {
    const h = harness()
    h.bridge(fakeEvent('agent_start'))
    h.call('before_provider_request')
    h.bridge(fakeEvent('message_start', { message: assistant() }))
    h.bridge(fakeEvent('message_end', { message: assistant() }))
    h.call('tool_execution_start', {
      toolCallId: 'call-1', toolName: 'read_file', args: { path: 'src/main.c' },
    })
    h.call('tool_execution_end', {
      toolCallId: 'call-1', toolName: 'read_file', isError: false,
      result: { content: [{ type: 'text', text: 'hello' }], details: { exitCode: 0 } },
    })
    h.bridge(fakeEvent('message_end', { message: { role: 'toolResult', toolCallId: 'call-1' } }))

    const call = h.events.find(event => event.type === 'tool.call')
    const result = h.events.find(event => event.type === 'tool.result')
    expect(call?.payload).toMatchObject({
      toolCallId: 'call-1', toolName: 'read_file', turnIndex: 0, stepIndex: 1,
    })
    expect(typeof call?.payload['argsHash']).toBe('string')
    expect(JSON.stringify(call?.payload)).not.toContain('src/main.c')
    expect(result?.payload).toMatchObject({
      toolCallId: 'call-1', toolName: 'read_file', status: 'completed', isError: false, exitCode: 0,
    })
    expect(typeof result?.payload['resultBytes']).toBe('number')
    expect(typeof result?.payload['durationMs']).toBe('number')
  })

  const requestOf = (h: ReturnType<typeof harness>) =>
    h.events.filter(event => event.type === 'model.attempt.started').at(-1)?.payload['request'] as Record<string, unknown>

  it('同一持久密钥目录下，两个独立 harness 的相同上下文得到相同版本（同会话跨重启可比）', () => {
    const keyDir = mkdtempSync(join(tmpdir(), 'request-evidence-'))
    try {
      const start = () => {
        const h = harness({ keyDir })
        h.bridge(fakeEvent('agent_start'))
        h.call('context_with_system', {
          messages: [{ role: 'system', content: 'stable system', sections: { skills: 'catalog' } }],
        })
        h.call('before_provider_request', {
          payload: { apiKey: 'private credential sentinel', tools: [], messages: [{ role: 'system', content: 'stable system' }] },
        })
        return requestOf(h)
      }
      const a = start()
      const b = start()
      expect(a).toMatchObject({ version: 2, keyEpoch: expect.any(String) })
      expect(b).toMatchObject({ version: 2 })
      for (const field of ['systemVersion', 'toolSchemaVersion', 'wireSystemVersion']) {
        expect(typeof a[field]).toBe('string')
        expect(a[field]).toBe(b[field])
      }
      expect(JSON.stringify(a)).not.toContain('private')
    } finally {
      rmSync(keyDir, { recursive: true, force: true })
    }
  })

  it('内容变化改变版本，内容回退恢复旧版本', () => {
    const keyDir = mkdtempSync(join(tmpdir(), 'request-evidence-'))
    try {
      const requestFor = (system: string) => {
        const h = harness({ keyDir })
        h.bridge(fakeEvent('agent_start'))
        h.call('context_with_system', { messages: [{ role: 'system', content: system, sections: {} }] })
        h.call('before_provider_request', { payload: { tools: [], messages: [{ role: 'system', content: system }] } })
        return requestOf(h)
      }
      const first = requestFor('alpha')
      const changed = requestFor('beta')
      const restored = requestFor('alpha')
      expect(first['systemVersion']).not.toBe(changed['systemVersion'])
      expect(first['systemVersion']).toBe(restored['systemVersion'])
      expect(first['wireSystemVersion']).toBe(restored['wireSystemVersion'])
    } finally {
      rmSync(keyDir, { recursive: true, force: true })
    }
  })

  it('投影与发射的系统摘要分别记录；摘要不等不产生 rewrite，只有显式改写才登记原因', () => {
    const keyDir = mkdtempSync(join(tmpdir(), 'request-evidence-'))
    try {
      const plain = harness({ keyDir })
      plain.bridge(fakeEvent('agent_start'))
      plain.call('context_with_system', {
        messages: [{ role: 'system', content: 'projected system', sections: { skills: 'catalog' } }],
      })
      plain.call('before_provider_request', {
        payload: { tools: [], messages: [{ role: 'system', content: 'wire system differs' }] },
      })
      const plainRequest = requestOf(plain)
      expect(typeof plainRequest['systemVersion']).toBe('string')
      expect(typeof plainRequest['wireSystemVersion']).toBe('string')
      expect(plainRequest['rewrite']).toBeUndefined()

      const rewritten = harness({ keyDir, contextSuffix: () => ['Goal: continue'] })
      rewritten.bridge(fakeEvent('agent_start'))
      rewritten.call('context_with_system', {
        messages: [{ role: 'system', content: 'projected system', sections: { skills: 'catalog' } }],
      })
      rewritten.call('before_provider_request', {
        payload: { tools: [], messages: [{ role: 'system', content: 'wire system differs' }] },
      })
      expect(requestOf(rewritten)['rewrite']).toMatchObject({ reason: 'system-prompt-recomposed' })
    } finally {
      rmSync(keyDir, { recursive: true, force: true })
    }
  })

  it('关闭 v2 时保持 version:1 与旧字段集合', () => {
    const keyDir = mkdtempSync(join(tmpdir(), 'request-evidence-'))
    try {
      const h = harness({ keyDir, requestEvidenceV2: false })
      h.bridge(fakeEvent('agent_start'))
      h.call('context_with_system', { messages: [{ role: 'system', content: 'stable' }] })
      h.call('before_provider_request', { payload: { tools: [] } })
      const request = requestOf(h)
      expect(request['version']).toBe(1)
      expect(request).not.toHaveProperty('wireSystemVersion')
      expect(request).not.toHaveProperty('keyEpoch')
      expect(request).not.toHaveProperty('rewrite')
    } finally {
      rmSync(keyDir, { recursive: true, force: true })
    }
  })

  it('02′ 无助手消息的尝试只补结果分类，不额外增加一次尝试', () => {
    const h = harness()
    h.bridge(fakeEvent('agent_start'))
    h.call('before_provider_request')
    h.bridge(fakeEvent('agent_settled', { aborted: false }))
    const starts = h.events.filter(event => event.type === 'model.attempt.started')
    const ends = h.events.filter(event => event.type === 'model.attempt.ended')
    expect(starts).toHaveLength(1)
    expect(ends).toHaveLength(1)
    expect(ends[0]?.payload).toMatchObject({ status: 'failed', outcome: 'no-assistant-message' })
    expect(ends[0]?.payload['attemptId']).toBe(starts[0]?.payload['attemptId'])
  })

  it('02′ 取消的无助手消息尝试标为 cancelled', () => {
    const h = harness()
    h.bridge(fakeEvent('agent_start'))
    h.call('before_provider_request')
    h.bridge(fakeEvent('agent_settled', { aborted: true }))
    expect(h.events.find(event => event.type === 'model.attempt.ended')?.payload)
      .toMatchObject({ status: 'cancelled', outcome: 'no-assistant-message' })
  })

  it('02′ 有助手消息的完成不标记 no-assistant-message', () => {
    const h = harness()
    h.bridge(fakeEvent('agent_start'))
    h.call('before_provider_request')
    h.bridge(fakeEvent('message_end', { message: assistant() }))
    const ended = h.events.find(event => event.type === 'model.attempt.ended')
    expect(ended?.payload['status']).toBe('completed')
    expect(ended?.payload).not.toHaveProperty('outcome')
  })

  it('不把 Pi 的确定性压缩无操作映射成 compaction-failed，但保留真实摘要错误', () => {
    const noop = (errorMessage: string) => mapSessionEvent(fakeEvent('compaction_end', {
      reason: 'manual', result: undefined, aborted: false, errorMessage,
    }), 'run-1')
    expect(noop('Compaction failed: Nothing to compact (session too small)')).toBeUndefined()
    expect(noop('Compaction failed: Already compacted')).toBeUndefined()
    expect(noop('Compaction failed: gateway error: session too small')).toMatchObject({
      type: 'error', payload: { runId: 'run-1', code: 'compaction-failed', reason: 'manual' },
    })
  })

  it('审核 B-2：上次登记但未发出请求的 rewrite 不泄漏到下一次请求', () => {
    const keyDir = mkdtempSync(join(tmpdir(), 'request-evidence-'))
    try {
      let suffix: readonly string[] = ['Goal: x']
      const h = harness({ keyDir, contextSuffix: () => suffix })
      h.bridge(fakeEvent('agent_start'))
      // 第一次：system 被改写，登记 rewrite；但请求没有到达 before_provider_request。
      h.call('context_with_system', { messages: [{ role: 'system', content: 'base', sections: {} }] })
      // 第二次：system 已与目标一致，不再发生改写，也不应继承上次的 rewrite。
      suffix = []
      h.call('context_with_system', { messages: [{ role: 'system', content: 'base', sections: {} }] })
      h.call('before_provider_request', { payload: { messages: [] } })
      expect(requestOf(h)['rewrite']).toBeUndefined()
    } finally {
      rmSync(keyDir, { recursive: true, force: true })
    }
  })

  it('审核 B-1：Anthropic 顶层 system 也产生 wireSystemVersion', () => {
    const h = harness()
    h.bridge(fakeEvent('agent_start'))
    h.call('context_with_system', { messages: [{ role: 'system', content: 'projected', sections: {} }] })
    h.call('before_provider_request', {
      payload: { system: 'anthropic wire system', messages: [{ role: 'user', content: 'hi' }] },
    })
    expect(typeof requestOf(h)['wireSystemVersion']).toBe('string')
  })
})
