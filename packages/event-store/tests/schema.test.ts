import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  canonicalJson,
  CURRENT_EVENT_SCHEMA_VERSION,
  EventStoreError,
  replaySession,
  SemanticEventStore,
  sha256,
} from '../src/index.ts'

const roots: string[] = []

function temp(prefix: string): string {
  const root = mkdtempSync(join(tmpdir(), prefix))
  roots.push(root)
  return root
}

afterEach(() => {
  for (const root of roots.splice(0)) {
    try {
      rmSync(root, { recursive: true, force: true })
    } catch {
      // 宿主删除保护可能拦截
    }
  }
})

interface LegacyInput {
  seq?: number
  type?: string
  schemaVersion?: unknown
  payload?: unknown
  prevHash?: string
}

/** 写一条"历史版本"事件：hash 覆盖写入时的全部字段（不含 hash）。 */
function writeRawLine(dir: string, sessionId: string, input: LegacyInput = {}): string {
  mkdirSync(join(dir, sessionId), { recursive: true })
  const body: Record<string, unknown> = {
    sessionId,
    seq: input.seq ?? 1,
    ts: '2026-11-10T00:00:00.000Z',
    type: input.type ?? 'run.started',
    payload: input.payload ?? { runId: 'run-legacy' },
    prevHash: input.prevHash ?? 'genesis',
  }
  if (input.schemaVersion !== undefined) body.schemaVersion = input.schemaVersion
  const line = canonicalJson({ ...body, hash: sha256(canonicalJson(body)) })
  const file = join(dir, sessionId, 'events.jsonl')
  writeFileSync(file, `${line}\n`, 'utf8')
  return file
}

function readLines(file: string): string[] {
  return readFileSync(file, 'utf8').split('\n').filter((line) => line.length > 0)
}

describe('事件 schema 升级链', () => {
  it('v1 旧日志逐字节不变，读取升级到当前版本，可 verify 与回放', () => {
    const root = temp('mcu-evt-')
    const file = writeRawLine(root, 's1')
    const legacyBytes = readFileSync(file)

    const store = SemanticEventStore.open(root)
    const beforeAppend = store.read('s1')
    expect(beforeAppend).toHaveLength(1)
    expect(beforeAppend[0]?.schemaVersion).toBe(CURRENT_EVENT_SCHEMA_VERSION)
    expect(readFileSync(file).equals(legacyBytes)).toBe(true)

    store.append('s1', 'run.state_changed', { runId: 'run-legacy', from: 'running', to: 'done' }, { ts: '2026-11-10T00:00:01.000Z' })
    const lines = readLines(file)
    expect(lines[0]).toBe(legacyBytes.toString('utf8').trim())
    expect(JSON.parse(lines[1] ?? '{}')).toMatchObject({ schemaVersion: CURRENT_EVENT_SCHEMA_VERSION })

    const report = store.verify('s1')
    expect(report.ok).toBe(true)
    expect(report.count).toBe(2)
    const replay = replaySession(store, 's1')
    expect(replay.summary.count).toBe(2)
    expect(replay.summary.finalState).toBe('done')
  })

  it('未来版本（跳版本）显式拒绝，且不破坏既有文件', () => {
    const root = temp('mcu-evt-')
    const file = writeRawLine(root, 's1', { schemaVersion: 4 })
    const before = readFileSync(file)
    const store = SemanticEventStore.open(root)
    expect(() => store.read('s1')).toThrow(EventStoreError)
    expect(() => store.read('s1')).toThrow(/unsupported-version|newer than supported/)
    const report = store.verify('s1')
    expect(report.ok).toBe(false)
    expect(report.reason).toContain('unsupported-version')
    expect(readFileSync(file).equals(before)).toBe(true)
  })

  it.each([0, 1.5, '2', null])('非法版本 %s 被拒绝', (version) => {
    const root = temp('mcu-evt-')
    writeRawLine(root, 's1', { schemaVersion: version })
    const store = SemanticEventStore.open(root)
    expect(() => store.read('s1')).toThrow(/schema-invalid|invalid schemaVersion/)
    expect(store.verify('s1').ok).toBe(false)
  })

  it('未知事件类型显式守卫，不静默忽略', () => {
    const root = temp('mcu-evt-')
    writeRawLine(root, 's1', { type: 'tool.exfiltrated' })
    const store = SemanticEventStore.open(root)
    expect(() => store.read('s1')).toThrow(/unknown event type/)
    expect(store.verify('s1').reason).toContain('unknown-event-type')
  })

  it('未来版本日志拒绝后续追加，且文件字节不变', () => {
    const root = temp('mcu-evt-')
    const file = writeRawLine(root, 's1', { schemaVersion: 4 })
    const before = readFileSync(file)
    const store = SemanticEventStore.open(root)
    expect(() => store.append('s1', 'run.started', { runId: 'r2' })).toThrow(/newer than supported/)
    expect(readFileSync(file).equals(before)).toBe(true)
    expect(store.verify('s1').ok).toBe(false)
  })

  it('ignorable 吸收扩展字段并校验格式', () => {
    const root = temp('mcu-evt-')
    const store = SemanticEventStore.open(root)
    const event = store.append('s1', 'error', { runId: 'r1', code: 'x', futureField: 1 }, { ignorable: ['futureField'] })
    expect(event.ignorable).toEqual(['futureField'])
    expect(store.read('s1')[0]?.ignorable).toEqual(['futureField'])
    expect(() => store.append('s1', 'error', {}, { ignorable: [] })).toThrow(/ignorable/)
    expect(() => store.append('s1', 'error', {}, { ignorable: ['a', 'a'] })).toThrow(/duplicates/)
  })
})
