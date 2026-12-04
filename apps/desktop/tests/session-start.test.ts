import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { bestHistoricalSessionId, codingStartupTarget, lastSessionIdFor } from '../src/session-start.js'

it('选择最近更新的非空历史会话，跳过空会话', () => {
  const root = mkdtempSync(join(tmpdir(), 'mcu-session-start-'))
  try {
    const config = join(root, '.mcu-desktop', 'config')
    mkdirSync(config, { recursive: true })
    writeFileSync(join(config, 'sessions.json'), JSON.stringify([
      { id: 'old-chat', name: '旧对话', updatedAt: 100, blank: false },
      { id: 'new-blank', name: '新空会话', updatedAt: 300, blank: true },
      { id: 'new-chat', name: '新对话', updatedAt: 200, blank: false },
    ]), 'utf8')
    expect(lastSessionIdFor(join(root, '.mcu-desktop'))).toBe('new-chat')
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

it('跨工作区选择最近的非空历史会话并返回 DSH 复合 id', () => {
  const rootA = mkdtempSync(join(tmpdir(), 'mcu-session-start-a-'))
  const rootB = mkdtempSync(join(tmpdir(), 'mcu-session-start-b-'))
  try {
    mkdirSync(join(rootA, '.mcu-desktop', 'config'), { recursive: true })
    mkdirSync(join(rootB, '.mcu-desktop', 'config'), { recursive: true })
    writeFileSync(join(rootA, '.mcu-desktop', 'config', 'sessions.json'), JSON.stringify([
      { id: 'a-old', name: 'A 旧', updatedAt: 100, blank: false },
      { id: 'a-blank', name: 'A 空', updatedAt: 500, blank: true },
    ]), 'utf8')
    writeFileSync(join(rootB, '.mcu-desktop', 'config', 'sessions.json'), JSON.stringify([
      { id: 'b-new', name: 'B 新', updatedAt: 300, blank: false },
    ]), 'utf8')
    expect(bestHistoricalSessionId([
      { workspaceId: 'workspace-a', path: rootA, stateRoot: join(rootA, '.mcu-desktop') },
      { workspaceId: 'workspace-b', path: rootB, stateRoot: join(rootB, '.mcu-desktop') },
    ])).toBe('workspace-b:b-new')
  } finally {
    rmSync(rootA, { recursive: true, force: true })
    rmSync(rootB, { recursive: true, force: true })
  }
})

it('无会话索引或只有空会话时返回 undefined', () => {
  const root = mkdtempSync(join(tmpdir(), 'mcu-session-start-empty-'))
  try {
    expect(lastSessionIdFor(join(root, '.mcu-desktop'))).toBeUndefined()
    const config = join(root, '.mcu-desktop', 'config')
    mkdirSync(config, { recursive: true })
    writeFileSync(join(config, 'sessions.json'), JSON.stringify([{ id: 'blank', name: '空', updatedAt: 1, blank: true }]), 'utf8')
    expect(lastSessionIdFor(join(root, '.mcu-desktop'))).toBeUndefined()
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

it('恢复选择跳过本工作区的归档会话，全部归档时要求 Host 准备新会话', () => {
  const root = mkdtempSync(join(tmpdir(), 'mcu-session-start-archived-'))
  try {
    const stateRoot = join(root, '.mcu-desktop')
    const config = join(stateRoot, 'config')
    mkdirSync(config, { recursive: true })
    const index = join(config, 'sessions.json')
    writeFileSync(index, JSON.stringify([
      { id: 'desktop-session', name: 'Archived', updatedAt: 200, blank: false },
      { id: 'active', name: 'Active', updatedAt: 100, blank: false },
    ]), 'utf8')
    const archives = new Set(['w:desktop-session', 'another:active'])
    const workspace = { workspaceId: 'w', path: root, stateRoot }
    expect(bestHistoricalSessionId([workspace], archives)).toBe('w:active')
    expect(codingStartupTarget(stateRoot, 'w', archives, 'desktop-session')).toEqual({ sessionId: 'active' })
    expect(codingStartupTarget(stateRoot, 'w', archives, 'explicit')).toEqual({ sessionId: 'explicit', createInitialSession: true })

    archives.add('w:active')
    expect(bestHistoricalSessionId([workspace], archives)).toBeUndefined()
    expect(codingStartupTarget(stateRoot, 'w', archives)).toEqual({ sessionId: expect.stringMatching(/^[\da-f-]{36}$/u), createInitialSession: true })

    writeFileSync(index, JSON.stringify([{ id: 'blank', name: 'Blank', updatedAt: 100, blank: true },
      { id: 'desktop-session', name: 'Archived', updatedAt: 200, blank: false }]), 'utf8')
    expect(codingStartupTarget(stateRoot, 'w', archives)).toEqual({ sessionId: 'blank' })
    writeFileSync(index, '[]', 'utf8')
    expect(codingStartupTarget(stateRoot, 'w', archives, 'explicit')).toEqual({ sessionId: 'explicit', createInitialSession: true })
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

it('损坏的索引不阻断桌面启动选择，交由 Host 报告索引错误', () => {
  const root = mkdtempSync(join(tmpdir(), 'mcu-session-start-corrupt-'))
  const other = mkdtempSync(join(tmpdir(), 'mcu-session-start-healthy-'))
  try {
    const config = join(root, '.mcu-desktop', 'config')
    mkdirSync(config, { recursive: true })
    writeFileSync(join(config, 'sessions.json'), '{"broken":', 'utf8')
    expect(lastSessionIdFor(join(root, '.mcu-desktop'))).toBeUndefined()

    mkdirSync(join(other, '.mcu-desktop', 'config'), { recursive: true })
    writeFileSync(join(other, '.mcu-desktop', 'config', 'sessions.json'), JSON.stringify([
      { id: 'healthy', name: 'Healthy', updatedAt: 100, blank: false },
    ]), 'utf8')
    expect(bestHistoricalSessionId([
      { workspaceId: 'workspace-broken', path: root, stateRoot: join(root, '.mcu-desktop') },
      { workspaceId: 'workspace-healthy', path: other, stateRoot: join(other, '.mcu-desktop') },
    ])).toBe('workspace-healthy:healthy')
  } finally {
    rmSync(root, { recursive: true, force: true })
    rmSync(other, { recursive: true, force: true })
  }
})
