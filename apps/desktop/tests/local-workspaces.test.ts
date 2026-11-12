import { mkdtempSync, mkdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { LocalWorkspaces } from '../src/local-workspaces.js'

it('only adopts a directory picked by the native chooser and restores its allowed ID', () => {
  const root = mkdtempSync(join(tmpdir(), 'mcu-workspaces-'))
  try {
    const initial = join(root, 'a')
    const selected = join(root, 'b')
    mkdirSync(initial); mkdirSync(selected)
    const file = join(root, 'config', 'workspaces.json')
    const registry = new LocalWorkspaces(file, initial)
    expect(() => registry.adopt(selected)).toThrow()
    const choice = registry.picked(selected)
    registry.clearPick()
    expect(() => registry.adopt(choice)).toThrow()
    registry.picked(selected)
    expect(() => registry.adopt(initial)).toThrow()
    const entry = registry.adopt(choice)
    expect(() => registry.adopt(choice)).toThrow()
    expect(() => registry.resolve('unselected-id')).toThrow()
    const reopened = new LocalWorkspaces(file, initial)
    expect(reopened.resolve(entry.workspaceId).path).toBe(selected)
    expect(reopened.list()).toHaveLength(2)
  } finally { rmSync(root, { recursive: true, force: true }) }
})
