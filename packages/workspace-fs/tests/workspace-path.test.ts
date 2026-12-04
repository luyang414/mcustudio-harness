import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { workspacePath } from '@agent-desktop/workspace-fs'

const roots: string[] = []
const temp = () => { const root = mkdtempSync(join(tmpdir(), 'mcu-tool-path-')); roots.push(root); return root }
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }) })

describe('workspace tool path boundary', () => {
  it('accepts legal dot names and new descendants while rejecting real parent traversal', () => {
    const root = temp()
    mkdirSync(join(root, '..notes'))
    expect(workspacePath(root, '..notes/new.txt')).toBe(join(root, '..notes/new.txt'))
    expect(workspacePath(root, 'new/deep/file.txt')).toBe(join(root, 'new/deep/file.txt'))
    expect(() => workspacePath(root, '../outside.txt')).toThrow()
  })

  it('blocks protected names at every depth and Windows aliases before reading or writing', () => {
    const root = temp()
    mkdirSync(join(root, 'nested'))
    for (const path of ['.GIT/config', 'nested/.mcu-desktop/state.json', '.env', '.env.local', 'nested/.ENV.production']) expect(() => workspacePath(root, path), path).toThrow()
    if (process.platform === 'win32') for (const path of ['file.txt:stream', 'folder./file', 'folder /file', 'NUL', 'nested/COM1.txt']) expect(() => workspacePath(root, path), path).toThrow()
  })

  it('rejects junctions into protected data and missing descendants of an outside junction', () => {
    const root = temp()
    const outside = temp()
    mkdirSync(join(root, '.git'))
    writeFileSync(join(root, '.git', 'config'), 'synthetic fixture')
    symlinkSync(join(root, '.git'), join(root, 'alias'), process.platform === 'win32' ? 'junction' : 'dir')
    symlinkSync(outside, join(root, 'outside'), process.platform === 'win32' ? 'junction' : 'dir')
    expect(() => workspacePath(root, 'alias/config')).toThrow()
    expect(() => workspacePath(root, 'outside/missing/deep.txt')).toThrow()
    expect(readFileSync(join(root, '.git', 'config'), 'utf8')).toBe('synthetic fixture')
  })
})
