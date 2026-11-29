import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { LocalWorkspaces, workspaceIdForPath } from '../src/local-workspaces.js'
import { grantMcpTrust, mcpServerTrusted } from '../src/mcp-trust.js'
import { mutateSessionState, readSessionState } from '../src/session-state.js'
import { readSessionPermissionGrant, writeSessionPermissionGrant } from '../../agent-host/src/preferences.js'

const roots: string[] = []
const temp = () => {
  const root = mkdtempSync(join(tmpdir(), 'mcu-workspace-restart-'))
  roots.push(root)
  return root
}
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }) })

it('reopening real and alias workspaces keeps the canonical ID and state', () => {
  const parent = temp()
  const projectRoot = join(parent, 'project')
  const alias = join(parent, 'alias')
  const preferences = join(parent, 'preferences')
  const dataRoot = join(parent, 'user-data')
  const file = join(parent, 'workspaces.json')
  mkdirSync(projectRoot)
  mkdirSync(preferences)
  mkdirSync(dataRoot)
  symlinkSync(projectRoot, alias, process.platform === 'win32' ? 'junction' : 'dir')
  writeFileSync(file, JSON.stringify([{ path: alias, title: 'Alias' }]), 'utf8')

  const first = new LocalWorkspaces(file, alias)
  const entry = first.list().find(row => row.path === alias)!
  expect(entry.workspaceId).toBe(workspaceIdForPath(alias))
  expect(workspaceIdForPath(projectRoot)).toBe(entry.workspaceId)

  const env = { MCU_PREFERENCE_DIR: preferences }
  writeSessionPermissionGrant(alias, entry.workspaceId, 'session-1', 'read-only', env)
  grantMcpTrust(join(preferences, 'mcp-trust.json'), entry.workspaceId, {
    id: 'fixture', command: 'node', args: ['server.mjs'], trusted: true, enabled: true,
  })
  mutateSessionState(dataRoot, 'pin', `${entry.workspaceId}:session-1`)

  const reopened = new LocalWorkspaces(file, alias)
  const restarted = reopened.list().find(row => row.path === alias)!
  expect(restarted.workspaceId).toBe(entry.workspaceId)
  expect(readSessionPermissionGrant(alias, restarted.workspaceId, 'session-1', env)).toBe('read-only')
  expect(mcpServerTrusted(join(preferences, 'mcp-trust.json'), restarted.workspaceId, {
    id: 'fixture', command: 'node', args: ['server.mjs'], trusted: true, enabled: true,
  })).toBe(true)
  expect(readSessionState(dataRoot).pinnedSessionIds).toContain(`${restarted.workspaceId}:session-1`)
})
