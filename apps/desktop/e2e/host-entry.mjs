/**
 * 桌面 E2E 专用 Host 入口（仅当 MCU_DESKTOP_E2E=1 且 MCU_HOST_ENTRY 指向本文件时加载）。
 *
 * 与生产入口的区别只有一处：用固定响应的 Pi provider 替换模型装配（provider 边界）。
 * Electron main / preload / renderer / 私有端口帧循环 / createHostService / Proposal /
 * ApprovalConsole / Verifier / 执行器全部是真实实现，固定响应不落在 IPC 层。
 *
 * MCU_E2E_SCRIPT 是 JSON 数组，每项为 { toolCalls: [...] } 或 { text: string }。
 * 参数值支持占位符：$PROPOSAL_ID / $DIFF_HASH / $PRECONDITION_HASH / $EXPIRES_AT，
 * 由上一轮工具结果中的 propose_edit 返回值填充，避免把动态 ID 硬编码进测试。
 */

import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { existsSync, mkdirSync } from 'node:fs'
import { ModelRuntime } from '../../../packages/runtime-pi/lib/index.js'
import { runHostProcess } from '../../agent-host/lib/entry.js'
import { createHostService } from '../../agent-host/lib/service.js'
import { createCodingService } from '../../agent-host/lib/coding-service.js'

const script = JSON.parse(process.env.MCU_E2E_SCRIPT ?? '[]')
const requests = []
let turnIndex = 0

/** Pi 的 context 含循环引用：必须限制深度并去重，否则遍历会栈溢出。 */
function collectTexts(value, out = [], seen = new WeakSet(), depth = 0) {
  if (depth > 8 || value === null) return out
  if (typeof value === 'string') { out.push(value); return out }
  if (typeof value !== 'object' || seen.has(value)) return out
  seen.add(value)
  if (Array.isArray(value)) {
    for (const item of value) collectTexts(item, out, seen, depth + 1)
  } else {
    for (const item of Object.values(value)) collectTexts(item, out, seen, depth + 1)
  }
  return out
}

function latestProposal() {
  for (let index = requests.length - 1; index >= 0; index -= 1) {
    for (const text of collectTexts(requests[index])) {
      if (!text.includes('proposalId')) continue
      try {
        const parsed = JSON.parse(text)
        if (typeof parsed.proposalId === 'string') return parsed
      } catch {
        // 不是工具结果的 JSON 文本，继续找。
      }
    }
  }
  return null
}

function materialize(value, context) {
  if (typeof value === 'string') {
    let text = value
    for (const [key, replacement] of Object.entries(context)) {
      text = text.replaceAll(`$${key}`, String(replacement ?? ''))
    }
    return text
  }
  if (Array.isArray(value)) return value.map((item) => materialize(item, context))
  if (value !== null && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [key, materialize(item, context)]),
    )
  }
  return value
}

/** 与 packages/runtime-pi/tests/fake-provider.ts 相同的事件流协议。 */
function fakeStream(turn, signal) {
  const content = []
  const message = {
    role: 'assistant',
    content,
    api: 'anthropic-messages',
    provider: 'e2e-provider',
    model: 'e2e-model',
    usage: {
      input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0,
      ...turn?.usage,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    },
    stopReason: turn?.toolCalls?.length ? 'toolUse' : 'stop',
    timestamp: Date.now(),
  }
  if (turn?.text) content.push({ type: 'text', text: turn.text })
  for (const call of turn?.toolCalls ?? []) {
    content.push({ type: 'toolCall', id: call.id, name: call.name, arguments: call.arguments })
  }
  const events = [{ type: 'start', partial: { ...message, content: [] } }]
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
  events.push({ type: 'done', reason: turn?.toolCalls?.length ? 'toolUse' : 'stop', message })
  let cursor = 0
  async function next() {
    if (cursor === events.length - 1 && turn?.delayMs > 0) await new Promise(resolve => setTimeout(resolve, turn.delayMs))
    if (cursor === events.length - 1 && typeof turn?.waitForFile === 'string') {
      while (!existsSync(turn.waitForFile) && !signal?.aborted) await new Promise(resolve => setTimeout(resolve, 20))
    }
    if ((turn?.waitForAbort || signal?.aborted) && cursor === events.length - 1 && signal !== undefined) {
      if (!signal.aborted) await new Promise(resolve => signal.addEventListener('abort', resolve, { once: true }))
      message.stopReason = 'aborted'
      message.errorMessage = 'aborted by E2E user'
      cursor += 1
      return { done: false, value: { type: 'error', reason: 'aborted', error: message } }
    }
    return cursor < events.length ? { done: false, value: events[cursor++] } : { done: true, value: undefined }
  }
  return {
    [Symbol.asyncIterator]() {
      return { next }
    },
    result: async () => message,
  }
}

const fixtureAgentDir = join(process.env.MCU_PREFERENCE_DIR ?? process.env.MCUSTUDIO_HOME ?? tmpdir(), 'e2e-pi-agent')
mkdirSync(fixtureAgentDir, { recursive: true })
const runtime = await ModelRuntime.create({ refreshOnCreate: false,
  authPath: join(fixtureAgentDir, 'auth.json'), modelsPath: join(fixtureAgentDir, 'models.json') })
runtime.registerProvider('e2e-provider', {
  name: 'E2E Provider',
  baseUrl: 'http://127.0.0.1:9',
  apiKey: 'not-used',
  api: 'anthropic-messages',
  streamSimple: (...args) => {
    requests.push(args)
    const proposal = latestProposal() ?? {}
    const context = {
      PROPOSAL_ID: proposal.proposalId ?? '',
      DIFF_HASH: proposal.diffHash ?? '',
      PRECONDITION_HASH: proposal.preconditionHash ?? null,
      EXPIRES_AT: new Date(Date.now() + 60_000).toISOString(),
    }
    const raw = script[Math.min(turnIndex, script.length - 1)] ?? { text: 'DONE' }
    if (Array.isArray(raw.expectInput)) {
      const input = collectTexts(args[1])
      if (!raw.expectInput.every(marker => input.some(value => value.includes(marker)))) throw new Error('Expected attachment missing at Pi provider boundary')
    }
    if (Array.isArray(raw.expectAbsentInput)) {
      const input = collectTexts(args[1])
      if (raw.expectAbsentInput.some(marker => input.some(value => value.includes(marker)))) throw new Error('Unexpected queued message at Pi provider boundary')
    }
    turnIndex += 1
    console.error(`E2E_TURN ${turnIndex} proposal=${proposal.proposalId ?? 'none'} ${JSON.stringify(raw).slice(0, 120)}`)
    return fakeStream(materialize(raw, context), args[2]?.signal)
  },
  models: [{
    id: 'e2e-model',
    name: 'E2E Model',
    api: 'anthropic-messages',
    reasoning: false,
    input: process.env.MCU_E2E_VISION === '1' ? ['text', 'image'] : ['text'],
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    contextWindow: process.env.MCU_E2E_USE_LAUNCH_CONTEXT === '1' ? Number(process.env.MCU_MODEL_CONTEXT_WINDOW) : 8192,
    maxTokens: 1024,
  }],
})
const model = runtime.getModel('e2e-provider', 'e2e-model')
if (model === undefined) throw new Error('E2E provider registration failed')

const parent = process.parentPort
if (parent === undefined) throw new Error('E2E Host must run inside Electron utilityProcess')
const port = {
  postMessage: (message) => parent.postMessage(message),
  onMessage: (listener) => {
    const handler = (event) => listener(event.data)
    parent.on('message', handler)
    return () => parent.off('message', handler)
  },
  close: () => undefined,
}

function createModel() {
  return {
    runtime,
    model,
    config: { providerId: 'e2e-provider', modelId: 'e2e-model', api: 'anthropic-messages' },
    costKnown: false,
    thinkingLevels: [],
    dispose: () => undefined,
  }
}

runHostProcess({
  port,
  createService: (hello) => hello.mode === 'coding'
    ? createCodingService(
        {
          workspaceRoot: hello.workspaceRoot,
          sessionId: hello.sessionId,
          runId: `run-${Date.now().toString(36)}`,
          model: { providerId: 'e2e-provider', modelId: 'e2e-model', api: 'anthropic-messages' },
        },
        { ...process.env, MCU_PI_AGENT_DIR: fixtureAgentDir },
        { createModel: async () => createModel(), createProviderRuntime: async () => runtime },
      )
    : createHostService(
        {
          workspaceRoot: hello.workspaceRoot,
          contractPath: join(hello.workspaceRoot, 'harness.contract.json'),
          sessionId: hello.sessionId,
          runId: `run-${Date.now().toString(36)}`,
          mode: hello.mode,
          model: { providerId: 'e2e-provider', modelId: 'e2e-model', api: 'anthropic-messages' },
        },
        process.env,
        { createModel: async () => createModel() },
      ),
})
