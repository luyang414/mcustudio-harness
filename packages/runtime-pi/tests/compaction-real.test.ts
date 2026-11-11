/** 真实压缩路径：不依赖 entry_appended 合成事件。 */

import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { SemanticEventStore } from '@agent-desktop/event-store'
import { afterEach, describe, expect, it } from 'vitest'
import {
  findLastCompactionEntryId,
  openHostSession,
  type HostSessionHandle,
} from '../src/index.ts'
import { createFakeModel, type FakeModelHandle } from './fake-provider.ts'
import { descriptor, handlers } from './helpers.ts'

const roots: string[] = []
const handles: HostSessionHandle[] = []
const models: FakeModelHandle[] = []
const temp = (prefix: string) => {
  const root = mkdtempSync(join(tmpdir(), prefix))
  roots.push(root)
  return root
}

afterEach(() => {
  for (const handle of handles.splice(0)) handle.dispose()
  for (const model of models.splice(0)) model.dispose()
  for (const root of roots.splice(0)) {
    try {
      rmSync(root, { recursive: true, force: true })
    } catch {
      // 宿主删除保护可能拦截
    }
  }
})

describe('真实压缩：summaryRef 指向会话文件中的压缩条目', () => {
  it('达到阈值触发压缩后，context.compacted 带有效 summaryRef', async () => {
    // 压缩在“下一轮开始前”触发：先让模型发起一次工具调用，才会有下一轮。
    const fake = await createFakeModel([
      // usage 是压缩阈值的基线：真实 provider 会报告输入用量，夹具必须给出同等信号。
      { text: 'DONE', usage: { input: 9_000, totalTokens: 9_000 } },
      { text: 'DONE', usage: { input: 9_000, totalTokens: 9_000 } },
      { text: 'DONE', usage: { input: 9_000, totalTokens: 9_000 } },
      { text: 'SUMMARY' },
      { text: 'DONE' },
    ])
    models.push(fake)
    const root = temp('mcu-compact-')
    writeFileSync(join(root, 'main.c'), 'void main(void) {}\n', 'utf8')
    const sessionFile = join(root, 'session.jsonl')
    const events = SemanticEventStore.open(join(root, 'events'))
    const handle = await openHostSession({
      cwd: root,
      agentDir: join(root, 'agent'),
      sessionFile,
      sessionId: 's-compact',
      runId: 'run-compact',
      systemPrompt: 'You are a task agent.',
      modelRuntime: fake.runtime,
      model: fake.model,
      handlers: handlers(),
      sink: { append: (sessionId, type, payload) => events.append(sessionId, type, payload) },
      approval: { request: () => ({ status: 'approved' }) },
      descriptor: descriptor(),
      compaction: { enabled: true, reserveTokens: 500, keepRecentTokens: 100 },
    })
    handles.push(handle)

    // 多轮灌满上下文，再走 Pi 自己的自动压缩路径（真实写入会话文件、真实发事件）。
    await handle.session.prompt('x'.repeat(30_000))
    await handle.session.prompt('y'.repeat(30_000))
    await handle.session.prompt('z'.repeat(30_000))
    const internal = handle.session as unknown as { _runAutoCompaction: (reason: string, manual: boolean) => Promise<unknown> }
    await internal._runAutoCompaction('threshold', false)

    const compacted = events.read('s-compact')
      .filter((event) => event.type === 'context.compacted')
      .map((event) => event.payload as Record<string, unknown>)
    expect(compacted.length).toBeGreaterThan(0)
    const payload = compacted[compacted.length - 1]
    const entryId = findLastCompactionEntryId(sessionFile)
    expect(entryId).toBeDefined()
    expect(payload?.summaryRef).toBe(`${sessionFile}#${entryId}`)
    expect(readFileSync(sessionFile, 'utf8')).toContain(`"id":"${entryId}"`)
  })
})

describe('压缩条目查找', () => {
  it('从文件尾部找到最后一个 compaction 条目；没有则 undefined', async () => {
    const root = temp('mcu-compact-scan-')
    const file = join(root, 'session.jsonl')
    writeFileSync(file, [
      JSON.stringify({ type: 'message', id: 'm1' }),
      JSON.stringify({ type: 'compaction', id: 'cmp-1' }),
      JSON.stringify({ type: 'message', id: 'm2' }),
      JSON.stringify({ type: 'compaction', id: 'cmp-2' }),
    ].join('\n'), 'utf8')
    expect(findLastCompactionEntryId(file)).toBe('cmp-2')

    // 只读尾部时第一行可能被截断：解析失败应跳过，而不是放弃整次查找。
    expect(findLastCompactionEntryId(file, 40)).toBe('cmp-2')

    writeFileSync(file, JSON.stringify({ type: 'message', id: 'm1' }), 'utf8')
    expect(findLastCompactionEntryId(file)).toBeUndefined()
    expect(findLastCompactionEntryId(join(root, 'missing.jsonl'))).toBeUndefined()
  })
})
