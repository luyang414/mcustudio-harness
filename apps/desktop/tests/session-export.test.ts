import { mkdtempSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { strFromU8, unzipSync } from 'fflate'
import type { CodingView } from '@agent-desktop/desktop-protocol'
import { sessionFileFor } from '../../agent-host/src/coding-session-catalog.js'
import { readSessionExport } from '../src/session-export.js'

const roots: string[] = []
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }) })

it('导出实际 Pi 会话和可读 Markdown，ZIP 不夹带工作区配置或凭据', async () => {
  const root = mkdtempSync(join(tmpdir(), 'session-export-'))
  roots.push(root)
  const file = sessionFileFor(join(root, '.mcu-desktop/agent'), 's1')
  mkdirSync(dirname(file), { recursive: true })
  const raw = '{"type":"message","id":"u1","message":{"role":"user","content":"fix bug"}}\n'
  writeFileSync(file, raw)
  const config = join(root, '.mcu-desktop/config')
  mkdirSync(config, { recursive: true })
  writeFileSync(join(config, 'model.json'), '{"apiKey":"test-private-value"}')
  const coding: CodingView = { workspaceId: 'w1', workspaceRoot: root, sessionId: 's1', permissionMode: 'workspace-write',
    model: { providerId: 'custom', modelId: 'private-model', api: 'openai-completions', baseUrl: 'https://person:private-token@example.invalid/v1?key=private-query', configured: true }, toolCalls: [],
    messages: [{ id: 'u1', role: 'user', turnId: 'u1', timestamp: 1, state: 'complete', blocks: [{ id: 't1', type: 'text', text: 'fix bug' }] },
      { id: 'a1', role: 'assistant', turnId: 'u1', timestamp: 2, state: 'complete', blocks: [{ id: 't2', type: 'text', text: 'fixed' }] }],
    sessions: [{ id: 's1', name: 'Bug fix' }, { id: 'unrelated-session', name: 'Unrelated private conversation' }] }
  const result = await readSessionExport(coding, join(root, '.mcu-desktop'))
  expect(result.markdown).toContain('# Bug fix')
  expect(result.markdown).toContain('fix bug')
  expect(result.markdown).toContain('fixed')
  const archive = unzipSync(result.zip)
  expect(Object.keys(archive).sort()).toEqual(['conversation.md', 'session.json', 'session.jsonl'])
  expect(strFromU8(archive['session.jsonl']!)).toBe(raw)
  expect(strFromU8(archive['session.json']!)).toContain('"sessionId": "s1"')
  expect(JSON.parse(strFromU8(archive['session.json']!)).sessions).toEqual([{ id: 's1', name: 'Bug fix' }])
  const metadata = JSON.parse(strFromU8(archive['session.json']!)) as Record<string, unknown>
  expect(metadata).not.toHaveProperty('workspaceRoot')
  expect(metadata).toMatchObject({ model: { providerId: 'custom', modelId: 'private-model', configured: true } })
  expect(JSON.stringify(metadata)).not.toContain(root)
  expect(JSON.stringify(metadata)).not.toContain('private-token')
  expect(JSON.stringify(metadata)).not.toContain('private-query')
  expect(Object.values(archive).map(value => strFromU8(value)).join('')).not.toContain('Unrelated private conversation')
  expect(Object.values(archive).map(value => strFromU8(value)).join('')).not.toContain('unrelated-session')
  expect(Object.values(archive).map(value => strFromU8(value)).join('')).not.toContain('test-private-value')
})

it('rejects a linked state root instead of exporting through it', async () => {
  const root = mkdtempSync(join(tmpdir(), 'linked-session-export-'))
  roots.push(root)
  const real = join(root, 'state')
  mkdirSync(join(real, 'agent', 'sessions'), { recursive: true })
  const linked = join(root, 'linked-state')
  try {
    symlinkSync(real, linked, process.platform === 'win32' ? 'junction' : 'dir')
  } catch {
    return
  }
  await expect(readSessionExport({ workspaceId: 'w1', workspaceRoot: root, sessionId: 's1',
    permissionMode: 'read-only', toolCalls: [], messages: [] }, linked)).rejects.toThrow(/link/u)
})

it('无持久消息的新会话仍能导出清晰的空日志', async () => {
  const root = mkdtempSync(join(tmpdir(), 'empty-session-export-'))
  roots.push(root)
  const result = await readSessionExport({ workspaceId: 'w1', workspaceRoot: root, sessionId: 'blank', permissionMode: 'read-only', toolCalls: [], messages: [] }, join(root, '.mcu-desktop'))
  expect(result.markdown).toContain('暂无消息')
  expect(strFromU8(unzipSync(result.zip)['session.jsonl']!)).toBe('')
})
