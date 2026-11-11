import { describe, expect, it } from 'vitest'
import {
  LineDecoder,
  encodeMessage,
  isNotification,
  isRequest,
  isResponse,
  parseMessage,
} from '../src/protocol.ts'
import { McpError } from '../src/types.ts'

describe('MCP JSON-RPC 分帧', () => {
  it('区分请求/通知/响应，并保留原始字段', () => {
    const request = parseMessage('{"jsonrpc":"2.0","id":1,"method":"tools/list","params":{}}')
    expect(isRequest(request)).toBe(true)
    expect(isNotification(request)).toBe(false)
    expect(isResponse(request)).toBe(false)

    const notification = parseMessage('{"jsonrpc":"2.0","method":"notifications/initialized"}')
    expect(isNotification(notification)).toBe(true)
    expect(isRequest(notification)).toBe(false)

    const response = parseMessage('{"jsonrpc":"2.0","id":7,"result":{"tools":[]}}')
    expect(isResponse(response)).toBe(true)

    const failure = parseMessage('{"jsonrpc":"2.0","id":8,"error":{"code":-32601,"message":"nope"}}')
    expect(isResponse(failure)).toBe(true)
  })

  it.each([
    ['不是 JSON', 'not json'],
    ['缺 jsonrpc 版本', '{"id":1,"method":"tools/list"}'],
    ['请求 id 类型非法', '{"jsonrpc":"2.0","id":true,"method":"tools/list"}'],
    ['错误对象缺 message', '{"jsonrpc":"2.0","id":1,"error":{"code":-1}}'],
    ['既无 method 也无 result/error', '{"jsonrpc":"2.0","id":1}'],
  ])('拒绝非法消息：%s', (_name, line) => {
    expect(() => parseMessage(line)).toThrowError(McpError)
    try {
      parseMessage(line)
    } catch (error) {
      expect((error as McpError).code).toBe('invalid-message')
    }
  })

  it('编码后一行一条消息，内容里的换行被转义', () => {
    const text = encodeMessage({ jsonrpc: '2.0', id: 1, result: { text: 'a\nb' } })
    expect(text.endsWith('\n')).toBe(true)
    expect(text.trimEnd().includes('\n')).toBe(false)
    expect(parseMessage(text.trimEnd())).toBeDefined()
  })

  it('解码器支持分片、CRLF 与同包多行', () => {
    const decoder = new LineDecoder(1024)
    expect(decoder.push('{"jsonrpc":"2.0","id":1,"re')).toEqual([])
    expect(decoder.push('sult":{}}\r\n{"jsonrpc":"2.0","id":2,"result":{}}\n')).toEqual([
      '{"jsonrpc":"2.0","id":1,"result":{}}',
      '{"jsonrpc":"2.0","id":2,"result":{}}',
    ])
    expect(decoder.flush()).toBeUndefined()
  })

  it('未收完的行留在缓冲里，不提前解析', () => {
    const decoder = new LineDecoder(1024)
    expect(decoder.push('{"jsonrpc":"2.0","id":1,"result":{}}\n{"jsonrpc":"2.0"')).toHaveLength(1)
    expect(decoder.flush()).toBe('{"jsonrpc":"2.0"')
  })

  it('超长未换行消息直接判违规，不无限缓冲', () => {
    const decoder = new LineDecoder(16)
    expect(() => decoder.push('x'.repeat(20))).toThrowError(McpError)
    try {
      decoder.push('x'.repeat(20))
    } catch (error) {
      expect((error as McpError).code).toBe('message-too-large')
    }
  })

  it('上限按字节计算：多字节字符不会被少算', () => {
    // 40 个汉字 = 120 字节，字符数只有 40：只按字符数判断会放过它。
    const decoder = new LineDecoder(64)
    expect(() => decoder.push('汉'.repeat(40))).toThrowError(McpError)
  })

  it('预算内的短消息照常分行', () => {
    const decoder = new LineDecoder(64)
    expect(decoder.push('{"jsonrpc":"2.0","id":1,"result":{}}\n')).toHaveLength(1)
  })

  it('关闭时残留半条消息可被取出，用于登记截断', () => {
    const decoder = new LineDecoder(1024)
    decoder.push('{"jsonrpc":"2.0"')
    expect(decoder.flush()).toBe('{"jsonrpc":"2.0"')
    expect(decoder.flush()).toBeUndefined()
  })
})
