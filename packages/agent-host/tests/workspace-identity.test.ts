import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, rmSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve, sep } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  canonicalWorkspaceRoot,
  sameWorkspace,
  workspaceCanonicalId,
  workspaceIdForRoot,
  workspaceLegacyId,
  workspaceRealPath,
} from '../src/workspace-identity.ts'

const roots: string[] = []
const temp = () => {
  const root = mkdtempSync(join(tmpdir(), 'mcu-workspace-identity-'))
  roots.push(root)
  return root
}
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }) })

describe('workspace identity', () => {
  it('uses the canonical ID for persistence and keeps the legacy alias calculable', () => {
    const parent = temp()
    const root = join(parent, 'project')
    mkdirSync(root)
    const absolute = resolve(root)
    const normalized = process.platform === 'win32' ? absolute.toLowerCase() : absolute
    const legacy = `workspace-${createHash('sha256').update(normalized).digest('hex')}`
    expect(workspaceLegacyId(root)).toBe(legacy)
    expect(workspaceIdForRoot(root)).toBe(workspaceCanonicalId(root))
  })

  it('makes real path and alias share the canonical ID while the legacy alias stays distinct', () => {
    const parent = temp()
    const root = join(parent, 'project')
    const alias = join(parent, 'alias')
    mkdirSync(root)
    symlinkSync(root, alias, process.platform === 'win32' ? 'junction' : 'dir')

    expect(canonicalWorkspaceRoot(alias)).toBe(canonicalWorkspaceRoot(root))
    expect(sameWorkspace(alias, root)).toBe(true)
    expect(workspaceRealPath(alias)).toBe(workspaceRealPath(root))
    expect(workspaceCanonicalId(alias)).toBe(workspaceCanonicalId(root))
    expect(workspaceLegacyId(alias)).not.toBe(workspaceLegacyId(root))
  })

  it.skipIf(process.platform === 'win32')('preserves legal trailing spaces instead of trimming paths', () => {
    const parent = temp()
    const plain = join(parent, 'project')
    const spaced = join(parent, 'project ')
    mkdirSync(plain)
    mkdirSync(spaced)
    expect(canonicalWorkspaceRoot(plain)).not.toBe(canonicalWorkspaceRoot(spaced))
    expect(workspaceLegacyId(plain)).not.toBe(workspaceLegacyId(spaced))
  })

  it.skipIf(process.platform === 'win32')('preserves a trailing backslash as a POSIX filename character', () => {
    const parent = temp()
    const plain = join(parent, 'project')
    const backslash = join(parent, 'project\\')
    mkdirSync(plain)
    mkdirSync(backslash)
    expect(canonicalWorkspaceRoot(plain)).not.toBe(canonicalWorkspaceRoot(backslash))
    expect(workspaceLegacyId(plain)).not.toBe(workspaceLegacyId(backslash))
  })

  it('normalizes trailing separators and keeps missing paths lexical', () => {
    const parent = temp()
    const root = join(parent, 'project')
    mkdirSync(root)
    expect(canonicalWorkspaceRoot(`${root}${sep}`)).toBe(canonicalWorkspaceRoot(root))
    const missing = join(parent, 'missing', 'child')
    expect(canonicalWorkspaceRoot(missing)).toBe(canonicalWorkspaceRoot(`${missing}${sep}`))
    expect(sameWorkspace(missing, missing)).toBe(true)
  })

  it.skipIf(process.platform !== 'win32')('strips Windows extended/UNC prefixes before comparison', () => {
    expect(canonicalWorkspaceRoot('\\\\?\\C:\\Work\\Project\\')).toBe('c:\\work\\project')
    expect(canonicalWorkspaceRoot('\\\\?\\UNC\\Server\\Share\\Folder\\')).toBe('\\\\server\\share\\folder')
  })
})
