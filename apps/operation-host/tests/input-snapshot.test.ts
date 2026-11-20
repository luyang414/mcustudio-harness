import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { afterEach, describe, expect, it } from 'vitest'
import { diffInputSnapshots, discoverLinkerScript, takeInputSnapshot } from '../src/input-snapshot.ts'

const roots: string[] = []

function project(): string {
  const root = mkdtempSync(join(tmpdir(), 'mcu-input-'))
  roots.push(root)
  return root
}

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 })
})

describe('input snapshot', () => {
  it('fingerprints files and stays stable across identical scans', () => {
    const root = project()
    mkdirSync(join(root, 'Src'))
    writeFileSync(join(root, 'Src', 'main.c'), 'int main(void) { return 0; }\n')
    const first = takeInputSnapshot([root], '2026-11-19T07:00:00Z')
    const second = takeInputSnapshot([root], '2026-11-19T07:00:01Z')
    expect(first.files).toHaveLength(1)
    expect(first.digest).toBe(second.digest)
    expect(first.gaps).toEqual([])
  })

  it('changes the digest when a file changes', () => {
    const root = project()
    writeFileSync(join(root, 'main.c'), 'one')
    const first = takeInputSnapshot([root], '2026-11-19T07:00:00Z')
    writeFileSync(join(root, 'main.c'), 'two')
    const second = takeInputSnapshot([root], '2026-11-19T07:00:01Z')
    expect(first.digest).not.toBe(second.digest)
  })

  it('excludes the operation archive from the input set', () => {
    const root = project()
    const archive = join(root, '.mcu-desktop', 'mcu', 'builds', 'op-1', 'output')
    mkdirSync(archive, { recursive: true })
    writeFileSync(join(archive, 'firmware.hex'), ':00000001FF\n')
    writeFileSync(join(root, 'main.c'), 'int main(void) { return 0; }\n')
    const snapshot = takeInputSnapshot([root], '2026-11-19T07:00:00Z')
    expect(snapshot.files.map(file => file.relativePath)).toEqual(['main.c'])
    // `.mcu-desktop` 自身也不进入目录清单：否则归档写入会被当成输入变化。
    expect(snapshot.directories.map(directory => directory.relativePath)).not.toContain('.mcu-desktop')
  })

  it('excludes only the given barrier directory, not similarly named inputs', () => {
    const root = project()
    writeFileSync(join(root, '.mcu-barrier-local.mk'), 'all:\n')
    writeFileSync(join(root, '.mcu-barrier-abc123.txt'), 'sibling\n')
    const barrier = join(root, '.mcu-barrier-abc123')
    mkdirSync(barrier)
    writeFileSync(join(barrier, 'token'), 'x')
    const snapshot = takeInputSnapshot([root], '2026-11-19T07:00:00Z', { excludedPrefixes: [barrier] })
    // 同前缀的兄弟文件不是屏障目录的后代，必须留在输入清单里。
    expect(snapshot.files.map(file => file.relativePath)).toEqual(
      expect.arrayContaining(['.mcu-barrier-local.mk', '.mcu-barrier-abc123.txt']),
    )
    expect(snapshot.files.some(file => file.relativePath.includes('barrier-abc123/'))).toBe(false)
    expect(snapshot.directories.some(entry => entry.relativePath.includes('barrier-abc123'))).toBe(false)
  })

  it('reports a directory change when a filesystem entry appears and disappears', async () => {
    const root = project()
    writeFileSync(join(root, 'main.c'), 'int main(void) { return 0; }\n')
    const before = takeInputSnapshot([root], '2026-11-19T07:00:00Z')
    await delay(10)
    const transient = join(root, 'transient.tmp')
    writeFileSync(transient, 'temporary\n')
    rmSync(transient)
    const after = takeInputSnapshot([root], '2026-11-19T07:00:01Z')
    // 摘要与现存文件时间戳都不变，只有根目录的元数据能证明曾有文件出现又消失。
    expect(after.digest).toBe(before.digest)
    const diff = diffInputSnapshots(before, after)
    expect(diff.directoriesChanged).toContain('.')
    expect(diff.restored).toEqual([])
  })

  it('reports an empty input set as a gap instead of passing', () => {
    const root = project()
    const snapshot = takeInputSnapshot([root], '2026-11-19T07:00:00Z')
    expect(snapshot.gaps).toContain('empty-input-set')
  })

  it('counts a file once when monitored roots overlap', () => {
    const root = project()
    const nested = join(root, 'EIDE')
    mkdirSync(nested, { recursive: true })
    writeFileSync(join(root, 'py32f072xb.ld'), 'MEMORY {}\n')
    writeFileSync(join(nested, 'other.c'), 'int main(void) { return 0; }\n')
    // 外部 SDK 根包含工程根时，同一文件不能被枚举两次，否则链接脚本会被判成多个。
    const snapshot = takeInputSnapshot([root, root], '2026-11-19T07:00:00Z')
    expect(snapshot.files).toHaveLength(2)
    expect(discoverLinkerScript(snapshot)).toMatchObject({ script: 'py32f072xb.ld' })
  })

  it('discovers a unique linker script and refuses to guess between several', () => {
    const root = project()
    mkdirSync(join(root, 'EIDE'), { recursive: true })
    writeFileSync(join(root, 'EIDE', 'STM32F072.ld'), 'MEMORY {}\n')
    const snapshot = takeInputSnapshot([root], '2026-11-19T07:00:00Z')
    expect(discoverLinkerScript(snapshot)).toMatchObject({ script: 'EIDE/STM32F072.ld' })
    writeFileSync(join(root, 'EIDE', 'other.ld'), 'MEMORY {}\n')
    const ambiguous = takeInputSnapshot([root], '2026-11-19T07:00:00Z')
    expect(discoverLinkerScript(ambiguous)).toBeUndefined()
  })
})
