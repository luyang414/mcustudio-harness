import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { workspaceLegacyId } from '@agent-desktop/agent-host/workspace-identity'
import { LocalWorkspaces, workspaceIdForPath } from '../src/local-workspaces.js'
import { grantMcpTrust, mcpServerTrusted, migrateMcpTrustWorkspaceIds } from '../src/mcp-trust.js'
import { migrateSessionStateIds, mutateSessionState, readSessionState } from '../src/session-state.js'
import { migrateKnowledgeWorkspaceIds, migratePermissionGrantWorkspaceIds, workspaceIdMappings } from '../src/workspace-id-migration.js'
import { migrateWorkspaceStorage, type WorkspaceStorageLike } from '../src/workspace-storage-migration.js'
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

class MemoryStorage implements WorkspaceStorageLike {
  private readonly values = new Map<string, string>()
  constructor(entries: Record<string, string>) { for (const [key, value] of Object.entries(entries)) this.values.set(key, value) }
  get length(): number { return this.values.size }
  key(index: number): string | null { return [...this.values.keys()][index] ?? null }
  getItem(key: string): string | null { return this.values.get(key) ?? null }
  setItem(key: string, value: string): void { this.values.set(key, value) }
  removeItem(key: string): void { this.values.delete(key) }
}

it('migrates Phase 1 workspace IDs in permissions, trust, session state, knowledge and drafts', () => {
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
  // Phase 1 索引没有 workspaceId；旧数据全部按 workspaceLegacyId(alias) 写入。
  writeFileSync(file, JSON.stringify([{ path: alias, title: 'Old alias' }]), 'utf8')
  const legacyId = workspaceLegacyId(alias)
  const canonicalId = workspaceIdForPath(alias)
  expect(legacyId).not.toBe(canonicalId)

  const env = { MCU_PREFERENCE_DIR: preferences }
  const knowledgeRoot = join(preferences, 'knowledge')
  const trustFile = join(preferences, 'mcp-trust.json')
  const server = { id: 'fixture', command: 'node', args: ['server.mjs'], trusted: true, enabled: true }
  writeSessionPermissionGrant(alias, legacyId, 'session-1', 'read-only', env)
  grantMcpTrust(trustFile, legacyId, server)
  mutateSessionState(dataRoot, 'pin', `${legacyId}:session-1`)
  writeProjectBinding(knowledgeRoot, legacyId, {
    release, assets: { hardware, ruleset, sdk_binding: sdkBinding }, target, base: { id: 'basis:legacy' },
  })
  const draftKey = `dsh.conversation.${legacyId}:session-1`
  const storage = new MemoryStorage({
    [draftKey]: JSON.stringify({ workspaceId: legacyId, sessionId: 'session-1', text: 'draft text' }),
    'dsh.sessions.current': legacyId,
  })

  const first = new LocalWorkspaces(file, alias)
  first.persistIndex()
  const mappings = workspaceIdMappings(first.workspaceIdentityRows())
  expect(mappings.get(legacyId)).toBe(canonicalId)
  migrateSessionStateIds(dataRoot, mappings)
  migratePermissionGrantWorkspaceIds(join(preferences, 'permission-grants.json'), mappings)
  migrateMcpTrustWorkspaceIds(trustFile, mappings)
  expect(migrateKnowledgeWorkspaceIds(knowledgeRoot, mappings)).toEqual([])
  migrateWorkspaceStorage(storage, mappings)

  expect(readFileSync(join(preferences, 'permission-grants.json'), 'utf8')).toContain(canonicalId)
  expect(readFileSync(join(preferences, 'permission-grants.json'), 'utf8')).not.toContain(legacyId)
  expect(mcpServerTrusted(trustFile, canonicalId, server)).toBe(true)
  expect(readFileSync(trustFile, 'utf8')).not.toContain(legacyId)
  expect(readSessionState(dataRoot).pinnedSessionIds).toContain(`${canonicalId}:session-1`)
  expect(readSessionState(dataRoot).pinnedSessionIds).not.toContain(`${legacyId}:session-1`)
  expect(readProjectBinding(knowledgeRoot, canonicalId).status).toBe('bound')
  expect(storage.getItem(`dsh.conversation.${canonicalId}:session-1`)).toContain(canonicalId)
  expect(storage.getItem(draftKey)).toBeNull()
  expect(storage.getItem('dsh.sessions.current')).toBe(canonicalId)

  // 重启：索引保留 canonical ID 和旧别名路径，Host 以 canonical ID 读取同一份授权。
  const reopened = new LocalWorkspaces(file, alias)
  const restarted = reopened.list().find(row => row.path === alias)
  expect(restarted?.workspaceId).toBe(canonicalId)
  expect(JSON.parse(readFileSync(file, 'utf8'))).toContainEqual(
    expect.objectContaining({ path: alias, workspaceId: canonicalId }),
  )
  expect(readSessionPermissionGrant(alias, restarted!.workspaceId, 'session-1', env)).toBe('read-only')
  expect(mcpServerTrusted(trustFile, restarted!.workspaceId, server)).toBe(true)
  const binding = readProjectBinding(knowledgeRoot, restarted!.workspaceId)
  if (binding.status !== 'bound') throw new Error(JSON.stringify(binding))
  expect(binding.binding).toMatchObject({ release: { id: release.id }, target, base: { id: 'basis:legacy' } })
})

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
