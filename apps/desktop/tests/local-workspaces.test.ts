import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { LocalWorkspaces } from '../src/local-workspaces.js'

it('最近工作区超过上限时保留初始工作区、当前活动项和新选择项', () => {
  const root = mkdtempSync(join(tmpdir(), 'many-workspaces-'))
  try {
    const initial = join(root, 'initial')
    const active = join(root, 'active')
    mkdirSync(initial); mkdirSync(active)
    const file = join(root, 'workspaces.json')
    const registry = new LocalWorkspaces(file, initial)
    registry.adopt(registry.picked(active))
    for (let i = 0; i < 55; i++) {
      const next = join(root, `other-${i}`)
      mkdirSync(next)
      registry.adopt(registry.picked(next), active)
    }
    expect(registry.list()).toHaveLength(50)
    const paths = registry.list().map(item => item.path)
    expect(paths).toContain(initial)
    expect(paths).toContain(active)
    expect(paths).toContain(join(root, 'other-54'))
    expect(JSON.parse(readFileSync(file, 'utf8'))).toHaveLength(50)
    expect(new LocalWorkspaces(file, initial).list()).toHaveLength(50)
  } finally { rmSync(root, { recursive: true, force: true }) }
})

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

it('registers an already authorized active workspace without a native chooser', () => {
  const root = mkdtempSync(join(tmpdir(), 'mcu-workspace-register-'))
  try {
    const initial = join(root, 'a')
    const target = join(root, 'b')
    mkdirSync(initial); mkdirSync(target)
    const file = join(root, 'workspaces.json')
    const registry = new LocalWorkspaces(file, initial)
    const entry = registry.registerActive(target)
    expect(entry.path).toBe(target)
    expect(registry.resolve(entry.workspaceId).path).toBe(target)
    const reopened = new LocalWorkspaces(file, target)
    expect(reopened.list().map(item => item.path)).toEqual(expect.arrayContaining([initial, target]))
  } finally { rmSync(root, { recursive: true, force: true }) }
})

it('persists display names while preserving stable path identity', () => {
  const root = mkdtempSync(join(tmpdir(), 'mcu-workspace-title-'))
  try {
    const initial = join(root, 'a')
    const other = join(root, 'b')
    mkdirSync(initial)
    mkdirSync(other)
    const file = join(root, 'workspaces.json')
    const registry = new LocalWorkspaces(file, initial)
    const entry = registry.list()[0]!
    registry.adopt(registry.picked(other))
    const renamed = registry.rename(entry.workspaceId, 'MCU资料')
    expect(renamed).toMatchObject({ workspaceId: entry.workspaceId, path: initial, title: 'MCU资料' })
    expect(new LocalWorkspaces(file, initial).resolve(entry.workspaceId).title).toBe('MCU资料')
    expect(() => registry.rename(entry.workspaceId, '  ')).toThrow()
    expect(() => registry.rename(registry.list()[1]!.workspaceId, 'MCU资料')).toThrow(/already exists/u)
    expect(() => registry.rename(entry.workspaceId, `${'x'.repeat(513)} `)).toThrow(/512/u)
  } finally { rmSync(root, { recursive: true, force: true }) }
})

it('keeps all alias registration paths for legacy ID migration after canonical dedupe', () => {
  const root = mkdtempSync(join(tmpdir(), 'mcu-workspace-alias-identity-'))
  try {
    const real = join(root, 'project')
    const alias = join(root, 'alias')
    mkdirSync(real)
    symlinkSync(real, alias, process.platform === 'win32' ? 'junction' : 'dir')
    const file = join(root, 'workspaces.json')
    writeFileSync(file, JSON.stringify([{ path: real, title: 'Real' }, { path: alias, title: 'Alias' }]), 'utf8')
    const registry = new LocalWorkspaces(file, real)
    expect(registry.list()).toHaveLength(1)
    expect(registry.workspaceIdentityRows().map(row => row.path).sort()).toEqual([alias, real].sort())
    registry.persistIndex()
    const persisted = JSON.parse(readFileSync(file, 'utf8')) as Array<{ path: string }>
    expect(persisted.map(row => row.path).sort()).toEqual([alias, real].sort())
    expect(new LocalWorkspaces(file, real).workspaceIdentityRows().map(row => row.path).sort()).toEqual([alias, real].sort())
  } finally { rmSync(root, { recursive: true, force: true }) }
})

it('prefers a saved canonical workspaceId over recomputing it from the path', () => {
  const root = mkdtempSync(join(tmpdir(), 'mcu-workspace-saved-id-'))
  try {
    const initial = join(root, 'a')
    mkdirSync(initial)
    const file = join(root, 'workspaces.json')
    const savedId = `workspace-${'e'.repeat(64)}`
    writeFileSync(file, JSON.stringify([{ path: initial, title: 'Saved', workspaceId: savedId }]), 'utf8')
    const registry = new LocalWorkspaces(file, initial)
    expect(registry.list()[0]).toMatchObject({ workspaceId: savedId, title: 'Saved' })
    registry.persistIndex()
    const reopened = new LocalWorkspaces(file, initial)
    expect(reopened.list()[0]?.workspaceId).toBe(savedId)
  } finally { rmSync(root, { recursive: true, force: true }) }
})

it('loads persisted workspace titles and keeps them when the path is adopted again', () => {
  const root = mkdtempSync(join(tmpdir(), 'mcu-workspace-title-load-'))
  try {
    const initial = join(root, 'a')
    mkdirSync(initial)
    const file = join(root, 'workspaces.json')
    writeFileSync(file, JSON.stringify([{ path: initial, title: 'My Workspace' }]), 'utf8')
    const registry = new LocalWorkspaces(file, initial)
    expect(registry.list()[0]?.title).toBe('My Workspace')
    expect(registry.adopt(registry.picked(initial)).title).toBe('My Workspace')
  } finally { rmSync(root, { recursive: true, force: true }) }
})

it('removes any workspace registration including the active one without touching its folder', () => {
  const root = mkdtempSync(join(tmpdir(), 'mcu-workspace-remove-'))
  try {
    const initial = join(root, 'a')
    const other = join(root, 'b')
    mkdirSync(initial); mkdirSync(other)
    const file = join(root, 'workspaces.json')
    const registry = new LocalWorkspaces(file, initial)
    registry.adopt(registry.picked(other))
    const active = registry.list().find(item => item.path === initial)!
    const entry = registry.list().find(item => item.path === other)!
    expect(registry.remove(active.workspaceId)).toBe(true)
    expect(existsSync(initial)).toBe(true)
    expect(registry.list().map(item => item.path)).toEqual([other])
    expect(registry.listDetached()).toMatchObject([{ workspaceId: active.workspaceId, path: initial }])
    expect(() => registry.resolve(active.workspaceId)).toThrow(/unavailable/u)
    const reopened = new LocalWorkspaces(file, initial)
    expect(reopened.list().map(item => item.path)).toEqual([other])
    expect(reopened.listDetached().map(item => item.path)).toEqual([initial])
    expect(registry.remove(entry.workspaceId)).toBe(true)
    expect(registry.list()).toEqual([])
    expect(registry.listDetached().map(item => item.path)).toEqual([initial, other])
  } finally { rmSync(root, { recursive: true, force: true }) }
})

it('keeps a removed workspace as a detached ungrouped root until it is adopted again', () => {
  const root = mkdtempSync(join(tmpdir(), 'mcu-workspace-detached-'))
  try {
    const initial = join(root, 'a')
    const other = join(root, 'b')
    mkdirSync(initial); mkdirSync(other)
    const file = join(root, 'workspaces.json')
    const registry = new LocalWorkspaces(file, initial)
    registry.adopt(registry.picked(other))
    const entry = registry.list().find(item => item.path === other)!
    registry.remove(entry.workspaceId)
    expect(registry.listDetached()).toMatchObject([{ workspaceId: entry.workspaceId, path: other, title: 'b' }])
    expect(registry.resolveAny(entry.workspaceId).path).toBe(other)
    expect(JSON.parse(readFileSync(file, 'utf8'))).toContainEqual(expect.objectContaining({ path: other, title: 'b', detached: true }))

    const reopened = new LocalWorkspaces(file, initial)
    expect(reopened.list().map(item => item.path)).toEqual([initial])
    expect(reopened.listDetached().map(item => item.path)).toEqual([other])
    reopened.picked(other)
    const adopted = reopened.adopt(other)
    expect(adopted.path).toBe(other)
    expect(reopened.listDetached()).toEqual([])
    expect(reopened.list().map(item => item.path)).toEqual([initial, other])
    expect(JSON.parse(readFileSync(file, 'utf8'))).toContainEqual(expect.objectContaining({ path: other, title: 'b' }))
  } finally { rmSync(root, { recursive: true, force: true }) }
})
