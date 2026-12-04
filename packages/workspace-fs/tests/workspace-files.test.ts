import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { MAX_WORKSPACE_BYTES, parseHostParams, parseHostResult, type WorkspaceFileRequest } from '@agent-desktop/desktop-protocol'
import { workspaceFiles } from '@agent-desktop/workspace-fs'

const roots: string[] = []
const context = { hostInstanceId: 'host', workspaceId: 'workspace', sessionId: 'session' }
const root = () => { const path = mkdtempSync(join(tmpdir(), 'mcu-file-scope-')); roots.push(path); return path }
const read = (path: string): Extract<WorkspaceFileRequest, { kind: 'read' }> => ({ kind: 'read', context, path, offset: 1, limit: 100 })
afterEach(() => { for (const path of roots.splice(0)) rmSync(path, { recursive: true, force: true }) })

describe('local workspace file previews', () => {
  it('finds relative reference candidates across directories and supports explicit descent', async () => {
    const path = root()
    const outside = root()
    mkdirSync(join(path, 'src', 'deep'), { recursive: true })
    writeFileSync(join(path, 'src', 'hello world.ts'), 'not included in references')
    writeFileSync(join(path, 'src', 'deep', 'hello.ts'), 'nested')
    writeFileSync(join(path, '.env.local'), 'protected')
    writeFileSync(join(outside, 'hello secret.ts'), 'outside')
    symlinkSync(outside, join(path, 'outside'), process.platform === 'win32' ? 'junction' : 'dir')
    const search = async (query: string) => {
      const input = parseHostParams('workspaceFiles', { kind: 'references', context, path: query })
      if (!input.ok) throw new Error(input.error.message)
      const result = await workspaceFiles(path, input.value)
      expect(parseHostResult('workspaceFiles', result).ok).toBe(true)
      return result
    }
    expect(await search('')).toEqual({ kind: 'references', items: [{ path: 'src', kind: 'directory' }] })
    expect(await search('src/')).toEqual({ kind: 'references', items: [
      { path: 'src/deep', kind: 'directory' }, { path: 'src/hello world.ts', kind: 'file' },
    ] })
    expect(await search('HELLO')).toEqual({ kind: 'references', items: [
      { path: 'src/hello world.ts', kind: 'file' }, { path: 'src/deep/hello.ts', kind: 'file' },
    ] })
    expect(await search('.env')).toEqual({ kind: 'references', items: [] })
    for (const query of ['../', '/src/', 'C:/src/', 'outside/', 'src/../']) await expect(search(query), query).rejects.toThrow()
  })

  it('reads real UTF-8 line pages and binary bytes without mixing the formats', async () => {
    const path = root()
    writeFileSync(join(path, 'code.txt'), '一\r\n二\r\n三\r\n')
    writeFileSync(join(path, 'binary.pdf'), Buffer.from([0, 255, 17]))
    const page = await workspaceFiles(path, { ...read('code.txt'), offset: 2, limit: 1 })
    expect(page).toMatchObject({ kind: 'read', text: '二', lines: 1, offset: 2, eof: false })
    expect(parseHostResult('workspaceFiles', page).ok).toBe(true)
    expect(await workspaceFiles(path, { kind: 'readBytes', path: 'binary.pdf', offset: 1, length: 2 })).toMatchObject({ base64: '/xE=', eof: true })
    await expect(workspaceFiles(path, read('binary.pdf'))).rejects.toThrow()
  })

  it('reads a registered alias path from its previously resolved workspace root', async () => {
    const path = root()
    const alias = join(root(), 'alias')
    mkdirSync(join(path, 'notes'))
    writeFileSync(join(path, 'notes', 'readme.md'), 'workspace notes')
    symlinkSync(path, alias, process.platform === 'win32' ? 'junction' : 'dir')

    await expect(workspaceFiles(path, { kind: 'list', path: join(alias, 'notes') }, alias)).resolves.toMatchObject({
      path: 'notes', entries: [{ name: 'readme.md', type: 'file' }],
    })
    await expect(workspaceFiles(path, read(join(alias, 'notes', 'readme.md')), alias)).resolves.toMatchObject({ text: 'workspace notes' })
  })

  it('rejects escape paths, protected metadata, credentials and directory junctions', async () => {
    const path = root()
    const outside = root()
    mkdirSync(join(path, '.mcu-desktop'))
    writeFileSync(join(path, '.mcu-desktop', 'session.json'), 'private-state')
    writeFileSync(join(path, '.env'), 'private-credential')
    writeFileSync(join(outside, 'outside.txt'), 'outside')
    symlinkSync(outside, join(path, 'outside-link'), process.platform === 'win32' ? 'junction' : 'dir')
    symlinkSync(join(path, '.mcu-desktop'), join(path, 'state-link'), process.platform === 'win32' ? 'junction' : 'dir')
    for (const target of ['../outside.txt', join(outside, 'outside.txt'), '.env', '.mcu-desktop/session.json', 'outside-link/outside.txt', 'state-link/session.json']) {
      await expect(workspaceFiles(path, read(target)), target).rejects.toThrow()
    }
    if (process.platform === 'win32') {
      await expect(workspaceFiles(path, read('.ENV'))).rejects.toThrow()
      await expect(workspaceFiles(path, read('file.txt:stream'))).rejects.toThrow()
    }
    expect(await workspaceFiles(path, { kind: 'list', path: '' })).toMatchObject({ entries: [] })
  })

  it('bounds files, page parameters and response sizes', async () => {
    const path = root()
    writeFileSync(join(path, 'huge.bin'), Buffer.alloc(MAX_WORKSPACE_BYTES + 1, 65))
    await expect(workspaceFiles(path, { kind: 'readBytes', path: 'huge.bin', offset: 0 })).rejects.toThrow(/limit/u)
    await expect(workspaceFiles(path, read('huge.bin'))).rejects.toThrow(/limit/u)
    expect(await workspaceFiles(path, { kind: 'readBytes', path: 'huge.bin', offset: 0, length: 10 })).toMatchObject({ base64: 'QUFBQUFBQUFBQQ==', eof: false })
    for (const offset of [-1, 1.5, Number.POSITIVE_INFINITY]) {
      expect(parseHostParams('workspaceFiles', { ...read('x'), offset }).ok).toBe(false)
    }
    expect(parseHostResult('workspaceFiles', { kind: 'list', path: '', entries: [{ name: '../x', type: 'file' }], truncated: false }).ok).toBe(false)
    expect(parseHostParams('workspaceFiles', { ...read('x'), context: {} }).ok).toBe(false)
  })

  it('returns a new version when a file or a directory is changed', async () => {
    const path = root()
    writeFileSync(join(path, 'file.txt'), 'first')
    const stat = () => workspaceFiles(path, { kind: 'stat', path: 'file.txt' })
    const first = await stat()
    writeFileSync(join(path, 'file.txt'), 'different-content')
    expect(await stat()).not.toEqual(first)
    expect(await workspaceFiles(path, { kind: 'list', path: '' })).toMatchObject({ entries: [{ name: 'file.txt', type: 'file' }], truncated: false })
  })

  it('reports a missing stat without turning protected paths or failed reads into missing files', async () => {
    const path = root()
    const stat = (target: string) => workspaceFiles(path, { kind: 'stat', path: target })
    const missing = await stat('dir/file.txt')
    expect(missing).toMatchObject({ kind: 'stat', absent: true })
    expect(parseHostResult('workspaceFiles', missing)).toMatchObject({ ok: true, value: missing })
    expect(parseHostResult('workspaceFiles', { ...missing, version: 'v1' }).ok).toBe(false)
    expect(parseHostResult('workspaceFiles', { ...missing, absent: false, version: 'v1' }).ok).toBe(false)
    await expect(stat('dir/.env')).rejects.toThrow()
    await expect(stat('../missing.txt')).rejects.toThrow()
    await expect(workspaceFiles(path, read('dir/file.txt'))).rejects.toThrow()
  })
})
