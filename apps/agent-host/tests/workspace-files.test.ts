import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { MAX_WORKSPACE_BYTES, parseHostParams, parseHostResult, type WorkspaceFileRequest } from '@agent-desktop/desktop-protocol'
import { workspaceFiles } from '../src/workspace-files.js'

const roots: string[] = []
const context = { hostInstanceId: 'host', workspaceId: 'workspace', sessionId: 'session' }
const root = () => { const path = mkdtempSync(join(tmpdir(), 'mcu-file-scope-')); roots.push(path); return path }
const read = (path: string): Extract<WorkspaceFileRequest, { kind: 'read' }> => ({ kind: 'read', context, path, offset: 1, limit: 100 })
afterEach(() => { for (const path of roots.splice(0)) rmSync(path, { recursive: true, force: true }) })

describe('local workspace file previews', () => {
  it('finds relative reference candidates across directories and supports explicit descent', () => {
    const path = root()
    const outside = root()
    mkdirSync(join(path, 'src', 'deep'), { recursive: true })
    writeFileSync(join(path, 'src', 'hello world.ts'), 'not included in references')
    writeFileSync(join(path, 'src', 'deep', 'hello.ts'), 'nested')
    writeFileSync(join(path, '.env.local'), 'protected')
    writeFileSync(join(outside, 'hello secret.ts'), 'outside')
    symlinkSync(outside, join(path, 'outside'), process.platform === 'win32' ? 'junction' : 'dir')
    const search = (query: string) => {
      const input = parseHostParams('workspaceFiles', { kind: 'references', context, path: query })
      if (!input.ok) throw new Error(input.error.message)
      const result = workspaceFiles(path, input.value)
      expect(parseHostResult('workspaceFiles', result).ok).toBe(true)
      return result
    }
    expect(search('')).toEqual({ kind: 'references', items: [{ path: 'src', kind: 'directory' }] })
    expect(search('src/')).toEqual({ kind: 'references', items: [
      { path: 'src/deep', kind: 'directory' }, { path: 'src/hello world.ts', kind: 'file' },
    ] })
    expect(search('HELLO')).toEqual({ kind: 'references', items: [
      { path: 'src/hello world.ts', kind: 'file' }, { path: 'src/deep/hello.ts', kind: 'file' },
    ] })
    expect(search('.env')).toEqual({ kind: 'references', items: [] })
    for (const query of ['../', '/src/', 'C:/src/', 'outside/', 'src/../']) expect(() => search(query), query).toThrow()
  })

  it('reads real UTF-8 line pages and binary bytes without mixing the formats', () => {
    const path = root()
    writeFileSync(join(path, 'code.txt'), '一\r\n二\r\n三\r\n')
    writeFileSync(join(path, 'binary.pdf'), Buffer.from([0, 255, 17]))
    const page = workspaceFiles(path, { ...read('code.txt'), offset: 2, limit: 1 })
    expect(page).toMatchObject({ kind: 'read', text: '二', lines: 1, offset: 2, eof: false })
    expect(parseHostResult('workspaceFiles', page).ok).toBe(true)
    expect(workspaceFiles(path, { kind: 'readBytes', context, path: 'binary.pdf', offset: 1, length: 2 })).toMatchObject({ base64: '/xE=', eof: true })
    expect(() => workspaceFiles(path, read('binary.pdf'))).toThrow()
  })

  it('rejects escape paths, protected metadata, credentials and directory junctions', () => {
    const path = root()
    const outside = root()
    mkdirSync(join(path, '.mcu-desktop'))
    writeFileSync(join(path, '.mcu-desktop', 'session.json'), 'private-state')
    writeFileSync(join(path, '.env'), 'private-credential')
    writeFileSync(join(outside, 'outside.txt'), 'outside')
    symlinkSync(outside, join(path, 'outside-link'), process.platform === 'win32' ? 'junction' : 'dir')
    symlinkSync(join(path, '.mcu-desktop'), join(path, 'state-link'), process.platform === 'win32' ? 'junction' : 'dir')
    for (const target of ['../outside.txt', join(outside, 'outside.txt'), '.env', '.mcu-desktop/session.json', 'outside-link/outside.txt', 'state-link/session.json']) {
      expect(() => workspaceFiles(path, read(target)), target).toThrow()
    }
    if (process.platform === 'win32') {
      expect(() => workspaceFiles(path, read('.ENV'))).toThrow()
      expect(() => workspaceFiles(path, read('file.txt:stream'))).toThrow()
    }
    expect(workspaceFiles(path, { kind: 'list', context, path: '' })).toMatchObject({ entries: [] })
  })

  it('bounds files, page parameters and response sizes', () => {
    const path = root()
    writeFileSync(join(path, 'huge.bin'), Buffer.alloc(MAX_WORKSPACE_BYTES + 1, 65))
    expect(() => workspaceFiles(path, { kind: 'readBytes', context, path: 'huge.bin', offset: 0 })).toThrow(/limit/u)
    expect(() => workspaceFiles(path, read('huge.bin'))).toThrow(/limit/u)
    expect(workspaceFiles(path, { kind: 'readBytes', context, path: 'huge.bin', offset: 0, length: 10 })).toMatchObject({ base64: 'QUFBQUFBQUFBQQ==', eof: false })
    for (const offset of [-1, 1.5, Number.POSITIVE_INFINITY]) {
      expect(parseHostParams('workspaceFiles', { ...read('x'), offset }).ok).toBe(false)
    }
    expect(parseHostResult('workspaceFiles', { kind: 'list', path: '', entries: [{ name: '../x', type: 'file' }], truncated: false }).ok).toBe(false)
    expect(parseHostParams('workspaceFiles', { ...read('x'), context: {} }).ok).toBe(false)
  })

  it('returns a new version when a file or a directory is changed', () => {
    const path = root()
    writeFileSync(join(path, 'file.txt'), 'first')
    const stat = () => workspaceFiles(path, { kind: 'stat', context, path: 'file.txt' })
    const first = stat()
    writeFileSync(join(path, 'file.txt'), 'different-content')
    expect(stat()).not.toEqual(first)
    expect(workspaceFiles(path, { kind: 'list', context, path: '' })).toMatchObject({ entries: [{ name: 'file.txt', type: 'file' }], truncated: false })
  })

  it('reports a missing stat without turning protected paths or failed reads into missing files', () => {
    const path = root()
    const stat = (target: string) => workspaceFiles(path, { kind: 'stat', context, path: target })
    const missing = stat('dir/file.txt')
    expect(missing).toMatchObject({ kind: 'stat', absent: true })
    expect(parseHostResult('workspaceFiles', missing)).toMatchObject({ ok: true, value: missing })
    expect(parseHostResult('workspaceFiles', { ...missing, version: 'v1' }).ok).toBe(false)
    expect(parseHostResult('workspaceFiles', { ...missing, absent: false, version: 'v1' }).ok).toBe(false)
    expect(() => stat('dir/.env')).toThrow()
    expect(() => stat('../missing.txt')).toThrow()
    expect(() => workspaceFiles(path, read('dir/file.txt'))).toThrow()
  })
})
