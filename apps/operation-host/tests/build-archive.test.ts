import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { BuildArchive } from '../src/build-archive.ts'

const roots: string[] = []

function project(): string {
  const root = mkdtempSync(join(tmpdir(), 'mcu-archive-'))
  roots.push(root)
  return root
}

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 })
})

describe('operation archive', () => {
  it('reserves a fresh directory and refuses to reuse one with files', () => {
    const root = project()
    const archive = BuildArchive.create(root, 'op-11111111-2222-3333-4444-555555555555')
    expect(archive.dir.startsWith(root)).toBe(true)
    writeFileSync(join(archive.outputDir, 'prior.hex'), ':00000001FF\n')
    expect(() => BuildArchive.create(root, 'op-11111111-2222-3333-4444-555555555555')).toThrow(/already contains files/u)
  })

  it('writes and reads back JSON atomically', () => {
    const root = project()
    const archive = BuildArchive.create(root, 'op-aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee')
    const digest = archive.writeJson('inputs', { fileCount: 2, gaps: [] })
    expect(digest).toMatch(/^[a-f0-9]{64}$/u)
    expect(archive.readJson('inputs')).toEqual({ fileCount: 2, gaps: [] })
  })

  it('collects hex artifacts with size, digest and relative path', () => {
    const root = project()
    const archive = BuildArchive.create(root, 'op-bbbbbbbb-cccc-dddd-eeee-ffffffffffff')
    writeFileSync(join(archive.outputDir, 'firmware.hex'), ':00000001FF\n')
    writeFileSync(join(archive.outputDir, 'notes.txt'), 'ignored')
    const artifacts = archive.collectHexArtifacts()
    expect(artifacts).toHaveLength(1)
    expect(artifacts[0]).toMatchObject({ role: 'hex', relativePath: 'output/firmware.hex', size: 12 })
    expect(artifacts[0]?.sha256).toMatch(/^[a-f0-9]{64}$/u)
  })

  it('detects a modified artifact when verifying the archive', () => {
    const root = project()
    const archive = BuildArchive.create(root, 'op-cccccccc-dddd-eeee-ffff-000000000000')
    const hexPath = join(archive.outputDir, 'firmware.hex')
    writeFileSync(hexPath, ':00000001FF\n')
    const [artifact] = archive.collectHexArtifacts()
    expect(artifact).toBeDefined()
    archive.writeJson('result', { artifacts: [artifact] })
    expect(archive.verify(undefined)).toEqual({ ok: true, errors: [] })
    writeFileSync(hexPath, ':00000001FF\n:0000000000\n')
    const verification = archive.verify(undefined)
    expect(verification.ok).toBe(false)
    expect(verification.errors.join(' ')).toMatch(/size changed|digest changed/u)
  })

  it('reports a missing result.json instead of pretending the archive is intact', () => {
    const root = project()
    const archive = BuildArchive.create(root, 'op-dddddddd-eeee-ffff-0000-111111111111')
    expect(archive.verify(undefined).ok).toBe(false)
  })

  it('appends build logs to the archive and tracks the offset', () => {
    const root = project()
    const archive = BuildArchive.create(root, 'op-eeeeeeee-ffff-0000-1111-222222222222')
    archive.openLog()
    archive.appendLog('line one\n')
    archive.appendLog('line two\n')
    expect(archive.logOffset()).toBe(18)
    archive.closeLog()
    expect(readFileSync(archive.logPath, 'utf8')).toBe('line one\nline two\n')
  })

  it('rejects an operation id that could escape the archive root', () => {
    const root = project()
    mkdirSync(join(root, 'nested'), { recursive: true })
    expect(() => BuildArchive.create(root, '..\\escape')).toThrow(/invalid operation id/u)
  })

  it('rejects an archive path whose parent is a junction to another directory', async () => {
    const root = project()
    const outside = project()
    const { symlinkSync } = await import('node:fs')
    // 工程里的 .mcu-desktop 指向工程外：词法检查会通过，必须靠真实路径检查拦住。
    symlinkSync(outside, join(root, '.mcu-desktop'), 'junction')
    expect(() => BuildArchive.create(root, 'op-ffffffff-0000-1111-2222-333333333333'))
      .toThrow(/traverses a link|real path escapes/u)
  })

  it('accepts a fresh archive in a normal project root', () => {
    const root = project()
    const archive = BuildArchive.create(root, 'op-99999999-8888-7777-6666-555555555555')
    expect(archive.dir).toContain('.mcu-desktop')
  })
})
