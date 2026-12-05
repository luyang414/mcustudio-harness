import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'

const here = dirname(fileURLToPath(import.meta.url))
const repoRoot = resolve(here, '..')
const verifier = join(repoRoot, 'scripts', 'verify-docs.ts')
const tsxCli = createRequire(import.meta.url).resolve('tsx/cli')
const roots: string[] = []

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

function write(root: string, relative: string, text: string): void {
  const path = join(root, relative)
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, text, 'utf8')
}

function manifest(root: string, files: string[]): void {
  write(root, 'docs/public-manifest.json', JSON.stringify({ schemaVersion: '1.0', files }, null, 2) + '\n')
}

function budgets(root: string, files: Record<string, unknown> = {
  'AGENTS.md': { maxLines: 150 },
  'docs/AGENTS.md': { maxCharacters: 1000 },
  'docs/product.md': { maxCharacters: 1000 },
  'docs/engineering.md': { maxCharacters: 1000 },
}): void {
  write(root, 'scripts/doc-budgets.json', JSON.stringify({ schemaVersion: 1, measure: 'unicode-code-points', files }, null, 2) + '\n')
}

function fixture(): string {
  const root = mkdtempSync(join(tmpdir(), 'verify-docs-'))
  roots.push(root)
  write(root, 'README.md', '# README\n')
  write(root, 'AGENTS.md', '# AGENTS.md\n')
  write(root, 'docs/AGENTS.md', '# 文档标准\n')
  write(root, 'docs/product.md', '# 产品\n')
  write(root, 'docs/engineering.md', '# 工程\n')
  manifest(root, ['README.md', 'AGENTS.md', 'docs/AGENTS.md', 'docs/product.md', 'docs/engineering.md', 'docs/public-manifest.json'])
  budgets(root)
  return root
}

function run(root: string): string {
  const result = spawnSync(process.execPath, [tsxCli, verifier], { cwd: root, encoding: 'utf8' })
  return `${result.stdout ?? ''}${result.stderr ?? ''}`
}

function expectFailure(root: string, text: string): void {
  const output = run(root)
  expect(output).toContain('documentation verification failed')
  expect(output).toContain(text)
}

describe('verify-docs', () => {
  it('accepts a minimal valid fixture', () => {
    const root = fixture()
    expect(run(root)).toContain('documentation verification passed (6 public files)')
  })

  it('rejects a missing required document', () => {
    const root = fixture()
    manifest(root, ['README.md', 'AGENTS.md', 'docs/product.md', 'docs/engineering.md', 'docs/public-manifest.json'])
    expectFailure(root, 'docs/AGENTS.md: required public file is missing from public-manifest')
  })

  it('rejects a dead relative link', () => {
    const root = fixture()
    write(root, 'docs/AGENTS.md', '# 文档标准\n\n[missing](missing.md)\n')
    expectFailure(root, 'docs/AGENTS.md: broken relative link missing.md')
  })

  it.each([
    'docs/requirements/secret.md',
    '.cache/dsh-reference/snapshot/source/README.md',
    '.cache/dsh-dev/reload',
    'dist/dsh/apps/web/dist/index.html',
  ])('rejects the private path %s in the public manifest', (path) => {
    const root = fixture()
    write(root, path, '# secret\n')
    manifest(root, ['README.md', 'AGENTS.md', 'docs/AGENTS.md', 'docs/product.md', 'docs/engineering.md', 'docs/public-manifest.json', path])
    expectFailure(root, `${path}: private or non-canonical path must not be in public-manifest`)
  })

  it('rejects a document over its character budget', () => {
    const root = fixture()
    write(root, 'docs/AGENTS.md', '# 文档标准\n\n' + 'x'.repeat(1100) + '\n')
    const output = run(root)
    expect(output).toContain('documentation verification failed')
    expect(output).toContain('docs/AGENTS.md:')
    expect(output).toContain('exceeds 1000')
  })

  it('counts Chinese characters as Unicode code points', () => {
    const root = fixture()
    write(root, 'docs/AGENTS.md', '# 文档\n')
    budgets(root, {
      'AGENTS.md': { maxLines: 150 },
      'docs/AGENTS.md': { maxCharacters: 5 },
      'docs/product.md': { maxCharacters: 1000 },
      'docs/engineering.md': { maxCharacters: 1000 },
    })
    expect(run(root)).toContain('documentation verification passed (6 public files)')
  })

  it('rejects a research snapshot without the fixed page-top banner', () => {
    const root = fixture()
    write(root, 'docs/research/2026-11-15-body-only.md', '# 标题\n\n历史记录只出现在正文。\n')
    manifest(root, ['README.md', 'AGENTS.md', 'docs/AGENTS.md', 'docs/product.md', 'docs/engineering.md', 'docs/public-manifest.json', 'docs/research/2026-11-15-body-only.md'])
    expectFailure(root, 'docs/research/2026-11-15-body-only.md: research docs need the standard historical snapshot banner')
  })

  it('accepts a research snapshot that quotes an old rule under the standard banner', () => {
    const root = fixture()
    write(root, 'docs/research/2026-11-15-quote.md', '# 标题\n\n> 状态：历史快照，仅作历史参考，不构成当前需求或工程依据。\n\n当时旧规则继续有效，这是历史引用。\n')
    manifest(root, ['README.md', 'AGENTS.md', 'docs/AGENTS.md', 'docs/product.md', 'docs/engineering.md', 'docs/public-manifest.json', 'docs/research/2026-11-15-quote.md'])
    expect(run(root)).toContain('documentation verification passed (7 public files)')
  })

  it('rejects research documents nested under a date-like directory', () => {
    const root = fixture()
    write(root, 'docs/research/2026-11-15-dir/evil.md', '# 标题\n\n> 状态：历史快照，仅作历史参考，不构成当前需求或工程依据。\n')
    manifest(root, ['README.md', 'AGENTS.md', 'docs/AGENTS.md', 'docs/product.md', 'docs/engineering.md', 'docs/public-manifest.json', 'docs/research/2026-11-15-dir/evil.md'])
    expectFailure(root, 'docs/research/2026-11-15-dir/evil.md: research docs must be directly under docs/research')
  })

  it('rejects an empty budget entry', () => {
    const root = fixture()
    budgets(root, {
      'AGENTS.md': { maxLines: 150 },
      'docs/AGENTS.md': {},
      'docs/product.md': { maxCharacters: 1000 },
      'docs/engineering.md': { maxCharacters: 1000 },
    })
    expectFailure(root, 'scripts/doc-budgets.json: docs/AGENTS.md: budget must set a positive maxCharacters or maxLines')
  })

  it('rejects duplicate public manifest entries', () => {
    const root = fixture()
    manifest(root, ['README.md', 'AGENTS.md', 'docs/AGENTS.md', 'docs/product.md', 'docs/engineering.md', 'docs/public-manifest.json', 'README.md'])
    expectFailure(root, 'duplicate public files')
  })
})
