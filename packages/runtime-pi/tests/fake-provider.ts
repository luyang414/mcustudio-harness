import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ModelRuntime } from '@earendil-works/pi-coding-agent'

export interface FakeToolCall {
  id: string
  name: string
  arguments: Record<string, unknown>
}

export interface FakeTurn {
  text?: string
  errorMessage?: string
  waitForAbort?: boolean
  toolCalls?: readonly FakeToolCall[]
  /** 可选的 provider 用量：用于验证 token/cost 预算在运行中生效。 */
  usage?: {
    input?: number
    output?: number
    cacheRead?: number
    cacheWrite?: number
    totalTokens?: number
    costTotal?: number
  }
}

interface FakeMessage {
  role: 'assistant'
  content: unknown[]
  api: string
  provider: string
  model: string
  usage: {
    input: number
    output: number
    cacheRead: number
    cacheWrite: number
    totalTokens: number
    cost: { input: number; output: number; cacheRead: number; cacheWrite: number; total: number }
  }
  stopReason: string
  errorMessage?: string
  timestamp: number
}

/** 可控事件流：按 FakeTurn 序列产生 start / text / toolcall / done，驱动真实 agent loop。 */
function fakeStream(turns: readonly FakeTurn[]) {
  let turnIndex = 0
  return (signal?: AbortSignal): unknown => {
    const turn = turns[Math.min(turnIndex, turns.length - 1)]
    turnIndex += 1
    const content: unknown[] = []
    if (turn?.text) content.push({ type: 'text', text: turn.text })
    for (const call of turn?.toolCalls ?? []) {
      content.push({ type: 'toolCall', id: call.id, name: call.name, arguments: call.arguments })
    }
    const message: FakeMessage = {
      role: 'assistant',
      content,
      api: 'anthropic-messages',
      provider: 'fake-provider',
      model: 'fake-model',
      usage: {
        input: turn?.usage?.input ?? 0,
        output: turn?.usage?.output ?? 0,
        cacheRead: turn?.usage?.cacheRead ?? 0,
        cacheWrite: turn?.usage?.cacheWrite ?? 0,
        totalTokens: turn?.usage?.totalTokens ?? 0,
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: turn?.usage?.costTotal ?? 0 },
      },
      stopReason: turn?.errorMessage ? 'error' : turn?.toolCalls?.length ? 'toolUse' : 'stop',
      ...(turn?.errorMessage === undefined ? {} : { errorMessage: turn.errorMessage }),
      timestamp: Date.now(),
    }
    const events: unknown[] = [{ type: 'start', partial: { ...message, content: [] } }]
    let index = 0
    if (turn?.text) {
      events.push(
        { type: 'text_start', contentIndex: index, partial: { ...message, content: [] } },
        { type: 'text_delta', contentIndex: index, delta: turn.text, partial: message },
        { type: 'text_end', contentIndex: index, content: turn.text, partial: message },
      )
      index += 1
    }
    for (const call of turn?.toolCalls ?? []) {
      const toolCall = { type: 'toolCall', id: call.id, name: call.name, arguments: call.arguments }
      events.push(
        { type: 'toolcall_start', contentIndex: index, partial: { ...message, content: content.slice(0, index) } },
        { type: 'toolcall_delta', contentIndex: index, delta: JSON.stringify(call.arguments), partial: message },
        { type: 'toolcall_end', contentIndex: index, toolCall, partial: message },
      )
      index += 1
    }
    events.push(turn?.errorMessage === undefined ? {
      type: 'done',
      reason: turn?.toolCalls?.length ? 'toolUse' : 'stop',
      message,
    } : { type: 'error', reason: 'error', error: message })
    let cursor = 0
    return {
      [Symbol.asyncIterator]() {
        return {
          next: async () => {
            if (turn?.waitForAbort && cursor === events.length - 1 && signal !== undefined) {
              if (!signal.aborted) await new Promise<void>(resolve => signal.addEventListener('abort', () => resolve(), { once: true }))
              message.stopReason = 'aborted'
              cursor += 1
              return { done: false as const, value: { type: 'error', reason: 'aborted', error: message } }
            }
            return cursor < events.length
              ? { done: false as const, value: events[cursor++] }
              : { done: true as const, value: undefined }
          },
        }
      },
      result: async () => message,
    }
  }
}

export interface FakeModelHandle {
  runtime: ModelRuntime
  model: NonNullable<ReturnType<ModelRuntime['getModel']>>
  root: string
  /** 每次模型请求的原始参数；用于断言真实进入模型的系统提示词/工具结果。 */
  requests: unknown[]
  dispose(): void
}

/** 离线可控 provider：不发网络请求，模型响应由 turns 精确控制。 */
export async function createFakeModel(turns: readonly FakeTurn[], options: { vision?: boolean; reasoning?: boolean; contextWindow?: number } = {}): Promise<FakeModelHandle> {
  const root = mkdtempSync(join(tmpdir(), 'mcu-fake-model-'))
  const agentDir = join(root, 'agent')
  mkdirSync(agentDir, { recursive: true })
  const runtime = await ModelRuntime.create({ refreshOnCreate: false, authPath: join(agentDir, 'auth.json'), modelsPath: join(agentDir, 'models.json') })
  const stream = fakeStream(turns)
  const requests: unknown[] = []
  const captureStream = (...args: unknown[]): unknown => {
    requests.push(args)
    return stream((args[2] as { signal?: AbortSignal } | undefined)?.signal)
  }
  runtime.registerProvider('fake-provider', {
    name: 'Fake Provider',
    baseUrl: 'http://127.0.0.1:9',
    apiKey: 'not-used',
    api: 'anthropic-messages',
    streamSimple: captureStream as never,
    models: [{
      id: 'fake-model',
      name: 'Fake Model',
      api: 'anthropic-messages',
      reasoning: options.reasoning === true,
      input: options.vision === true ? ['text', 'image'] : ['text'],
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
      contextWindow: options.contextWindow ?? 8192,
      maxTokens: 1024,
    }],
  })
  const model = runtime.getModel('fake-provider', 'fake-model')
  if (!model) throw new Error('fake model registration failed')
  return {
    runtime,
    model,
    root,
    requests,
    dispose: () => {
      try {
        rmSync(root, { recursive: true, force: true })
      } catch {
        // 宿主沙箱可能拦截删除
      }
    },
  }
}
