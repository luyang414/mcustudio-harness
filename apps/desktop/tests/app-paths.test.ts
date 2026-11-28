import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { assertWorkspaceRootOutsideData, migrateLegacyUserData, prepareAppPaths, resolveAppPaths } from '../src/app-paths.js'

const roots: string[] = []
const temp = () => {
  const root = mkdtempSync(join(tmpdir(), 'mcu-app-paths-'))
  roots.push(root)
  return root
}
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }) })

it('resolves the product home and Electron profile from environment overrides', () => {
  const root = temp()
  const home = join(root, 'home ')
  const profile = join(root, 'profile')
  const paths = resolveAppPaths({
    appData: join(root, 'appdata'),
    userHome: root,
    env: { MCUSTUDIO_HOME: home, MCU_ELECTRON_PROFILE: profile },
  })
  expect(paths.home).toBe(home)
  expect(paths.electronProfile).toBe(profile)
  expect(paths.workspacesIndex).toBe(join(home, 'workspaces.json'))
  expect(paths.knowledgeAssetsDir).toBe(join(home, 'knowledge', 'assets'))
  expect(() => resolveAppPaths({ appData: join(root, 'appdata'), env: { MCUSTUDIO_HOME: 'relative' } }))
    .toThrow(/absolute/u)
})

it('uses the E2E profile as the data root and ignores --user-data-dir in production mode', () => {
  const root = temp()
  const profile = join(root, 'profile')
  const e2e = resolveAppPaths({
    appData: join(root, 'appdata'), userHome: root, env: { MCU_DESKTOP_E2E: '1' },
    argv: [`--user-data-dir=${profile}`],
  })
  expect(e2e.electronProfile).toBe(profile)
  expect(e2e.home).toBe(profile)

  const production = resolveAppPaths({
    appData: join(root, 'appdata'), userHome: root, env: {},
    argv: [`--user-data-dir=${profile}`],
  })
  expect(production.electronProfile).toBe(profile)
  expect(production.home).toBe(join(root, '.mcustudio-harness'))
})

it('creates the roots and migrates legacy app data without deleting the source', () => {
  const root = temp()
  const appData = join(root, 'appdata')
  const legacy = join(appData, 'McuStudio Harness')
  const paths = resolveAppPaths({ appData, userHome: root, env: {} })
  prepareAppPaths(paths)
  mkdirSync(join(legacy, 'knowledge'), { recursive: true })
  mkdirSync(join(legacy, 'drafts'), { recursive: true })
  writeFileSync(join(legacy, 'preferences.json'), '{"developerToolsEnabled":false}', 'utf8')
  writeFileSync(join(legacy, 'knowledge', 'binding.json'), '{}', 'utf8')
  writeFileSync(join(legacy, 'drafts', 'evidence.json'), '{}', 'utf8')
  writeFileSync(join(legacy, '.request-evidence-key'), Buffer.alloc(32, 1))

  const first = migrateLegacyUserData({ paths, appData, env: {} })
  expect(first.migrated).toBe(true)
  expect(readFileSync(join(paths.home, 'preferences.json'), 'utf8')).toContain('developerToolsEnabled')
  expect(existsSync(join(paths.knowledgeDir, 'binding.json'))).toBe(true)
  expect(existsSync(join(paths.draftsDir, 'evidence.json'))).toBe(true)
  expect(existsSync(join(paths.evidenceKeyDir, '.request-evidence-key'))).toBe(true)
  expect(existsSync(paths.migrationMarker)).toBe(true)
  expect(existsSync(join(legacy, 'preferences.json'))).toBe(true)
  expect(migrateLegacyUserData({ paths, appData, env: {} }).migrated).toBe(false)
})

it('rejects a workspace that contains or lives inside application data', () => {
  const root = temp()
  const paths = resolveAppPaths({ appData: join(root, 'appdata'), userHome: root, env: {} })
  const workspace = join(root, 'workspace')
  mkdirSync(workspace)
  expect(() => assertWorkspaceRootOutsideData(root, paths)).toThrow(/contain or be inside/u)
  expect(() => assertWorkspaceRootOutsideData(join(paths.home, 'nested'), paths)).toThrow(/contain or be inside/u)
  expect(() => assertWorkspaceRootOutsideData(workspace, paths)).not.toThrow()
})

it('merges multiple legacy registries and recovers from an empty marker and partial target', () => {
  const root = temp()
  const appData = join(root, 'appdata')
  const packaged = join(appData, 'McuStudio Harness')
  const dev = join(appData, '@agent-desktop', 'desktop')
  const paths = resolveAppPaths({ appData, userHome: root, env: {} })
  prepareAppPaths(paths)
  mkdirSync(packaged, { recursive: true })
  mkdirSync(dev, { recursive: true })
  const workspaceA = join(root, 'workspace-a')
  const workspaceB = join(root, 'workspace-b')
  writeFileSync(join(packaged, 'workspaces.json'), JSON.stringify([{ path: workspaceA, title: 'A' }]), 'utf8')
  writeFileSync(join(dev, 'workspaces.json'), JSON.stringify([{ path: workspaceB, title: 'B' }]), 'utf8')
  writeFileSync(join(packaged, 'session-state.json'), JSON.stringify({ pinnedSessionIds: ['workspace-a:s1'], archivedSessionIds: [] }), 'utf8')
  writeFileSync(join(dev, 'session-state.json'), JSON.stringify({ pinnedSessionIds: ['workspace-b:s2'], archivedSessionIds: [] }), 'utf8')
  writeFileSync(join(packaged, 'permission-grants.json'), JSON.stringify({ version: 1, grants: [
    { workspaceId: 'workspace-a', sessionId: 's1', mode: 'read-only', confirmedAt: 1 },
  ] }), 'utf8')
  writeFileSync(join(dev, 'permission-grants.json'), JSON.stringify({ version: 1, grants: [
    { workspaceId: 'workspace-b', sessionId: 's2', mode: 'workspace-write', confirmedAt: 2 },
  ] }), 'utf8')
  writeFileSync(join(paths.home, 'migration.json'), '', 'utf8')
  writeFileSync(join(paths.home, 'workspaces.json'), '{partial', 'utf8')

  migrateLegacyUserData({ paths, appData, env: {} })
  const workspaces = JSON.parse(readFileSync(join(paths.home, 'workspaces.json'), 'utf8')) as Array<{ path: string }>
  expect(workspaces.map(row => row.path)).toEqual([workspaceA, workspaceB])
  expect(JSON.parse(readFileSync(join(paths.home, 'session-state.json'), 'utf8'))).toMatchObject({
    pinnedSessionIds: ['workspace-a:s1', 'workspace-b:s2'],
  })
  expect(JSON.parse(readFileSync(join(paths.home, 'permission-grants.json'), 'utf8')).grants).toHaveLength(2)
  expect(JSON.parse(readFileSync(paths.migrationMarker, 'utf8'))).toMatchObject({ status: 'complete' })
})

it('treats a complete marker without integrity fields as partial', () => {
  const root = temp()
  const appData = join(root, 'appdata')
  const packaged = join(appData, 'McuStudio Harness')
  const paths = resolveAppPaths({ appData, userHome: root, env: {} })
  prepareAppPaths(paths)
  mkdirSync(packaged, { recursive: true })
  writeFileSync(join(packaged, 'workspaces.json'), JSON.stringify([{ path: join(root, 'workspace'), title: 'A' }]), 'utf8')
  writeFileSync(join(paths.home, 'migration.json'), JSON.stringify({ version: 1, status: 'complete' }), 'utf8')

  migrateLegacyUserData({ paths, appData, env: {} })
  expect(JSON.parse(readFileSync(join(paths.home, 'workspaces.json'), 'utf8'))).toHaveLength(1)
  expect(JSON.parse(readFileSync(paths.migrationMarker, 'utf8'))).toMatchObject({
    status: 'complete', fileCount: expect.any(Number), digest: expect.stringMatching(/^[a-f0-9]{64}$/u),
  })
})

it('keeps the staging marker when a legacy source is corrupt', () => {
  const root = temp()
  const appData = join(root, 'appdata')
  const packaged = join(appData, 'McuStudio Harness')
  const paths = resolveAppPaths({ appData, userHome: root, env: {} })
  prepareAppPaths(paths)
  mkdirSync(packaged, { recursive: true })
  writeFileSync(join(packaged, 'workspaces.json'), '{truncated', 'utf8')

  expect(() => migrateLegacyUserData({ paths, appData, env: {} })).toThrow(/invalid JSON/u)
  expect(JSON.parse(readFileSync(paths.migrationMarker, 'utf8'))).toMatchObject({ status: 'staging' })
  expect(existsSync(join(paths.home, 'workspaces.json'))).toBe(false)
  expect(existsSync(join(paths.home, '.migration-staging'))).toBe(true)
})

it('does not mix a development profile into an existing Electron profile', () => {
  const root = temp()
  const appData = join(root, 'appdata')
  const dev = join(appData, '@agent-desktop', 'desktop')
  const paths = resolveAppPaths({ appData, userHome: root, env: {} })
  prepareAppPaths(paths)
  mkdirSync(join(dev, 'Partitions', 'dsh-local'), { recursive: true })
  mkdirSync(join(paths.electronProfile, 'Partitions', 'dsh-local'), { recursive: true })
  writeFileSync(join(dev, 'Partitions', 'dsh-local', 'old-draft'), 'old', 'utf8')
  writeFileSync(join(paths.electronProfile, 'Partitions', 'dsh-local', 'current-draft'), 'new', 'utf8')

  migrateLegacyUserData({ paths, appData, env: {} })
  expect(existsSync(join(paths.electronProfile, 'Partitions', 'dsh-local', 'current-draft'))).toBe(true)
  expect(existsSync(join(paths.electronProfile, 'Partitions', 'dsh-local', 'old-draft'))).toBe(false)
})

it('copies the development Electron profile without caches', () => {
  const root = temp()
  const appData = join(root, 'appdata')
  const dev = join(appData, '@agent-desktop', 'desktop')
  const paths = resolveAppPaths({ appData, userHome: root, env: {} })
  prepareAppPaths(paths)
  mkdirSync(join(dev, 'Partitions', 'dsh-local', 'Local Storage'), { recursive: true })
  mkdirSync(join(dev, 'Cache'), { recursive: true })
  writeFileSync(join(dev, 'Partitions', 'dsh-local', 'Local Storage', 'draft.ldb'), 'draft', 'utf8')
  writeFileSync(join(dev, 'Preferences'), '{}', 'utf8')

  migrateLegacyUserData({ paths, appData, env: {} })
  expect(existsSync(join(paths.electronProfile, 'Partitions', 'dsh-local', 'Local Storage', 'draft.ldb'))).toBe(true)
  expect(existsSync(join(paths.electronProfile, 'Preferences'))).toBe(true)
  expect(existsSync(join(paths.electronProfile, 'Cache'))).toBe(false)
})
