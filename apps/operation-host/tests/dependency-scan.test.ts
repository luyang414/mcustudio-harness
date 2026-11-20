import { describe, expect, it } from 'vitest'
import { parseDependencyFile, classifyDependencyCoverage, isFresh } from '../src/dependency-scan.ts'

describe('dependency file parsing', () => {
  it('keeps Windows path separators', () => {
    expect(parseDependencyFile('main.o: D:\\work\\proj\\Src\\main.c\n')).toEqual(['D:\\work\\proj\\Src\\main.c'])
  })

  it('joins continuation lines and unescapes spaces', () => {
    const text = 'main.o: D:\\work\\Src\\main.c \\\n D:\\work\\Src\\my\\ file.c D:\\work\\inc\\a.h\n'
    expect(parseDependencyFile(text)).toEqual(['D:\\work\\Src\\main.c', 'D:\\work\\Src\\my file.c', 'D:\\work\\inc\\a.h'])
  })

  it('does not treat a drive-letter colon as the rule separator', () => {
    const text = 'D:/work/build/output/main.o: ../Src/main.c ../Inc/main.h\n'
    expect(parseDependencyFile(text)).toEqual(['../Src/main.c', '../Inc/main.h'])
  })

  it('ignores the target list before the separator', () => {
    expect(parseDependencyFile('a.o b.o: c.c d.h\n')).toEqual(['c.c', 'd.h'])
  })
})

describe('dependency coverage', () => {
  it('reports a gap when there are no dependency files', () => {
    expect(classifyDependencyCoverage([], ['C:\\proj'])).toMatchObject({ gap: 'no-dependency-files', dependencies: 0 })
  })

  it('accepts dependencies inside the monitored roots', async () => {
    const { mkdtempSync, writeFileSync, rmSync } = await import('node:fs')
    const { tmpdir } = await import('node:os')
    const { join } = await import('node:path')
    const root = mkdtempSync(join(tmpdir(), 'mcu-deps-'))
    try {
      const depFile = join(root, 'main.d')
      writeFileSync(depFile, `main.o: ${join(root, 'Src', 'main.c')}\n`)
      const coverage = classifyDependencyCoverage([depFile], [root])
      expect(coverage).toMatchObject({ gap: null, dependencies: 1, uncovered: [] })
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('resolves relative dependencies against the build cwd', async () => {
    const { mkdtempSync, mkdirSync, writeFileSync, rmSync } = await import('node:fs')
    const { tmpdir } = await import('node:os')
    const { join } = await import('node:path')
    const root = mkdtempSync(join(tmpdir(), 'mcu-deps-rel-'))
    try {
      const buildDir = join(root, 'EIDE')
      mkdirSync(join(root, 'Src'), { recursive: true })
      mkdirSync(buildDir, { recursive: true })
      writeFileSync(join(root, 'Src', 'main.c'), 'int main(void) { return 0; }\n')
      const depFile = join(buildDir, 'main.d')
      writeFileSync(depFile, 'main.o: ../Src/main.c\n')
      // 宿主 cwd 与构建 cwd 不同：必须按构建 cwd 解析。
      const coverage = classifyDependencyCoverage([depFile], [root], undefined, buildDir)
      expect(coverage).toMatchObject({ gap: null, dependencies: 1, uncovered: [] })
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('flags a dependency outside every monitored root', async () => {
    const { mkdtempSync, writeFileSync, rmSync } = await import('node:fs')
    const { tmpdir } = await import('node:os')
    const { join } = await import('node:path')
    const root = mkdtempSync(join(tmpdir(), 'mcu-deps-'))
    const outside = mkdtempSync(join(tmpdir(), 'mcu-deps-outside-'))
    try {
      const depFile = join(root, 'main.d')
      writeFileSync(depFile, `main.o: ${join(outside, 'header.h')}\n`)
      const coverage = classifyDependencyCoverage([depFile], [root])
      expect(coverage.gap).toBe('dependency-outside-roots')
      expect(coverage.uncovered).toHaveLength(1)
    } finally {
      rmSync(root, { recursive: true, force: true })
      rmSync(outside, { recursive: true, force: true })
    }
  })
})

describe('artifact freshness', () => {
  it('requires the artifact to be newer than the build start, with a small clock slack', () => {
    expect(isFresh(1_000, 1_000)).toBe(true)
    expect(isFresh(999, 1_000)).toBe(true)
    expect(isFresh(500, 1_000, 0)).toBe(false)
  })
})
