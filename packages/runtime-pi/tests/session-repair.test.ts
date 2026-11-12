/** S6：中断会话尾部悬空 toolCall 的协议配对修复。 */

import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { SessionManager } from '@earendil-works/pi-coding-agent'
import { afterEach, describe, expect, it } from 'vitest'
import { repairDanglingToolResults } from '../src/session.ts'

const roots: string[] = []

afterEach(() => {
  for (const root of roots.splice(0)) {
    try {
      rmSync(root, { recursive: true, force: true })
    } catch {
      // 宿主删除保护可能拦截
    }
  }
})

describe('会话尾部修复', () => {
  it('只补缺失的 toolResult，并把结果标明为未知错误', () => {
    const root = mkdtempSync(join(tmpdir(), 'mcu-session-repair-'))
    roots.push(root)
    mkdirSync(join(root, 'agent'), { recursive: true })
    const file = join(root, 'agent', 'session.jsonl')
    const manager = SessionManager.open(file)
    manager.appendMessage({
      role: 'user',
      content: [{ type: 'text', text: 'fix it' }],
      timestamp: Date.now(),
    } as never)
    manager.appendMessage({
      role: 'assistant',
      content: [{
        type: 'toolCall',
        id: 'call-1',
        name: 'edit_file',
        arguments: { path: 'src/app.js' },
      }],
      api: 'anthropic-messages',
      provider: 'fake',
      model: 'fake',
      usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
      stopReason: 'toolUse',
      timestamp: Date.now(),
    } as never)
    expect(repairDanglingToolResults(manager)).toBe(1)
    const messages = manager.buildSessionContext().messages as readonly unknown[]
    const repaired = messages.find((message) => {
      const record = message as { role?: unknown; toolCallId?: unknown; isError?: unknown }
      return record.role === 'toolResult' && record.toolCallId === 'call-1'
    }) as { isError?: unknown } | undefined
    expect(repaired?.isError).toBe(true)
    expect(repairDanglingToolResults(manager)).toBe(0)
  })
})
