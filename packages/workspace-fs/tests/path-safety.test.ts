import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { assertAbsolutePath, assertOutsideWorkspace, isPathInside, optionalAbsolutePath } from '@agent-desktop/workspace-fs'

const roots: string[] = []
const temp = () => {
  const root = mkdtempSync(join(tmpdir(), 'mcu-path-safety-'))
  roots.push(root)
  return root
}
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }) })

describe('path safety', () => {
  it('checks lexical descendants including missing paths', () => {
    const root = temp()
    const outside = temp()
    expect(isPathInside(root, root)).toBe(true)
    expect(isPathInside(root, join(root, 'new', 'file.txt'))).toBe(true)
    expect(isPathInside(root, outside)).toBe(false)
    expect(isPathInside(root, join(outside, 'file.txt'))).toBe(false)
  })

  it('does not treat links pointing outside the root as inside', () => {
    const root = temp()
    const outside = temp()
    const insideTarget = join(root, 'target')
    mkdirSync(insideTarget)
    symlinkSync(outside, join(root, 'outside-link'), process.platform === 'win32' ? 'junction' : 'dir')
    symlinkSync(insideTarget, join(root, 'inside-link'), process.platform === 'win32' ? 'junction' : 'dir')
    expect(isPathInside(root, join(root, 'outside-link', 'missing', 'file.txt'))).toBe(false)
    expect(isPathInside(root, join(root, 'inside-link', 'missing', 'file.txt'))).toBe(true)
    symlinkSync(join(outside, 'not-created'), join(root, 'dangling-link'), process.platform === 'win32' ? 'junction' : 'dir')
    expect(() => isPathInside(root, join(root, 'dangling-link', 'file.txt'))).toThrow(/resolve|cannot/u)
  })

  it('fails closed when a boundary component cannot be inspected', () => {
    const root = temp()
    const file = join(root, 'file.txt')
    writeFileSync(file, 'not a directory')
    expect(() => isPathInside(root, join(file, 'child'))).toThrow(/non-directory|cannot inspect/u)
    expect(() => assertOutsideWorkspace(root, join(file, 'child'), 'MCU_TEST_ROOT')).toThrow(/cannot be verified/u)
  })

  it('requires absolute environment paths and rejects workspace-internal user paths', () => {
    const root = temp()
    const outside = temp()
    expect(assertAbsolutePath('MCU_TEST_ROOT', root)).toBe(root)
    expect(() => assertAbsolutePath('MCU_TEST_ROOT', 'relative/path')).toThrow(/absolute/u)
    expect(() => assertAbsolutePath('MCU_TEST_ROOT', `${root}\0suffix`)).toThrow(/absolute/u)
    expect(assertOutsideWorkspace(root, outside, 'MCU_TEST_ROOT')).toBe(outside)
    expect(() => assertOutsideWorkspace(root, join(root, 'inside'), 'MCU_TEST_ROOT')).toThrow(/outside/u)
  })

  it('treats blank optional paths as unset and preserves trailing spaces on valid paths', () => {
    const root = temp()
    expect(optionalAbsolutePath('MCU_TEST_ROOT', '   ')).toBeUndefined()
    expect(optionalAbsolutePath('MCU_TEST_ROOT', join(root, 'config '))).toBe(join(root, 'config '))
    expect(() => optionalAbsolutePath('MCU_TEST_ROOT', 'relative/path')).toThrow(/absolute/u)
  })
})
