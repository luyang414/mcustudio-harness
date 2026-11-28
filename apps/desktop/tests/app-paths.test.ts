import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import {
  assertWorkspaceRootOutsideData, assertWorkspaceStateRootOwned, prepareAppPaths, readableWorkspaceStateRoot, resolveAppPaths, stateRootForWorkspace,
} from '../src/app-paths.js'

const roots: string[] = []
const temp = () => {
  const root = mkdtempSync(join(tmpdir(), 'mcu-app-paths-'))
  roots.push(root)
  return root
}
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }) })

it('resolves the product home, Electron profile and workspace state root', () => {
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
  expect(paths.workspacesDir).toBe(join(home, 'workspaces'))
  expect(stateRootForWorkspace(paths, 'workspace-a')).toBe(join(home, 'workspaces', 'workspace-a'))
  expect(readableWorkspaceStateRoot({ paths, workspaceId: 'workspace-a' }))
    .toBe(join(home, 'workspaces', 'workspace-a'))
})

it('uses the E2E profile as the data root and ignores --user-data-dir in production mode', () => {
  const root = temp()
  const profile = join(root, 'profile')
  const e2e = resolveAppPaths({
    appData: join(root, 'appdata'), userHome: root,
    env: {
      MCU_DESKTOP_E2E: '1',
      MCUSTUDIO_HOME: join(root, 'external-home'),
      MCU_ELECTRON_PROFILE: join(root, 'external-profile'),
    },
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

it('creates only the application roots and leaves legacy workspace state untouched', () => {
  const root = temp()
  const workspace = join(root, 'workspace')
  const paths = resolveAppPaths({ appData: join(root, 'appdata'), userHome: root, env: {} })
  mkdirSync(join(workspace, '.mcu-desktop'), { recursive: true })
  prepareAppPaths(paths)
  expect(existsSync(paths.home)).toBe(true)
  expect(existsSync(paths.electronProfile)).toBe(true)
  expect(existsSync(paths.workspacesDir)).toBe(true)
  expect(existsSync(join(workspace, '.mcu-desktop'))).toBe(true)
  expect(existsSync(stateRootForWorkspace(paths, 'workspace-a'))).toBe(false)
})

it('accepts an owned state root before and after the child directory is created', () => {
  const root = temp()
  const paths = resolveAppPaths({ appData: join(root, 'appdata'), userHome: root, env: {} })
  prepareAppPaths(paths)
  const stateRoot = stateRootForWorkspace(paths, 'workspace-a')
  expect(assertWorkspaceStateRootOwned(paths, 'workspace-a')).toBe(stateRoot)
  mkdirSync(stateRoot)
  expect(assertWorkspaceStateRootOwned(paths, 'workspace-a')).toBe(stateRoot)
})

it('rejects a state root that is a junction instead of its owned directory', () => {
  const root = temp()
  const paths = resolveAppPaths({ appData: join(root, 'appdata'), userHome: root, env: {} })
  prepareAppPaths(paths)
  const hidden = join(root, 'elsewhere')
  mkdirSync(hidden)
  const stateRoot = stateRootForWorkspace(paths, 'workspace-a')
  symlinkSync(hidden, stateRoot, process.platform === 'win32' ? 'junction' : 'dir')
  expect(() => assertWorkspaceStateRootOwned(paths, 'workspace-a')).toThrow(/link|owner/u)
})

it('rejects a redirected workspaces directory even when its child is a normal directory', () => {
  const root = temp()
  const paths = resolveAppPaths({ appData: join(root, 'appdata'), userHome: root, env: {} })
  mkdirSync(paths.home)
  const hidden = join(root, 'hidden-workspaces')
  mkdirSync(join(hidden, 'workspace-a'), { recursive: true })
  symlinkSync(hidden, paths.workspacesDir, process.platform === 'win32' ? 'junction' : 'dir')
  expect(() => assertWorkspaceStateRootOwned(paths, 'workspace-a')).toThrow(/Workspaces directory is a link/u)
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
