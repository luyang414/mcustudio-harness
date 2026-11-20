import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { resolvePlatformProjectEntry } from '../src/platform-project-entry.ts'

it('opens a directory directly and resolves a nested Makefile to its enclosing project', () => {
  const temp = mkdtempSync(join(tmpdir(), 'mcu-project-entry-'))
  try {
    const root = realpathSync.native(temp)
    const workdir = join(root, 'EIDE')
    mkdirSync(workdir)
    const file = join(workdir, 'Makefile')
    writeFileSync(file, '')
    expect(resolvePlatformProjectEntry(file, 'file')).toEqual({ file })
    expect(resolvePlatformProjectEntry(file, 'file', root)).toEqual({ root, file })
    const outside = join(root, 'outside')
    mkdirSync(outside)
    expect(() => resolvePlatformProjectEntry(file, 'file', outside)).toThrow('必须包含')
    writeFileSync(join(root, 'mcustudio.json'), JSON.stringify({
      schemaVersion: 1, defaultBuildConfigId: 'gcc',
      buildConfigs: [{ id: 'gcc', revision: 1, entryType: 'makefile', entryPath: 'EIDE/Makefile', workdir: 'EIDE', target: 'all', toolchain: 'gcc' }],
    }))
    expect(resolvePlatformProjectEntry(root, 'directory')).toEqual({ root })
    expect(resolvePlatformProjectEntry(file, 'file')).toEqual({ root, file })
    expect(() => resolvePlatformProjectEntry(join(root, 'mcustudio.json'), 'file')).toThrow('Makefile')
  } finally {
    rmSync(temp, { recursive: true, force: true })
  }
})
