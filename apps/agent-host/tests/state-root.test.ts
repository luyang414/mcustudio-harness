import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, relative } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { workspaceIdForRoot } from '@agent-desktop/agent-host/workspace-identity'
import { resolveStateRoot } from '../src/state-root.ts'

const roots: string[] = []
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }) })
const temp = (name: string) => { const root = mkdtempSync(join(tmpdir(), name)); roots.push(root); return root }

it('derives a new state root from MCUSTUDIO_HOME instead of the workspace', () => {
  const home = temp('state-root-home-')
  const workspace = temp('state-root-workspace-')
  const id = `workspace-${'a'.repeat(64)}`
  expect(resolveStateRoot(workspace, id, { MCUSTUDIO_HOME: home })).toBe(join(home, 'workspaces', id))
  expect(resolveStateRoot(workspace, '', { MCUSTUDIO_HOME: home }))
    .toBe(join(home, 'workspaces', workspaceIdForRoot(workspace)))
})

it('does not let an invalid workspace id escape the workspaces directory', () => {
  const home = temp('state-root-home-')
  const workspace = temp('state-root-workspace-')
  const resolved = resolveStateRoot(workspace, '../outside', { MCUSTUDIO_HOME: home })
  expect(relative(join(home, 'workspaces'), resolved).startsWith('..')).toBe(false)
  expect(resolved).toBe(join(home, 'workspaces', workspaceIdForRoot(workspace)))
})

it('prefers an explicit absolute state root and rejects relative paths', () => {
  const workspace = temp('state-root-workspace-')
  const stateRoot = join(temp('state-root-explicit-'), 'state')
  expect(resolveStateRoot(workspace, '', { MCU_STATE_ROOT: stateRoot })).toBe(stateRoot)
  expect(() => resolveStateRoot(workspace, '', { MCU_STATE_ROOT: '.mcu-desktop' })).toThrow(/absolute/u)
})

it('rejects a linked derived workspaces directory before the workspace child exists', () => {
  const home = temp('state-root-home-')
  const workspace = temp('state-root-workspace-')
  const outside = temp('state-root-outside-')
  const id = `workspace-${'c'.repeat(64)}`
  try {
    symlinkSync(outside, join(home, 'workspaces'), process.platform === 'win32' ? 'junction' : 'dir')
  } catch {
    return
  }
  expect(() => resolveStateRoot(workspace, id, { MCUSTUDIO_HOME: home }))
    .toThrow(/Workspaces directory is a link/u)
})

it('rejects a linked derived state root', () => {
  const home = temp('state-root-home-')
  const workspace = temp('state-root-workspace-')
  const outside = temp('state-root-outside-')
  const id = `workspace-${'b'.repeat(64)}`
  mkdirSync(join(home, 'workspaces'))
  const stateRoot = join(home, 'workspaces', id)
  try {
    symlinkSync(outside, stateRoot, process.platform === 'win32' ? 'junction' : 'dir')
  } catch {
    return
  }
  expect(() => resolveStateRoot(workspace, id, { MCUSTUDIO_HOME: home })).toThrow(/link/u)
})

it('rejects a linked explicit state root', () => {
  const workspace = temp('state-root-workspace-')
  const outside = temp('state-root-outside-')
  const parent = temp('state-root-parent-')
  const stateRoot = join(parent, 'state')
  try {
    symlinkSync(outside, stateRoot, process.platform === 'win32' ? 'junction' : 'dir')
  } catch {
    return
  }
  expect(() => resolveStateRoot(workspace, '', { MCU_STATE_ROOT: stateRoot })).toThrow(/link/u)
})

it('creates no directories while resolving', () => {
  const home = temp('state-root-home-')
  const workspace = temp('state-root-workspace-')
  mkdirSync(join(home, 'workspaces'))
  const resolved = resolveStateRoot(workspace, '', { MCUSTUDIO_HOME: home })
  expect(relative(join(home, 'workspaces'), resolved).startsWith('..')).toBe(false)
  expect(existsSync(resolved)).toBe(false)
})
