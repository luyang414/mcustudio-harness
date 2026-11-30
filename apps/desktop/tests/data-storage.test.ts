import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import fs from 'node:fs'
import { syncBuiltinESMExports } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { runInNewContext } from 'node:vm'
import { afterEach, expect, it, vi } from 'vitest'
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate'
import { workspaceLegacyId } from '@agent-desktop/agent-host/workspace-identity'
import { KnowledgeSkillStore, KNOWLEDGE_REGISTRY_FORMAT } from '@agent-desktop/desktop-host/knowledge'
import { prepareAppPaths, resolveAppPaths, type AppPaths } from '../src/app-paths.js'
import { applyImport, clearCache, dataStorageStatus, deleteWorkspaceData, exportData, importData, prepareImport, resetData, workspaceDraftDeletionScript, type StorageWorkspace } from '../src/data-storage.js'

const roots: string[] = []
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }) })

function fixture(): { paths: AppPaths; workspace: StorageWorkspace } {
  const root = mkdtempSync(join(tmpdir(), 'mcu-data-storage-'))
  roots.push(root)
  const workspaceRoot = join(root, 'project')
  mkdirSync(workspaceRoot)
  const paths = resolveAppPaths({ appData: join(root, 'appdata'), userHome: root, env: {} })
  prepareAppPaths(paths)
  const workspace = { workspaceId: 'workspace-a', title: 'A', path: workspaceRoot }
  const state = join(paths.workspacesDir, workspace.workspaceId)
  mkdirSync(join(state, 'agent', 'sessions'), { recursive: true })
  writeFileSync(join(state, 'agent', 'sessions', 's.jsonl'), '{"type":"message"}\n')
  writeFileSync(join(paths.home, 'preferences.json'), '{"uiChat":{"composerSize":"compact"},"defaultPermissionMode":"danger-full-access"}\n')
  writeFileSync(join(paths.home, 'workspaces.json'), `${JSON.stringify([workspaceRoot])}\n`)
  writeFileSync(join(paths.home, 'session-state.json'), `${JSON.stringify({
    pinnedSessionIds: [`${workspace.workspaceId}:s`, 'workspace-b:b'], archivedSessionIds: [`${workspace.workspaceId}:old`],
  })}\n`)
  writeFileSync(join(paths.home, 'permission-grants.json'), `${JSON.stringify({ version: 1, grants: [
    { workspaceId: workspace.workspaceId, sessionId: 's', mode: 'workspace-write', confirmedAt: 1 },
    { workspaceId: 'workspace-b', sessionId: 's', mode: 'workspace-write', confirmedAt: 1 },
  ] })}\n`)
  writeFileSync(join(paths.home, 'mcp-trust.json'), `${JSON.stringify({ version: 1, grants: [
    { workspaceId: workspace.workspaceId, serverId: 'a', configHash: 'a' },
    { workspaceId: 'workspace-b', serverId: 'b', configHash: 'b' },
  ] })}\n`)
  writeFileSync(join(paths.home, 'project-resource-grants.json'), `${JSON.stringify({ workspaces: [
    { root: workspaceRoot, files: [{ path: 'AGENTS.md', sha256: 'a'.repeat(64) }] },
    { root: join(root, 'other'), files: [] },
  ] })}\n`)
  mkdirSync(join(paths.knowledgeDir, 'projects'), { recursive: true })
  writeFileSync(join(paths.knowledgeDir, 'projects', `${workspace.workspaceId}.json`), '{}\n')
  mkdirSync(join(paths.knowledgeDir, 'history', workspace.workspaceId), { recursive: true })
  writeFileSync(join(paths.knowledgeDir, 'history', workspace.workspaceId, 's.jsonl'), '{}\n')
  mkdirSync(join(paths.home, 'credentials'), { recursive: true })
  writeFileSync(join(paths.home, 'credentials', 'secret.bin'), 'private')
  mkdirSync(paths.cacheDir, { recursive: true })
  writeFileSync(join(paths.cacheDir, 'cache.bin'), 'cache')
  return { paths, workspace }
}

it('reports categories and per-workspace usage without double-counting the data root', () => {
  const { paths, workspace } = fixture()
  const status = dataStorageStatus(paths, [{ ...workspace, detached: true }])
  expect(status.root).toBe(paths.home)
  expect(status.workspaces[0]?.bytes).toBeGreaterThan(0)
  expect(status.workspaces[0]?.detached).toBe(true)
  expect(status.categories.find(row => row.id === 'workspaces')?.bytes).toBeGreaterThan(0)
  expect(status.categories.find(row => row.id === 'sensitive')?.bytes).toBeGreaterThan(0)
  expect(status.categories.find(row => row.id === 'other')?.bytes).toBeLessThan(1024 * 1024)
})

it('exports data without credentials and imports it after an automatic backup', () => {
  const { paths, workspace } = fixture()
  const target = join(paths.home, 'export.zip')
  const drafts = { 'dsh.conversation.workspace-a:s1': '{"draft":"未发送的草稿"}' }
  const exported = exportData(paths, target, drafts)
  expect(exported.files).toBeGreaterThan(0)
  const archive = unzipSync(readFileSync(target))
  expect(Object.keys(archive)).toContain('data/preferences.json')
  expect(Object.keys(archive)).toContain('data/workspaces/workspace-a/agent/sessions/s.jsonl')
  expect(Object.keys(archive)).toContain('data/dsh-drafts.json')
  expect(Object.keys(archive).some(key => key.includes('credentials'))).toBe(false)
  writeFileSync(join(paths.home, 'preferences.json'), '{"changed":true}\n')
  const imported = importData(paths, target)
  expect(imported.restartRequired).toBe(true)
  expect(imported.drafts).toEqual(drafts)
  expect(existsSync(imported.backupFile)).toBe(true)
  expect(readFileSync(join(paths.home, 'preferences.json'), 'utf8')).toContain('composerSize')
  expect(readFileSync(join(paths.home, 'preferences.json'), 'utf8')).toContain('"defaultPermissionMode": "workspace-write"')
  expect(readFileSync(join(paths.home, 'preferences.json'), 'utf8')).not.toContain('danger-full-access')
  expect(existsSync(join(paths.workspacesDir, workspace.workspaceId, 'agent', 'sessions', 's.jsonl'))).toBe(true)
  expect(existsSync(join(paths.home, 'mcp-trust.json'))).toBe(false)
  expect(existsSync(join(paths.home, 'permission-grants.json'))).toBe(false)
})

it('rejects backup entries that escape the allowed data root', () => {
  const { paths } = fixture()
  const bad = join(paths.home, 'bad.zip')
  writeFileSync(bad, zipSync({
    'manifest.json': strToU8(JSON.stringify({ format: 'mcustudio-data-backup/1' })),
    'data/../escape.txt': strToU8('private'),
  }))
  expect(() => importData(paths, bad)).toThrow(/非法路径/u)
})

it('preserves knowledge entries and rewrites install journal targets', () => {
  const { paths } = fixture()
  const skill = {
    skillId: 'kb-mcu-demo-demo', version: '0.1.0', contentFingerprint: `sha256:${'a'.repeat(64)}`,
    manifestSha256: 'b'.repeat(64), integrity: 'docs-only', authorization: { documents: false, execute: true },
  }
  const registry = join(paths.knowledgeDir, 'registry.json')
  writeFileSync(registry, JSON.stringify({ format: KNOWLEDGE_REGISTRY_FORMAT, revision: 3, skills: [skill], removing: [] }))
  const sdkDir = join('skills', skill.skillId, skill.version, 'references', 'sources', 'sdk')
  const vendorJsonc = '{\n  // Vendor launch configuration\n  "version": "0.2.0",\n}\n'
  mkdirSync(join(paths.knowledgeDir, sdkDir), { recursive: true })
  writeFileSync(join(paths.knowledgeDir, sdkDir, 'launch.json'), vendorJsonc)
  const journalDir = join(paths.knowledgeDir, '.transactions')
  mkdirSync(journalDir)
  const installing = { ...skill, version: '0.2.0' }
  const journal = join(journalDir, `${installing.skillId}@${installing.version}.json`)
  writeFileSync(journal, JSON.stringify({ format: 'mcu-knowledge-install/0.1', entry: installing,
    target: join(paths.knowledgeDir, 'skills', installing.skillId, installing.version) }))
  const backup = join(paths.home, 'knowledge-backup.zip')
  exportData(paths, backup)
  const restored = fixture().paths
  importData(restored, backup)
  const store = new KnowledgeSkillStore({ root: restored.knowledgeDir })
  expect(store.get(skill.skillId, skill.version)).toMatchObject({
    contentFingerprint: skill.contentFingerprint, authorization: { documents: false, execute: true },
  })
  expect(readFileSync(join(restored.knowledgeDir, sdkDir, 'launch.json'), 'utf8')).toBe(vendorJsonc)
  expect(JSON.parse(readFileSync(join(restored.knowledgeDir, '.transactions', `${installing.skillId}@${installing.version}.json`), 'utf8')))
    .toMatchObject({ entry: { authorization: { documents: false, execute: true } },
      target: join(restored.knowledgeDir, 'skills', installing.skillId, installing.version) })
})

it('restores published entries and preserves untouched data when import fails partway', () => {
  const { paths, workspace } = fixture()
  const target = join(paths.home, 'import.zip')
  exportData(paths, target)
  const prepared = prepareImport(paths, target)
  const preferences = join(paths.home, 'preferences.json')
  const originalPreferences = '{"uiChat":{"composerSize":"default"}}\n'
  writeFileSync(preferences, originalPreferences)
  const originalTrust = readFileSync(paths.mcpTrustFile)
  const rename = fs.renameSync
  const failPublish = vi.spyOn(fs, 'renameSync').mockImplementation((from, to) => {
    if (from === join(prepared.staging, 'data', 'session-state.json')) throw new Error('simulated publish failure')
    rename(from, to)
  })
  syncBuiltinESMExports()
  try {
    expect(() => applyImport(paths, prepared)).toThrow(/simulated publish failure.*恢复副本/u)
    expect(readFileSync(preferences, 'utf8')).toBe(originalPreferences)
    expect(readFileSync(paths.mcpTrustFile)).toEqual(originalTrust)
    expect(existsSync(join(paths.home, 'session-state.json'))).toBe(true)
    expect(existsSync(join(paths.workspacesDir, workspace.workspaceId, 'agent', 'sessions', 's.jsonl'))).toBe(true)
    expect(existsSync(prepared.staging)).toBe(true)
  } finally {
    failPublish.mockRestore()
    syncBuiltinESMExports()
  }
})

it('rejects a backup whose manifest does not match its actual entries', () => {
  const { paths } = fixture()
  const target = join(paths.home, 'mismatch.zip')
  exportData(paths, target)
  const archive = unzipSync(readFileSync(target))
  const manifest = JSON.parse(strFromU8(archive['manifest.json']!)) as Record<string, unknown>
  manifest['files'] = Number(manifest['files']) + 1
  archive['manifest.json'] = strToU8(JSON.stringify(manifest))
  writeFileSync(target, zipSync(archive))
  expect(() => importData(paths, target)).toThrow(/清单与实际内容不一致/u)
})

it('rejects a linked backup source before publishing an incomplete ZIP', () => {
  const { paths, workspace } = fixture()
  const state = join(paths.workspacesDir, workspace.workspaceId)
  rmSync(state, { recursive: true })
  symlinkSync(workspace.path, state, 'junction')
  const target = join(paths.backupsDir, 'linked.zip')
  expect(() => exportData(paths, target)).toThrow(/链接/u)
  expect(existsSync(target)).toBe(false)
})

it('accepts 5000 drafts and rejects a backup with more drafts before publishing', () => {
  const { paths } = fixture()
  const drafts = Object.fromEntries(Array.from({ length: 5000 }, (_, index) => [`dsh.conversation.workspace-a:s${index}`, '{"draft":"草稿"}']))
  const target = join(paths.home, 'drafts.zip')
  const writeDraftArchive = () => {
    const bytes = strToU8(JSON.stringify(drafts))
    writeFileSync(target, zipSync({
      'manifest.json': strToU8(JSON.stringify({ format: 'mcustudio-data-backup/1', files: 1, bytes: bytes.byteLength })),
      'data/dsh-drafts.json': bytes,
    }))
  }
  writeDraftArchive()
  expect(prepareImport(paths, target).drafts).toEqual(drafts)
  drafts['dsh.conversation.workspace-a:overflow'] = '{"draft":"超限"}'
  writeDraftArchive()
  expect(() => prepareImport(paths, target)).toThrow(/5000/u)
})

it('restores per-session drafts without adopting the conversation width preference from older backups', () => {
  const { paths } = fixture()
  const target = join(paths.home, 'drafts.zip')
  const key = 'dsh.conversation.workspace-a:s1'
  const draft = '{"draft":"未发送的草稿"}'
  const bytes = strToU8(JSON.stringify({ [key]: draft, 'dsh.conversation.contentWidth': '800' }))
  writeFileSync(target, zipSync({
    'manifest.json': strToU8(JSON.stringify({ format: 'mcustudio-data-backup/1', files: 1, bytes: bytes.byteLength })),
    'data/dsh-drafts.json': bytes,
  }))
  expect(importData(paths, target).drafts).toEqual({ [key]: draft })
})

it('rejects case-colliding archive paths on case-insensitive filesystems', () => {
  if (process.platform !== 'win32' && process.platform !== 'darwin') return
  const { paths } = fixture()
  const bad = join(paths.home, 'case-collision.zip')
  const first = strToU8('a')
  const second = strToU8('b')
  writeFileSync(bad, zipSync({
    'manifest.json': strToU8(JSON.stringify({
      format: 'mcustudio-data-backup/1', files: 2, bytes: first.byteLength + second.byteLength,
    })),
    'data/workspaces/a/file.txt': first,
    'data/workspaces/A/FILE.txt': second,
  }))
  expect(() => prepareImport(paths, bad)).toThrow(/重复(?:条目|的落盘路径)/u)
})

it('deletes workspace state and its user-level grants while keeping the registry index', () => {
  const { paths, workspace } = fixture()
  const legacyId = workspaceLegacyId(workspace.path)
  const legacyBinding = join(paths.knowledgeDir, 'projects', `${legacyId}.json`)
  const legacyHistory = join(paths.knowledgeDir, 'history', legacyId)
  writeFileSync(legacyBinding, '{}')
  mkdirSync(legacyHistory)
  writeFileSync(join(legacyHistory, 's.jsonl'), '{}\n')
  const result = deleteWorkspaceData(paths, workspace)
  expect(result.removedBytes).toBeGreaterThan(0)
  expect(existsSync(join(paths.workspacesDir, workspace.workspaceId))).toBe(false)
  expect(existsSync(join(paths.home, 'workspaces.json'))).toBe(true)
  expect(readFileSync(join(paths.home, 'session-state.json'), 'utf8')).toContain('workspace-b:b')
  expect(readFileSync(join(paths.home, 'session-state.json'), 'utf8')).not.toContain('workspace-a:')
  expect(readFileSync(join(paths.home, 'permission-grants.json'), 'utf8')).not.toContain('workspace-a')
  expect(readFileSync(join(paths.home, 'mcp-trust.json'), 'utf8')).not.toContain('workspace-a')
  expect(readFileSync(join(paths.home, 'project-resource-grants.json'), 'utf8')).not.toContain('project')
  expect(existsSync(join(paths.knowledgeDir, 'projects', `${workspace.workspaceId}.json`))).toBe(false)
  expect(existsSync(join(paths.knowledgeDir, 'history', workspace.workspaceId))).toBe(false)
  expect(existsSync(legacyBinding)).toBe(false)
  expect(existsSync(legacyHistory)).toBe(false)
})

it('drops only session knowledge references of the deleted workspace', () => {
  const { paths, workspace } = fixture()
  const store = new KnowledgeSkillStore({ root: paths.knowledgeDir })
  const pins = [{ skillId: 'kb-mcu-demo-demo', version: '0.1.0', contentFingerprint: `sha256:${'a'.repeat(64)}` }]
  const deletedSession = join(paths.workspacesDir, workspace.workspaceId, 'agent', 'sessions', 's.jsonl')
  const otherSession = join(paths.workspacesDir, `${workspace.workspaceId}-other`, 'agent', 'sessions', 's.jsonl')
  const project = join(workspace.path, 'mcustudio.json')
  store.upsertReference({ kind: 'session', target: deletedSession, pins, status: 'confirmed' })
  store.upsertReference({ kind: 'session', target: otherSession, pins, status: 'pending' })
  store.upsertReference({ kind: 'project', target: project, pins, status: 'confirmed' })

  deleteWorkspaceData(paths, workspace)
  deleteWorkspaceData(paths, workspace)
  expect(store.references().map(row => row.target)).toEqual([project, otherSession])
})

it('leaves grants and workspace state unchanged when a later deletion input is invalid', () => {
  const { paths, workspace } = fixture()
  const originalGrants = readFileSync(paths.permissionGrantsFile)
  writeFileSync(paths.mcpTrustFile, '{')
  expect(() => deleteWorkspaceData(paths, workspace)).toThrow(/mcp-trust\.json/u)
  expect(readFileSync(paths.permissionGrantsFile)).toEqual(originalGrants)
  expect(existsSync(join(paths.workspacesDir, workspace.workspaceId))).toBe(true)
})

it('clears canonical and legacy drafts while keeping sibling workspaces and the layout preference', () => {
  const { workspace } = fixture()
  const legacyId = workspaceLegacyId(workspace.path)
  const retained = ['dsh.conversation.workspace-a-other:desktop-session', 'dsh.conversation.contentWidth']
  const keys = [`dsh.conversation.${workspace.workspaceId}:desktop-session`, `dsh.conversation.${legacyId}:s1`, ...retained]
  const localStorage = {
    get length() { return keys.length },
    key: (index: number) => keys[index] ?? null,
    removeItem: (key: string) => { keys.splice(keys.indexOf(key), 1) },
  }
  runInNewContext(workspaceDraftDeletionScript(workspace), { localStorage })
  expect(keys).toEqual(retained)
})

it('rolls back grants, session state and knowledge when moving the workspace state fails', () => {
  const { paths, workspace } = fixture()
  const state = join(paths.workspacesDir, workspace.workspaceId)
  const knowledge = join(paths.knowledgeDir, 'projects', `${workspace.workspaceId}.json`)
  const files = [paths.permissionGrantsFile, paths.mcpTrustFile, paths.projectResourceGrantsFile,
    join(paths.home, 'session-state.json'), knowledge]
  const originals = files.map(file => readFileSync(file))
  const rename = fs.renameSync
  const failMove = vi.spyOn(fs, 'renameSync').mockImplementation((from, to) => {
    if (from === state) throw new Error('simulated workspace move failure')
    rename(from, to)
  })
  syncBuiltinESMExports()
  try {
    expect(() => deleteWorkspaceData(paths, workspace)).toThrow(/simulated workspace move failure/u)
    expect(files.map(file => readFileSync(file))).toEqual(originals)
    expect(existsSync(state)).toBe(true)
  } finally {
    failMove.mockRestore()
    syncBuiltinESMExports()
  }
})

it('clears only rebuildable cache and resets managed data with drafts in the backup', () => {
  const { paths } = fixture()
  clearCache(paths)
  expect(existsSync(paths.cacheDir)).toBe(true)
  expect(existsSync(join(paths.cacheDir, 'cache.bin'))).toBe(false)
  expect(dataStorageStatus(paths, [], 123).categories.find(row => row.id === 'input-drafts')?.bytes).toBe(123)
  const drafts = { 'dsh.conversation.workspace-a:s1': '{"draft":"草稿"}' }
  const failedImport = mkdtempSync(join(paths.home, '.import-'))
  writeFileSync(join(failedImport, 'recovery.json'), '{}')
  const unrelated = join(paths.home, '.import-notes')
  mkdirSync(unrelated)
  const reset = resetData(paths, drafts)
  expect(existsSync(reset.backupFile)).toBe(true)
  const backup = unzipSync(readFileSync(reset.backupFile))
  expect(JSON.parse(strFromU8(backup['data/dsh-drafts.json']!))).toEqual(drafts)
  expect(existsSync(join(paths.home, 'credentials'))).toBe(false)
  expect(existsSync(paths.workspacesDir)).toBe(true)
  expect(existsSync(paths.backupsDir)).toBe(true)
  expect(existsSync(failedImport)).toBe(false)
  expect(existsSync(unrelated)).toBe(true)
})
