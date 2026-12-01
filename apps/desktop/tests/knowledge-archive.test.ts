import { createHash } from 'node:crypto'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, posix } from 'node:path'
import { createRequire } from 'node:module'
import type { SevenZipModuleFactory } from '7z-wasm'
import { describe, expect, it } from 'vitest'
import { extractStudioArchive } from '../src/knowledge-archive.ts'

const createSevenZip = createRequire(import.meta.url)('7z-wasm') as SevenZipModuleFactory

async function pack(files: Record<string, string>): Promise<Uint8Array> {
  const tool = await createSevenZip({ print() {}, printErr() {}, quit(code, error) { if (code !== 0) throw error } })
  const directories = new Set<string>()
  for (const [path, contents] of Object.entries(files)) {
    for (const part of posix.dirname('/' + path).split('/').slice(1)) {
      if (part === '') continue
      // Fixture files are either in the root or one directory below it.
      if (!directories.has(part)) tool.FS.mkdir('/' + part)
      directories.add(part)
    }
    tool.FS.writeFile('/' + path, contents)
  }
  tool.callMain(['a', '-t7z', '-mx=1', '/resource.7z', ...Object.keys(files)])
  return tool.FS.readFile('/resource.7z')
}

describe('7z resource archives', () => {
  it.each([
    ['knowledge', 'manifest.json'],
    ['project-template', 'bundle/template.json'],
  ] as const)('安装 %s 归档并计算摘要', async (kind, manifest) => {
    const root = await mkdtemp(join(tmpdir(), 'studio-7z-'))
    try {
      const bytes = await pack({ [manifest]: '{}', '说明.txt': 'example\n' })
      const file = join(root, 'archive.7z')
      await writeFile(file, bytes)
      const result = await extractStudioArchive(file, join(root, 'content'), kind, '7z')
      expect(result.sha256).toBe(createHash('sha256').update(bytes).digest('hex'))
      expect(await readFile(join(root, 'content', manifest), 'utf8')).toBe('{}')
      expect(await readFile(join(root, 'content', '说明.txt'), 'utf8')).toBe('example\n')
      expect(result.directory).toBe(manifest.includes('/') ? join(root, 'content', 'bundle') : join(root, 'content'))
    } finally { await rm(root, { recursive: true, force: true }) }
  })

  it('拒绝 Windows 大小写冲突和设备名称', async () => {
    const root = await mkdtemp(join(tmpdir(), 'studio-7z-invalid-'))
    try {
      const file = join(root, 'invalid.7z')
      await writeFile(file, await pack({ 'manifest.json': '{}', 'con.txt': 'bad' }))
      await expect(extractStudioArchive(file, join(root, 'content'), 'knowledge', '7z')).rejects.toThrow(/路径/u)
      await writeFile(file, await pack({ 'manifest.json': '{}', 'A.txt': 'one', 'a.txt': 'two' }))
      await expect(extractStudioArchive(file, join(root, 'content'), 'knowledge', '7z')).rejects.toThrow(/重复/u)
    } finally { await rm(root, { recursive: true, force: true }) }
  })
})
