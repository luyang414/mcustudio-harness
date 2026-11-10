import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { EventStoreError, SemanticEventStore } from '../src/index.ts'

const roots: string[] = []

function openStore(): { store: SemanticEventStore; root: string } {
  const root = mkdtempSync(join(tmpdir(), 'mcu-events-'))
  roots.push(root)
  return { store: SemanticEventStore.open(root), root }
}

afterEach(() => {
  for (const root of roots.splice(0)) {
    try {
      rmSync(root, { recursive: true, force: true })
    } catch {
      // 宿主沙箱可能拦截删除；临时目录留给系统清理
    }
  }
})

describe('SemanticEventStore: 追加与游标', () => {
  it('seq 从 1 单调递增，哈希链逐条衔接', () => {
    const { store } = openStore()
    const first = store.append('s1', 'run.started', { runId: 'r1' }, { ts: '2026-11-10T00:00:00.000Z' })
    const second = store.append('s1', 'model.requested', { model: 'claude' }, { ts: '2026-11-10T00:00:01.000Z' })
    expect(first.seq).toBe(1)
    expect(first.prevHash).toBe('genesis')
    expect(second.seq).toBe(2)
    expect(second.prevHash).toBe(first.hash)
    expect(store.read('s1')).toHaveLength(2)
  })

  it('游标只返回未消费事件', () => {
    const { store } = openStore()
    store.append('s1', 'run.started', {})
    store.append('s1', 'tool.dispatched', { tool: 'read' })
    store.append('s1', 'tool.completed', { tool: 'read' })
    const rest = store.read('s1', { sessionId: 's1', seq: 1 })
    expect(rest.map((event) => event.seq)).toEqual([2, 3])
    expect(() => store.read('s1', { sessionId: 'other', seq: 0 })).toThrow(EventStoreError)
  })

  it('session 之间互不干扰，索引记录最后状态', () => {
    const { store, root } = openStore()
    store.append('a', 'run.started', { runId: 'a' })
    store.append('b', 'run.started', { runId: 'b' })
    store.append('b', 'run.state_changed', { runId: 'b', from: 'running', to: 'done' })
    expect(store.read('a')).toHaveLength(1)
    expect(store.read('b')).toHaveLength(2)
    const index = JSON.parse(readFileSync(join(root, 'b', 'index.json'), 'utf8')) as { lastSeq: number; count: number }
    expect(index.lastSeq).toBe(2)
    expect(index.count).toBe(2)
  })
})

describe('SemanticEventStore: 完整性', () => {
  it('干净日志 verify 通过', () => {
    const { store } = openStore()
    store.append('s1', 'run.started', {})
    store.append('s1', 'run.state_changed', { from: 'running', to: 'awaiting_verification' })
    expect(store.verify('s1')).toMatchObject({ ok: true, count: 2, truncatedTail: false })
  })

  it('负向：篡改 payload 在对应下标被检出', () => {
    const { store, root } = openStore()
    store.append('s1', 'run.started', {})
    store.append('s1', 'tool.completed', { ok: true })
    const file = join(root, 's1', 'events.jsonl')
    const lines = readFileSync(file, 'utf8').trim().split('\n')
    lines[1] = (lines[1] ?? '').replace('"ok":true', '"ok":false')
    writeFileSync(file, `${lines.join('\n')}\n`, 'utf8')
    const report = store.verify('s1')
    expect(report.ok).toBe(false)
    expect(report.brokenAt).toBe(1)
    expect(report.reason).toBe('hash mismatch')
  })

  it('负向：删除中间行 -> seq 缺口', () => {
    const { store, root } = openStore()
    for (const type of ['run.started', 'tool.dispatched', 'tool.completed'] as const) store.append('s1', type, {})
    const file = join(root, 's1', 'events.jsonl')
    const lines = readFileSync(file, 'utf8').trim().split('\n')
    writeFileSync(file, `${lines[0]}\n${lines[2]}\n`, 'utf8')
    const report = store.verify('s1')
    expect(report.ok).toBe(false)
    expect(report.reason).toContain('seq gap')
  })

  it('半行尾部被标记，下一次追加前自动修复', () => {
    const { store, root } = openStore()
    store.append('s1', 'run.started', {})
    store.append('s1', 'tool.dispatched', { tool: 'read' })
    const file = join(root, 's1', 'events.jsonl')
    const text = readFileSync(file, 'utf8')
    writeFileSync(file, text.slice(0, -5), 'utf8')
    const report = store.verify('s1')
    expect(report.truncatedTail).toBe(true)
    expect(store.read('s1')).toHaveLength(1)
    const next = store.append('s1', 'run.state_changed', { from: 'running', to: 'done' })
    expect(next.seq).toBe(2)
    expect(store.verify('s1')).toMatchObject({ ok: true, count: 2, truncatedTail: false })
  })
})

describe('SemanticEventStore: 跨进程与签名', () => {
  it('两个实例交替追加，seq 仍连续', () => {
    const root = mkdtempSync(join(tmpdir(), 'mcu-events-'))
    roots.push(root)
    const a = SemanticEventStore.open(root)
    const b = SemanticEventStore.open(root)
    a.append('s1', 'run.started', {})
    b.append('s1', 'tool.dispatched', {})
    a.append('s1', 'tool.completed', {})
    b.append('s1', 'run.state_changed', { to: 'done' })
    expect(a.read('s1').map((event) => event.seq)).toEqual([1, 2, 3, 4])
    expect(a.verify('s1').ok).toBe(true)
  })

  it('签名：篡改 sig 被检出，无密钥读取仍可校验哈希链', () => {
    const root = mkdtempSync(join(tmpdir(), 'mcu-events-'))
    roots.push(root)
    const signed = SemanticEventStore.open(root, { signingKey: 'k1' })
    signed.append('s1', 'run.started', {})
    expect(signed.read('s1')[0]?.sig).toHaveLength(64)
    expect(signed.verify('s1').ok).toBe(true)
    expect(SemanticEventStore.open(root).verify('s1').ok).toBe(true)

    const file = join(root, 's1', 'events.jsonl')
    const event = JSON.parse(readFileSync(file, 'utf8').trim()) as { sig: string }
    writeFileSync(file, `${JSON.stringify({ ...event, sig: '0'.repeat(64) })}\n`, 'utf8')
    expect(signed.verify('s1').reason).toBe('signature mismatch')
  })

  it('畸形 sig 返回 signature mismatch 而不是抛异常', () => {
    const root = mkdtempSync(join(tmpdir(), 'mcu-events-'))
    roots.push(root)
    const signed = SemanticEventStore.open(root, { signingKey: 'k1' })
    signed.append('s1', 'run.started', {})
    const file = join(root, 's1', 'events.jsonl')
    const event = JSON.parse(readFileSync(file, 'utf8').trim()) as { sig: string }
    writeFileSync(file, `${JSON.stringify({ ...event, sig: 'é'.repeat(64) })}\n`, 'utf8')
    expect(signed.verify('s1')).toMatchObject({ ok: false, reason: 'signature mismatch' })
  })

  it('双进程并发追加：seq 连续且链完整', () => {
    const root = mkdtempSync(join(tmpdir(), 'mcu-events-'))
    roots.push(root)
    const store = SemanticEventStore.open(root)
    for (let i = 0; i < 5; i += 1) store.append('s1', 'error', { writer: 'parent', i })
    const script = join(root, 'child.mjs')
    const source = new URL('../src/index.ts', import.meta.url).href
    writeFileSync(
      script,
      `import { SemanticEventStore } from ${JSON.stringify(source)}\n` +
        "const store = SemanticEventStore.open(process.argv[2])\n" +
        "for (let i = 0; i < 10; i += 1) store.append('s1', 'error', { writer: 'child', i })\n",
      'utf8',
    )
    execFileSync(process.execPath, ['--import', 'tsx', script, root], { stdio: 'ignore' })
    for (let i = 0; i < 5; i += 1) store.append('s1', 'error', { writer: 'parent', i })
    const events = store.read('s1')
    expect(events.map((event) => event.seq)).toEqual(Array.from({ length: 20 }, (_, index) => index + 1))
    expect(store.verify('s1')).toMatchObject({ ok: true, count: 20 })
  })

  it('过期锁文件会被清理并继续追加', () => {
    const root = mkdtempSync(join(tmpdir(), 'mcu-events-'))
    roots.push(root)
    const store = SemanticEventStore.open(root)
    store.append('s1', 'run.started', {})
    const lock = join(root, 's1', 'events.lock')
    writeFileSync(lock, 'stale', 'utf8')
    const old = new Date(Date.now() - 30_000)
    utimesSync(lock, old, old)
    const event = store.append('s1', 'error', { code: 'x' })
    expect(event.seq).toBe(2)
    expect(store.verify('s1').ok).toBe(true)
  })
})

describe('SemanticEventStore: 输入校验', () => {
  it('未知事件类型被拒绝', () => {
    const { store } = openStore()
    // @ts-expect-error 故意非法类型
    expect(() => store.append('s1', 'run.finished', {})).toThrow(EventStoreError)
  })

  it('非 JSON 值被拒绝（BigInt / Date / undefined）', () => {
    const { store } = openStore()
    expect(() => store.append('s1', 'error', { value: 1n })).toThrow(TypeError)
    expect(() => store.append('s1', 'error', { value: new Date() })).toThrow(TypeError)
    expect(() => store.append('s1', 'error', { value: undefined })).toThrow(TypeError)
    expect(() => store.append('s1', 'error', { value: Number.NaN })).toThrow(TypeError)
  })

  it('非法 sessionId 被拒绝（路径穿越）', () => {
    const { store } = openStore()
    expect(() => store.append('../escape', 'run.started', {})).toThrow(EventStoreError)
    expect(() => store.read('a/b')).toThrow(EventStoreError)
  })
})
