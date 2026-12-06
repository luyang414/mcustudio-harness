import { expect, it } from 'vitest'
import { mkdtemp, mkdir, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { UserTerminals, resolveTerminalDiagnosticPath } from '../src/user-terminals.js'

it('终端环境读取偏好回滚，并按 Windows 偏好排列 shell', async () => {
  const terminals = new UserTerminals(() => ({ developerToolsEnabled: true, uiTerminal: { shell: 'pwsh', scrollbackLines: 4000 } }))
  const environment = await terminals.invoke(process.cwd(), 'session-a', { kind: 'environment', sessionId: 'session-a' }) as { scrollback: number }
  expect(environment.scrollback).toBe(4000)
  const shells = await terminals.invoke(process.cwd(), 'session-a', { kind: 'shells', sessionId: 'session-a' }) as { name: string }[]
  if (process.platform === 'win32') expect(shells[0]?.name).toBe('pwsh')
  else expect(shells.length).toBeGreaterThan(0)
  terminals.dispose()
})

it('opens only an existing ordinary project file for an absolute diagnostic path', async () => {
  const folder = await mkdtemp(join(tmpdir(), 'terminal-location-'))
  try {
    const root = join(folder, 'workspace')
    const src = join(root, 'Src')
    const build = join(root, 'build')
    const file = join(src, 'main example.c')
    const other = join(build, 'main example.c')
    const external = join(folder, 'outside')
    await mkdir(src, { recursive: true })
    await mkdir(build)
    await mkdir(external)
    const outside = join(external, 'main example.c')
    await Promise.all([file, other, outside].map(path => writeFile(path, 'int main(void) {}')))
    await symlink(external, join(root, 'linked'), 'junction')

    expect(await resolveTerminalDiagnosticPath(root, file)).toBe(await realpath(file))
    expect(await resolveTerminalDiagnosticPath(root, other)).toBe(await realpath(other))
    expect(await resolveTerminalDiagnosticPath(root, '../Src/main example.c')).toBeUndefined()
    expect(await resolveTerminalDiagnosticPath(root, 'main example.c')).toBeUndefined()
    expect(await resolveTerminalDiagnosticPath(root, outside)).toBeUndefined()
    expect(await resolveTerminalDiagnosticPath(root, root + '/../outside/main example.c')).toBeUndefined()
    expect(await resolveTerminalDiagnosticPath(root, join(root, 'linked', 'main example.c'))).toBeUndefined()
    expect(await resolveTerminalDiagnosticPath(root, src)).toBeUndefined()
    await rm(file)
    expect(await resolveTerminalDiagnosticPath(root, file)).toBeUndefined()
  } finally {
    await rm(folder, { force: true, recursive: true })
  }
})

it('rejects a diagnostic click whose terminal does not belong to the active session', async () => {
  const terminals = new UserTerminals()
  const request = { kind: 'resolveLocation', sessionId: 'session-a', id: 'terminal-a', path: import.meta.filename }
  await expect(terminals.invoke(process.cwd(), 'session-b', request)).rejects.toThrow('Inactive terminal session')
  await expect(terminals.invoke(process.cwd(), 'session-a', request)).rejects.toThrow('Terminal is no longer available')
})
