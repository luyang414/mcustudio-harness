import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import {
  applySessionState,
  migrateSessionStateIds,
  mutateSessionState,
  readSessionState,
  sessionStateFileFor,
  writeSessionState,
  type SessionState,
} from '../src/session-state.js'

const EMPTY: SessionState = { pinnedSessionIds: [], archivedSessionIds: [] }
const roots: string[] = []

function temporaryRoot(prefix: string): string {
  const root = mkdtempSync(join(tmpdir(), prefix))
  roots.push(root)
  return root
}

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

it('状态文件固定在 userData 根目录下的 session-state.json', () => {
  expect(sessionStateFileFor(join('root', 'user-data'))).toBe(join('root', 'user-data', 'session-state.json'))
})

it('迁移旧 workspaceId 前缀，保留未知前缀和会话后缀', () => {
  const root = temporaryRoot('mcu-session-state-migrate-')
  writeSessionState(root, {
    pinnedSessionIds: ['workspace-old:s1', 'workspace-unknown:s2'],
    archivedSessionIds: ['workspace-old:s3'],
  })
  migrateSessionStateIds(root, new Map([['workspace-old', 'workspace-new']]))
  expect(readSessionState(root)).toEqual({
    pinnedSessionIds: ['workspace-new:s1', 'workspace-unknown:s2'],
    archivedSessionIds: ['workspace-new:s3'],
  })
})

it('文件或目录缺失时回退空状态', () => {
  const root = temporaryRoot('session-state-default-')
  expect(readSessionState(root)).toEqual(EMPTY)
  expect(readSessionState(join(root, 'missing-user-data'))).toEqual(EMPTY)
})

it('损坏 JSON、非对象内容与非法字段回退空数组且不抛错', () => {
  const root = temporaryRoot('session-state-corrupt-')
  const file = sessionStateFileFor(root)
  writeFileSync(file, '{ not json', 'utf8')
  expect(readSessionState(root)).toEqual(EMPTY)
  writeFileSync(file, JSON.stringify(['not', 'an', 'object']), 'utf8')
  expect(readSessionState(root)).toEqual(EMPTY)
  writeFileSync(file, JSON.stringify({ pinnedSessionIds: 'w:s', archivedSessionIds: { id: 'w:a' } }), 'utf8')
  expect(readSessionState(root)).toEqual(EMPTY)
  writeFileSync(file, JSON.stringify({ pinnedSessionIds: null, archivedSessionIds: 42 }), 'utf8')
  expect(readSessionState(root)).toEqual(EMPTY)
})

it('缺失或非法的单个字段单独回退，合法字段保留', () => {
  const root = temporaryRoot('session-state-partial-')
  writeFileSync(sessionStateFileFor(root), JSON.stringify({ pinnedSessionIds: ['w:1'], archivedSessionIds: 'w:2' }), 'utf8')
  expect(readSessionState(root)).toEqual({ pinnedSessionIds: ['w:1'], archivedSessionIds: [] })
})

it('清洗非法会话 ID 与重复项，保留首次出现顺序', () => {
  const root = temporaryRoot('session-state-sanitize-')
  writeFileSync(sessionStateFileFor(root), JSON.stringify({
    pinnedSessionIds: ['w:1', '', 'no-colon', 7, null, {}, 'w:1', 'w:2', `${'x'.repeat(1025)}:`],
    archivedSessionIds: ['w:3', 'w:3', 'w:4'],
  }), 'utf8')
  expect(readSessionState(root)).toEqual({ pinnedSessionIds: ['w:1', 'w:2'], archivedSessionIds: ['w:3', 'w:4'] })
})

it('pinned 与 archived 交集时 archived 优先，从 pinned 剔除', () => {
  const root = temporaryRoot('session-state-overlap-')
  writeFileSync(sessionStateFileFor(root), JSON.stringify({
    pinnedSessionIds: ['w:1', 'w:2', 'w:3'],
    archivedSessionIds: ['w:2', 'w:3'],
  }), 'utf8')
  expect(readSessionState(root)).toEqual({ pinnedSessionIds: ['w:1'], archivedSessionIds: ['w:2', 'w:3'] })
})

it('单个集合最多保留 5000 条', () => {
  const root = temporaryRoot('session-state-limit-')
  const pinned = Array.from({ length: 5005 }, (_, index) => `p:${index}`)
  const archived = Array.from({ length: 5005 }, (_, index) => `a:${index}`)
  writeFileSync(sessionStateFileFor(root), JSON.stringify({ pinnedSessionIds: pinned, archivedSessionIds: archived }), 'utf8')
  const state = readSessionState(root)
  expect(state.pinnedSessionIds).toHaveLength(5000)
  expect(state.archivedSessionIds).toHaveLength(5000)
  expect(state.pinnedSessionIds[0]).toBe('p:0')
  expect(state.pinnedSessionIds.at(-1)).toBe('p:4999')
  expect(state.archivedSessionIds[0]).toBe('a:0')
  expect(state.archivedSessionIds.at(-1)).toBe('a:4999')
})

it('applySessionState 支持 pin/unpin/archive/unarchive 并维护互斥与置顶顺序', () => {
  const empty: SessionState = { pinnedSessionIds: [], archivedSessionIds: [] }

  let state = applySessionState(empty, 'pin', 'w:1')
  expect(state).toEqual({ pinnedSessionIds: ['w:1'], archivedSessionIds: [] })
  state = applySessionState(state, 'pin', 'w:2')
  expect(state).toEqual({ pinnedSessionIds: ['w:2', 'w:1'], archivedSessionIds: [] })
  // 重复 pin 应置顶而不是产生重复项。
  state = applySessionState(state, 'pin', 'w:1')
  expect(state).toEqual({ pinnedSessionIds: ['w:1', 'w:2'], archivedSessionIds: [] })
  state = applySessionState(state, 'unpin', 'w:2')
  expect(state).toEqual({ pinnedSessionIds: ['w:1'], archivedSessionIds: [] })
  state = applySessionState(state, 'archive', 'w:1')
  expect(state).toEqual({ pinnedSessionIds: [], archivedSessionIds: ['w:1'] })
  state = applySessionState(state, 'archive', 'w:3')
  expect(state).toEqual({ pinnedSessionIds: [], archivedSessionIds: ['w:3', 'w:1'] })
  // 重复 archive 应置顶而不是产生重复项。
  state = applySessionState(state, 'archive', 'w:1')
  expect(state).toEqual({ pinnedSessionIds: [], archivedSessionIds: ['w:1', 'w:3'] })
  state = applySessionState(state, 'unarchive', 'w:3')
  expect(state).toEqual({ pinnedSessionIds: [], archivedSessionIds: ['w:1'] })
  // pin 已归档会话时从 archived 移除。
  state = applySessionState(state, 'pin', 'w:1')
  expect(state).toEqual({ pinnedSessionIds: ['w:1'], archivedSessionIds: [] })
  expect(empty).toEqual({ pinnedSessionIds: [], archivedSessionIds: [] })
})

it('applySessionState 不修改入参，并在置顶时保持 5000 上限', () => {
  const pinnedSessionIds = Array.from({ length: 5000 }, (_, index) => `w:${index}`)
  const before: SessionState = { pinnedSessionIds, archivedSessionIds: ['w:old'] }
  const after = applySessionState(before, 'pin', 'w:new')
  expect(before.pinnedSessionIds).toHaveLength(5000)
  expect(after.pinnedSessionIds).toHaveLength(5000)
  expect(after.pinnedSessionIds[0]).toBe('w:new')
  expect(after.pinnedSessionIds).not.toContain('w:4999')
})

it('writeSessionState 创建目录、原子落盘并可重读', () => {
  const root = temporaryRoot('session-state-write-')
  const userDataPath = join(root, 'nested', 'user-data')
  writeSessionState(userDataPath, { pinnedSessionIds: ['w:2', 'w:1'], archivedSessionIds: ['w:3'] })
  const file = sessionStateFileFor(userDataPath)
  expect(existsSync(file)).toBe(true)
  expect(existsSync(`${file}.tmp`)).toBe(false)
  expect(readSessionState(userDataPath)).toEqual({ pinnedSessionIds: ['w:2', 'w:1'], archivedSessionIds: ['w:3'] })
  expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual({ pinnedSessionIds: ['w:2', 'w:1'], archivedSessionIds: ['w:3'] })
})

it('writeSessionState 落盘前清洗非法项与交集', () => {
  const root = temporaryRoot('session-state-write-sanitize-')
  writeSessionState(root, {
    pinnedSessionIds: ['w:1', 'bad', 'w:1', 'w:2'],
    archivedSessionIds: ['w:2'],
  })
  expect(readSessionState(root)).toEqual({ pinnedSessionIds: ['w:1'], archivedSessionIds: ['w:2'] })
  expect(JSON.parse(readFileSync(sessionStateFileFor(root), 'utf8'))).toEqual({
    pinnedSessionIds: ['w:1'],
    archivedSessionIds: ['w:2'],
  })
})

it('mutateSessionState 读-改-写并持久化每次结果', () => {
  const root = temporaryRoot('session-state-mutate-')
  expect(mutateSessionState(root, 'pin', 'w:a')).toEqual({ pinnedSessionIds: ['w:a'], archivedSessionIds: [] })
  expect(mutateSessionState(root, 'pin', 'w:b')).toEqual({ pinnedSessionIds: ['w:b', 'w:a'], archivedSessionIds: [] })
  expect(mutateSessionState(root, 'archive', 'w:a')).toEqual({ pinnedSessionIds: ['w:b'], archivedSessionIds: ['w:a'] })
  expect(readSessionState(root)).toEqual({ pinnedSessionIds: ['w:b'], archivedSessionIds: ['w:a'] })
  expect(mutateSessionState(root, 'unarchive', 'w:a')).toEqual({ pinnedSessionIds: ['w:b'], archivedSessionIds: [] })
  expect(mutateSessionState(root, 'unpin', 'w:b')).toEqual(EMPTY)
  expect(readSessionState(root)).toEqual(EMPTY)
})
