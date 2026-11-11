#!/usr/bin/env node
/**
 * 真实 MCP stdio 服务器（测试夹具）：
 * 按 MCP 规范实现 JSON-RPC 2.0 分帧、initialize 协商、tools/list 分页与 tools/call。
 * 行为开关通过 argv 传入，用于验证客户端的负向路径。
 */

import { appendFileSync } from 'node:fs'
import { createInterface } from 'node:readline'

const argv = process.argv.slice(2)
const flag = (name, fallback) => {
  const index = argv.indexOf(name)
  return index === -1 ? fallback : argv[index + 1]
}

const PROTOCOL = flag('--protocol-version', '2025-06-18')
const SLOW_INIT = Number(flag('--slow-initialize', '0'))
const STARTUP_STDERR = flag('--stderr', 'mcp-fixture ready')

if (argv.includes('--exit-on-start')) {
  process.stderr.write('mcp-fixture: refusing to start\n')
  process.exit(7)
}
if (argv.includes('--bad-json')) {
  process.stdout.write('this is not json\n')
  process.exit(0)
}

process.stderr.write(`${STARTUP_STDERR}\n`)

const TOOLS = [
  {
    name: 'echo',
    description: '回显传入的文本',
    inputSchema: {
      // 真实服务器常见带 $schema：验证原样透传后 Pi 仍能接受。
      $schema: 'http://json-schema.org/draft-07/schema#',
      type: 'object',
      properties: { text: { type: 'string' } },
      required: ['text'],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true },
  },
  {
    name: 'add',
    description: '两个整数相加',
    inputSchema: {
      type: 'object',
      properties: { a: { type: 'number' }, b: { type: 'number' } },
      required: ['a', 'b'],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true },
  },
  {
    name: 'fail',
    description: '总是返回工具级错误',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'slow',
    description: '延迟返回，用于超时/取消用例',
    inputSchema: {
      type: 'object',
      properties: { ms: { type: 'number' } },
      required: ['ms'],
      additionalProperties: false,
    },
  },
  {
    name: 'crash',
    description: '直接终止进程，模拟崩溃',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'image',
    description: '返回二进制内容块',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'server_ping',
    description: '反向向客户端发 ping，验证客户端处理服务器请求',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'sampling',
    description: '反向请求客户端采样，客户端应拒绝',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
]

// 无法限定成合法工具名的条目：客户端应跳过并登记诊断，而不是崩掉整个服务器。
if (argv.includes('--bad-tool-name')) {
  TOOLS.push({ name: '!!!', description: '非法工具名', inputSchema: { type: 'object', properties: {} } })
}

const cancelled = new Set()
const timers = new Map()
let nextClientRequestId = 9000
const clientPending = new Map()

/** 服务器 → 客户端请求；客户端必须回 result 或 error，否则这里会挂住。 */
function requestClient(method, params) {
  const id = nextClientRequestId
  nextClientRequestId += 1
  return new Promise((resolve, reject) => {
    clientPending.set(id, { resolve, reject })
    send({ jsonrpc: '2.0', id, method, params })
    setTimeout(() => {
      if (clientPending.delete(id)) reject(new Error(`client did not answer ${method}`))
    }, 2000).unref?.()
  })
}

function send(message) {
  process.stdout.write(`${JSON.stringify(message)}\n`)
}

function reply(id, result) {
  send({ jsonrpc: '2.0', id, result })
}

function replyError(id, code, message) {
  send({ jsonrpc: '2.0', id, error: { code, message } })
}

function toolResult(content, isError = false, structuredContent) {
  return {
    content,
    isError,
    ...(structuredContent === undefined ? {} : { structuredContent }),
  }
}

function callTool(id, params) {
  const name = params?.name
  const args = params?.arguments ?? {}
  // 可选落盘：E2E 用它证明「被拒绝的审批没有真的调用服务器」。
  if (process.env.MCU_FIXTURE_LOG) {
    appendFileSync(process.env.MCU_FIXTURE_LOG, `${String(name)}\n`, 'utf8')
  }
  switch (name) {
    case 'echo':
      reply(id, toolResult([{ type: 'text', text: String(args.text ?? '') }]))
      return
    case 'add': {
      const sum = Number(args.a) + Number(args.b)
      reply(id, toolResult([{ type: 'text', text: String(sum) }], false, { sum }))
      return
    }
    case 'fail':
      reply(id, toolResult([{ type: 'text', text: '工具执行失败：示例错误' }], true))
      return
    case 'slow': {
      const ms = Math.max(0, Number(args.ms ?? 0))
      const timer = setTimeout(() => {
        timers.delete(id)
        if (cancelled.delete(id)) {
          replyError(id, -32800, 'request cancelled')
          return
        }
        reply(id, toolResult([{ type: 'text', text: `waited ${ms}ms` }]))
      }, ms)
      timers.set(id, timer)
      return
    }
    case 'crash':
      process.exit(9)
      return
    case 'image':
      reply(id, toolResult([
        { type: 'text', text: '图片如下' },
        { type: 'image', mimeType: 'image/png', data: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==' },
        { type: 'resource', resource: { uri: 'file:///tmp/report.txt', text: '资源正文' } },
      ]))
      return
    case 'server_ping':
      requestClient('ping').then(
        () => reply(id, toolResult([{ type: 'text', text: 'client answered ping' }])),
        (error) => reply(id, toolResult([{ type: 'text', text: `client error: ${error.message}` }], true)),
      )
      return
    case 'sampling':
      requestClient('sampling/createMessage', { messages: [] }).then(
        () => reply(id, toolResult([{ type: 'text', text: 'client accepted sampling' }])),
        (error) => reply(id, toolResult([{ type: 'text', text: `rejected: ${error.code} ${error.message}` }])),
      )
      return
    default:
      replyError(id, -32602, `unknown tool: ${String(name)}`)
  }
}

const rl = createInterface({ input: process.stdin })
rl.on('line', (line) => {
  if (line.trim() === '') return
  let message
  try {
    message = JSON.parse(line)
  } catch {
    replyError(null, -32700, 'parse error')
    return
  }
  if (message.method === undefined) {
    const pending = clientPending.get(message.id)
    if (pending === undefined) return
    clientPending.delete(message.id)
    if (message.error !== undefined) {
      const error = new Error(message.error.message)
      error.code = message.error.code
      pending.reject(error)
    } else {
      pending.resolve(message.result)
    }
    return
  }
  const { id, method, params } = message
  if (id === undefined) {
    if (method === 'notifications/cancelled') {
      const requestId = params?.requestId
      cancelled.add(requestId)
      const timer = timers.get(requestId)
      if (timer !== undefined) {
        clearTimeout(timer)
        timers.delete(requestId)
      }
    }
    return
  }
  switch (method) {
    case 'initialize': {
      const respond = () => {
        reply(id, {
          protocolVersion: PROTOCOL,
          capabilities: { tools: { listChanged: false } },
          serverInfo: { name: 'mcu-fixture', version: '1.0.0' },
          instructions: '测试用 MCP 服务器',
        })
      }
      if (SLOW_INIT > 0) setTimeout(respond, SLOW_INIT)
      else respond()
      return
    }
    case 'ping':
      reply(id, {})
      return
    case 'tools/list':
      // 第一页给 3 个工具并带 cursor，第二页给剩余，覆盖分页路径。
      if (params?.cursor === 'page2') {
        reply(id, { tools: TOOLS.slice(3) })
      } else {
        reply(id, { tools: TOOLS.slice(0, 3), nextCursor: 'page2' })
      }
      return
    case 'tools/call':
      callTool(id, params)
      return
    default:
      replyError(id, -32601, `method not found: ${method}`)
  }
})

rl.on('close', () => {
  process.exit(0)
})
