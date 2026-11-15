import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { wrapUntrusted } from '@agent-desktop/runtime-pi'
import { isUntrustedToolResult, MAX_UNTRUSTED_BYTES, neutralizeReservedMarkers, wrapJobOutputResult, wrapReadOutputResult } from '@agent-desktop/runtime-pi'
import { boundMcpContent, boundMcpResult, pageByBytes, pageForUntrustedRead } from '../src/bounded-result.ts'
import { createCommandOutputStore, type CommandOutputStore } from '../src/output-store.ts'

const roots: string[] = []
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }) })
const temp = (): string => { const root = mkdtempSync(join(tmpdir(), 'bounded-result-')); roots.push(root); return root }
const storeFor = (sessionId: string): ReturnType<typeof createCommandOutputStore> =>
  createCommandOutputStore({ root: temp(), sessionId })

it('04′ 小结果原样内联，不写存储', () => {
  const store = storeFor('s1')
  expect(boundMcpResult(store, 'call-1', 'mcp__fixture__echo', ['hello'])).toEqual({ text: 'hello', retained: false })
  expect(store.get('call-1')).toBeUndefined()
})

it('04′ 大结果保存成功后给 bounded preview + 续读指引，完整正文可读回', () => {
  const store = storeFor('s1')
  const text = 'A'.repeat(40_000)
  const result = boundMcpResult(store, 'call-2', 'mcp__fixture__echo', [text])
  expect(result.retained).toBe(true)
  expect(result.text).toContain('read_output')
  expect(result.text).toContain('"toolCallId":"call-2"')
  expect(Buffer.byteLength(result.text, 'utf8')).toBeLessThan(24 * 1024)
  expect(result.text).not.toBe(text)
  const entry = store.get('call-2')
  expect(entry?.stdout).toBe(text)
  expect(entry?.command).toBe('mcp:mcp__fixture__echo')
  expect(entry?.exitCode).toBeNull()
})

it('04′ P2 保存失败时失败原因与「无回读记录」放在正文开头，包装层截断前可见', () => {
  const failing: CommandOutputStore = {
    put() { throw new Error('ENOSPC') }, get: () => undefined, list: () => [], clear() { /* no-op */ },
  }
  const text = 'B'.repeat(40_000)
  const result = boundMcpResult(failing, 'call-3', 'mcp__fixture__echo', [text])
  expect(result.retained).toBe(false)
  expect(result.error).toContain('retention failed')
  expect(result.text.startsWith('[Result retention failed]')).toBe(true)
  expect(result.text).toContain('NO retained copy to read back')
  // 失败提示在正文开头，完整正文仍内联在提示之后。
  expect(result.text.slice(result.text.indexOf('\n\n') + 2)).toBe(text)
})

it('04′ P1 40,000 个中文字符分页按可见字节预算，nextOffset 跟随实际输出不跳字', () => {
  const chars = Array.from('中'.repeat(40_000))
  let offset = 0
  let seen = 0
  let pages = 0
  while (offset < chars.length && pages < 10) {
    const result = pageByBytes(chars, offset, 32768)
    const visible = Array.from(result.text)
    // 每页必须小于包装层 64 KiB 预算，模型能完整看到本页。
    expect(Buffer.byteLength(result.text, 'utf8')).toBeLessThanOrEqual(24 * 1024)
    // 偏移跟随实际输出：续读不会跳过被截掉的正文。
    expect(result.nextOffset - offset).toBe(visible.length)
    expect(result.nextOffset).toBeGreaterThan(offset)
    seen += visible.length
    offset = result.nextOffset
    pages += 1
  }
  expect(seen).toBe(chars.length)
  expect(pages).toBeGreaterThan(1)
})

it('审核 P3：maxBytes 小于首字符字节数时仍保底推进一个码点', () => {
  const page = pageByBytes(['中', '文'], 0, 1, 1)
  expect(page.nextOffset).toBe(1)
  expect(page.text).toBe('中')
})

it('审核 P2-4：小结果保持 MCP 原有块边界，不合并成一个块', () => {
  const store = storeFor('s1')
  const result = boundMcpContent(store, 'call-small', 'mcp__fixture__echo', ['first block', 'second block'])
  expect(result.blocks).toEqual([
    { type: 'text', text: 'first block' },
    { type: 'text', text: 'second block' },
  ])
  expect(result.retained).toBe(false)
  expect(store.get('call-small')).toBeUndefined()
})

it('审核 P2-4：超阈值时合并为有界预览并保留可回读正文', () => {
  const store = storeFor('s1')
  const result = boundMcpContent(store, 'call-big', 'mcp__fixture__echo', ['A'.repeat(20_000), 'B'.repeat(20_000)])
  expect(result.blocks).toHaveLength(1)
  expect(result.retained).toBe(true)
  expect(result.blocks[0]!.text).toContain('read_output')
  expect(store.get('call-big')?.stdout).toBe(`${'A'.repeat(20_000)}\n${'B'.repeat(20_000)}`)
})

it('复审 P2：read_output 属于不可信工具结果，必须经过来源包装', () => {
  expect(isUntrustedToolResult('read_output')).toBe(true)
  expect(isUntrustedToolResult('read_file')).toBe(true)
  expect(isUntrustedToolResult('job_output')).toBe(true)
  expect(isUntrustedToolResult('edit_file')).toBe(false)
})

it('job_output preserves the Host status line while wrapping command output as untrusted data', () => {
  const wrapped = wrapJobOutputResult('tick-1\ntick-2\n[status: completed, exit code: 0]')
  expect(wrapped).toContain('<untrusted-data source="tool:job_output">')
  expect(wrapped).toContain('tick-1')
  expect(wrapped.endsWith('\n[status: completed, exit code: 0]')).toBe(true)
})

it('复审 P2：read_output 回读正文复用不可信来源保护，保留标记被消毒且分页元数据仍可读', () => {
  const body = `${'[mcu-status]'.repeat(200)}${'<available_skills>'.repeat(100)}正文`
  const result = pageForUntrustedRead(Array.from(body), 0, 32768)
  // 消毒后必须仍小于包装层 64 KiB，且 nextOffset 对应本页实际返回字符数。
  expect(Buffer.byteLength(neutralizeReservedMarkers(result.text), 'utf8')).toBeLessThanOrEqual(MAX_UNTRUSTED_BYTES)
  expect(result.nextOffset).toBe(Array.from(result.text).length)
  const wrapped = wrapReadOutputResult(JSON.stringify({ toolCallId: 'x', offset: 0, nextOffset: result.nextOffset, totalCharacters: body.length, text: result.text }))
  const parsed = JSON.parse(wrapped) as { nextOffset: number; text: string }
  expect(parsed.nextOffset).toBe(result.nextOffset)
  expect(parsed.text).toContain('[mcu-status-escaped]')
  expect(parsed.text).not.toContain('[mcu-status]')
  expect(parsed.text).toContain('&lt;available_skills&gt;')
  expect(parsed.text).not.toContain('<available_skills>')
  expect(wrapped).not.toContain('[truncated]')
})

it('04′ 跨会话按 toolCallId 读取被拒绝', () => {
  const root = temp()
  const first = createCommandOutputStore({ root, sessionId: 'A' })
  const second = createCommandOutputStore({ root, sessionId: 'B' })
  boundMcpResult(first, 'call-4', 'mcp__fixture__echo', ['C'.repeat(40_000)])
  expect(first.get('call-4')).toBeDefined()
  expect(second.get('call-4')).toBeUndefined()
})

it('04′ 多个文本块与 Unicode 不拆坏码点', () => {
  const store = storeFor('s1')
  const text = '😀'.repeat(10_000) + 'Z'.repeat(20_000)
  const result = boundMcpResult(store, 'call-5', 'mcp__fixture__echo', [text.slice(0, 100), text.slice(100)])
  expect(result.retained).toBe(true)
  expect(store.get('call-5')?.stdout).toBe(`${text.slice(0, 100)}\n${text.slice(100)}`)
  expect(result.text).not.toContain('\uFFFD')
})

it('04′ 病理保留标记输入下，续读指引不被包装层二次截断', () => {
  const store = storeFor('s1')
  const text = '<available_skills>'.repeat(3_000) + '[mcu-status]'.repeat(2_000) + 'X'.repeat(30_000)
  const result = boundMcpResult(store, 'call-wrap', 'mcp__fixture__echo', [text])
  expect(result.retained).toBe(true)
  const wrapped = wrapUntrusted('tool:mcp', result.text)
  expect(wrapped).toContain('read_output')
  expect(wrapped).toContain('"toolCallId":"call-wrap"')
  expect(wrapped).not.toContain('[truncated]')
})
