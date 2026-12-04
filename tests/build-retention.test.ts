import { mkdirSync, readdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { cleanObsoleteDesktopArtifacts, stalePreviousBuilds } from '../scripts/lib/build-retention.mjs'
import { createRunTemp } from '../scripts/lib/run-temp.mjs'

it('cleans old Windows installers and unpacked backups while keeping current outputs', () => {
  const run = createRunTemp('pack')
  try {
    const backup = join(run.path, 'win-unpacked-prev-123')
    mkdirSync(backup)
    writeFileSync(join(backup, 'old.exe'), '')
    const current = ['McuStudio-Harness-Setup-0.0.0-x64.exe', 'McuStudio-Harness-Setup-0.0.0-x64.exe.blockmap', 'custom.exe']
    const stale = ['Agent-Desktop-Setup-0.0.0-x64.exe', 'Agent-Desktop-Setup-0.0.0-x64.exe.blockmap']
    for (const name of [...current, ...stale]) writeFileSync(join(run.path, name), '')
    mkdirSync(join(run.path, 'win-unpacked'))
    cleanObsoleteDesktopArtifacts(run.path)
    expect(readdirSync(run.path).sort()).toEqual([...current, 'win-unpacked'].sort())
  } finally { run.dispose() }
})

describe('stalePreviousBuilds', () => {
  it('keeps only the newest previous build by numeric timestamp', () => {
    const names = [
      'win-unpacked',
      'win-unpacked-prev-100',
      'win-unpacked-prev-300',
      'win-unpacked-prev-200',
      'Agent-Desktop-Setup-0.0.0-x64.exe',
    ]
    expect(stalePreviousBuilds(names, 1)).toEqual([
      'win-unpacked-prev-100',
      'win-unpacked-prev-200',
    ])
  })

  it('keeps nothing when keep is 0 and all when there are fewer than keep', () => {
    const names = ['win-unpacked-prev-10', 'win-unpacked-prev-20']
    expect(stalePreviousBuilds(names, 0)).toEqual(names)
    expect(stalePreviousBuilds(names, 3)).toEqual([])
  })

  it('ignores malformed names and unsafe timestamps', () => {
    const names = [
      'win-unpacked-prev-abc',
      'win-unpacked-prev-',
      'win-unpacked-prev-9007199254740993',
      'other-prev-1',
    ]
    expect(stalePreviousBuilds(names, 1)).toEqual([])
  })

  it('rejects invalid keep', () => {
    expect(() => stalePreviousBuilds([], -1)).toThrow(TypeError)
    expect(() => stalePreviousBuilds([], 1.5)).toThrow(TypeError)
  })
})
