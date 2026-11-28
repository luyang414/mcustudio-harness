import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { LocalWorkspaces, workspaceIdForPath } from '../src/local-workspaces.js'
import { grantMcpTrust, mcpServerTrusted } from '../src/mcp-trust.js'
import { mutateSessionState, readSessionState } from '../src/session-state.js'
import { readSessionPermissionGrant, writeSessionPermissionGrant } from '../../agent-host/src/preferences.js'
import { readProjectBinding, writeProjectBinding } from '../../agent-host/src/knowledge/binding.js'

const hardware = { id: 'puya.demo', version: '1.0.0', content_fingerprint: `sha256:${'a'.repeat(64)}` }
const ruleset = { id: 'demo-ruleset', version: '1.0.0', content_fingerprint: `sha256:${'b'.repeat(64)}` }
const sdkBinding = { id: 'demo-sdk-binding', version: '1.0.0', content_fingerprint: `sha256:${'c'.repeat(64)}` }
const release = {
  id: 'release:puya.demo:1.0.0',
  package: hardware,
  format_version: 'mcu-kb/0.3',
  structure_profile: 'mcu-kb-deep/0.5-review',
  query_contract: 'mcu-kb-query/0.3',
  ruleset_ref: ruleset,
  sdk_binding_ref: sdkBinding,
  sdk_ref: { id: 'demo-sdk', version: '1.0.0', content_fingerprint: `sha256-tree:${'d'.repeat(64)}` },
}
const target = { vendor: 'puya', family: 'DEMO', part: 'DEMO001', package_definition_id: 'DEMO001:LQFP64', instance: 'instance:usart1' }

const roots: string[] = []
const temp = () => {
  const root = mkdtempSync(join(tmpdir(), 'mcu-workspace-restart-'))
  roots.push(root)
  return root
}
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }) })

it('reopening real and alias workspaces keeps the canonical ID, state and knowledge binding', () => {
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
  const knowledgeRoot = join(preferences, 'knowledge')
  writeSessionPermissionGrant(alias, entry.workspaceId, 'session-1', 'read-only', env)
  grantMcpTrust(join(preferences, 'mcp-trust.json'), entry.workspaceId, {
    id: 'fixture', command: 'node', args: ['server.mjs'], trusted: true, enabled: true,
  })
  mutateSessionState(dataRoot, 'pin', `${entry.workspaceId}:session-1`)
  writeProjectBinding(knowledgeRoot, entry.workspaceId, {
    release, assets: { hardware, ruleset, sdk_binding: sdkBinding }, target, base: { id: 'basis:restart' },
  })

  const reopened = new LocalWorkspaces(file, alias)
  const restarted = reopened.list().find(row => row.path === alias)!
  expect(restarted.workspaceId).toBe(entry.workspaceId)
  expect(readSessionPermissionGrant(alias, restarted.workspaceId, 'session-1', env)).toBe('read-only')
  expect(mcpServerTrusted(join(preferences, 'mcp-trust.json'), restarted.workspaceId, {
    id: 'fixture', command: 'node', args: ['server.mjs'], trusted: true, enabled: true,
  })).toBe(true)
  expect(readSessionState(dataRoot).pinnedSessionIds).toContain(`${restarted.workspaceId}:session-1`)
  const binding = readProjectBinding(knowledgeRoot, restarted.workspaceId)
  if (binding.status !== 'bound') throw new Error(JSON.stringify(binding))
  expect(binding.binding).toMatchObject({ release: { id: release.id }, target, base: { id: 'basis:restart' } })
})
