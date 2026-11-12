import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { NativeOpen } from '../src/native-open.ts'

it('只向系统打开器传当前工作区已验证路径，拒绝越界、保护路径和未知应用', async () => {
  const root = mkdtempSync(join(tmpdir(), 'native-open-'))
  const shell = { openPath: vi.fn(async () => ''), showItemInFolder: vi.fn() }
  const opener = new NativeOpen({ getFileIcon: vi.fn(async () => ({ toDataURL: () => 'data:image/png;base64,AA==' })) } as never, shell)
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
