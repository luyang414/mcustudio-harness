import { mkdtempSync, mkdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { NativeOpen } from '../src/native-open.ts'

const fakeIcon = { getFileIcon: vi.fn(async () => ({ toDataURL: () => 'data:image/png;base64,AA==' })) } as never

it('只向系统打开器传当前工作区已验证路径，拒绝越界、保护路径和未知应用', async () => {
  const root = mkdtempSync(join(tmpdir(), 'native-open-'))
  const shell = { openPath: vi.fn(async () => ''), showItemInFolder: vi.fn() }
  const opener = new NativeOpen(fakeIcon, shell)
  try {
    writeFileSync(join(root, 'file.txt'), 'ok')
    mkdirSync(join(root, '.GIT'))
    writeFileSync(join(root, '.env.local'), 'not-a-secret')
    expect(await opener.catalog(root)).toMatchObject({ apps: expect.arrayContaining([process.platform === 'win32' ? 'explorer' : process.platform === 'darwin' ? 'finder' : 'filemanager']) })
    expect(opener.applications(root, 'file.txt')).toMatchObject([{ id: 'default', default: true }])
    await opener.open(root, { path: 'file.txt' })
    expect(shell.openPath).toHaveBeenCalledWith(join(root, 'file.txt'))
    await opener.open(root, { path: 'file.txt', action: 'reveal' })
    expect(shell.showItemInFolder).toHaveBeenCalledWith(join(root, 'file.txt'))
    for (const request of [{ path: '..' }, { path: '.GIT' }, { path: '.env.local' }, { path: 'file.txt', app: 'arbitrary.exe' }, { path: 'file.txt', action: 'execute' }]) {
      await expect(opener.open(root, request)).rejects.toThrow()
    }
    expect(shell.openPath).toHaveBeenCalledTimes(1)
  } finally { rmSync(root, { recursive: true, force: true }) }
})

it('探测 Keil/IAR/VS Code，并用工程文件打开 Keil 与 IAR', async () => {
  const root = mkdtempSync(join(tmpdir(), 'native-open-editors-'))
  const bin = mkdtempSync(join(tmpdir(), 'native-open-bin-'))
  const shell = { openPath: vi.fn(async () => ''), showItemInFolder: vi.fn() }
  try {
    const realRoot = realpathSync(root)
    const vscode = join(bin, 'Code.exe')
    const keil = join(bin, 'UV4.exe')
    const iar = join(bin, 'IarIdePm.exe')
    for (const file of [vscode, keil, iar]) writeFileSync(file, '')
    mkdirSync(join(realRoot, 'MDK-ARM'))
    writeFileSync(join(realRoot, 'MDK-ARM', 'Project.uvprojx'), '<Project/>')
    mkdirSync(join(realRoot, 'EWARM'))
    writeFileSync(join(realRoot, 'EWARM', 'Project.eww'), '<Workspace/>')
    const launches: string[][] = []
    const opener = new NativeOpen(fakeIcon, shell, {
      platform: 'win32',
      candidates: { vscode: [vscode], keil: [keil], iar: [iar] },
      launch: async (executable, args) => { launches.push([executable, ...args]) },
    })
    expect((await opener.catalog(root)).apps).toEqual(expect.arrayContaining(['explorer', 'vscode', 'keil', 'iar']))
    await opener.open(root, { app: 'keil', path: '.' })
    expect(launches.at(-1)).toEqual([keil, join(realRoot, 'MDK-ARM', 'Project.uvprojx')])
    await opener.open(root, { app: 'iar', path: '.' })
    expect(launches.at(-1)).toEqual([iar, join(realRoot, 'EWARM', 'Project.eww')])
    await opener.open(root, { app: 'vscode', path: '.' })
    expect(launches.at(-1)).toEqual([vscode, realRoot])
  } finally {
    rmSync(root, { recursive: true, force: true })
    rmSync(bin, { recursive: true, force: true })
  }
})

it('工程里没有 Keil 工程文件时拒绝打开，而不是静默启动 IDE', async () => {
  const root = mkdtempSync(join(tmpdir(), 'native-open-noproject-'))
  const bin = mkdtempSync(join(tmpdir(), 'native-open-bin2-'))
  try {
    const keil = join(bin, 'UV4.exe')
    writeFileSync(keil, '')
    const opener = new NativeOpen(fakeIcon, { openPath: vi.fn(async () => ''), showItemInFolder: vi.fn() }, {
      platform: 'win32', candidates: { keil: [keil] }, launch: async () => undefined,
    })
    await expect(opener.open(root, { app: 'keil', path: '.' })).rejects.toThrow(/未找到/u)
  } finally {
    rmSync(root, { recursive: true, force: true })
    rmSync(bin, { recursive: true, force: true })
  }
})


it('allows application metadata while switching workspaces, but blocks open and reveal', async () => {
  const root = mkdtempSync(join(tmpdir(), 'native-open-switch-'))
  const shell = { openPath: vi.fn(async () => ''), showItemInFolder: vi.fn() }
  const launch = vi.fn(async () => undefined)
  try {
    const file = join(root, 'file.txt')
    const ide = join(root, 'Code.exe')
    writeFileSync(file, 'ok')
    writeFileSync(ide, '')
    const opener = new NativeOpen(fakeIcon, shell, { platform: 'win32', candidates: { vscode: [ide] }, launch })
    const context = { workspaceId: 'registered-workspace' }
    const resolveRoot = (value: unknown) => {
      if (value === context) return root
      throw new Error('Unregistered workspace')
    }
    const duringSwitch = (request: Record<string, unknown>) => opener.handle({ context, ...request }, resolveRoot, true)

    await expect(duringSwitch({ kind: 'catalog' })).resolves.toMatchObject({ apps: ['explorer', 'vscode'] })
    await expect(duringSwitch({ kind: 'applications', path: file })).resolves.toMatchObject([{ id: 'default' }])
    await expect(duringSwitch({ kind: 'applications', path: '..' })).rejects.toThrow()
    await expect(duringSwitch({ kind: 'catalog', context: undefined })).rejects.toThrow('Unregistered workspace')
    await expect(duringSwitch({ kind: 'open', path: file })).resolves.toBe(false)
    await expect(duringSwitch({ kind: 'open', path: file, action: 'reveal' })).resolves.toBe(false)
    await expect(duringSwitch({ kind: 'open', path: root, app: 'vscode' })).resolves.toBe(false)
    expect(shell.openPath).not.toHaveBeenCalled()
    expect(shell.showItemInFolder).not.toHaveBeenCalled()
    expect(launch).not.toHaveBeenCalled()
  } finally { rmSync(root, { recursive: true, force: true }) }
})
