import { spawnSync } from 'node:child_process'
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { loadHostExportPaths } from '../scripts/verify-boundaries.js'

const script = fileURLToPath(new URL('../scripts/verify-boundaries.ts', import.meta.url))
const repoRoot = fileURLToPath(new URL('../', import.meta.url))
const baseline = '.dependency-cruiser-known-violations.json'
const hostManifest = 'apps/agent-host/package.json'
const filesImport = "import { stat } from '@agent-desktop/desktop-host/workspace-files'; export { stat }"
const processImport = "import { launch } from '@agent-desktop/desktop-host/process'; export { launch }"
const processResolve = "export const hostEntry = require.resolve(\n  '@agent-desktop/desktop-host/process',\n)"

describe('workspace dependency boundary checker', () => {
  let root: string

  function write(path: string, source: string): void {
    const file = join(root, path)
    mkdirSync(dirname(file), { recursive: true })
    writeFileSync(file, source)
  }

  function run() {
    const result = spawnSync(process.execPath, ['--import', import.meta.resolve('tsx'), script], {
      cwd: root,
      encoding: 'utf8',
    })
    if (result.error !== undefined) throw result.error
    return { status: result.status, report: result.stdout + result.stderr }
  }

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'mcu-verify-boundaries-'))
    copyFileSync(new URL('../.dependency-cruiser.cjs', import.meta.url), join(root, '.dependency-cruiser.cjs'))
    write('tsconfig.base.json', JSON.stringify({ compilerOptions: { paths: { '@fixture/host': ['./apps/agent-host/src/file-operations.ts'] } } }))
    write(hostManifest, JSON.stringify({
      name: '@agent-desktop/desktop-host',
      exports: {
        './workspace-files': { import: './lib/file-operations.js' },
        './process': { import: './lib/process.js' },
      },
    }))
    write('apps/agent-host/src/file-operations.ts', 'export const stat = true')
    write('apps/agent-host/src/process.ts', 'export const launch = true')
    write('apps/desktop/src/main.ts', processResolve)
    write('packages/common/src/index.ts', 'export const local = true')
  })

  afterEach(() => {
    rmSync(root, { recursive: true, force: true })
  })

  it('maps the real Host public entry points to their source files', () => {
    const paths = loadHostExportPaths(repoRoot)
    expect(paths).toMatchObject({
      '@agent-desktop/desktop-host/session-catalog': ['./apps/agent-host/src/coding-session-catalog.ts'],
      '@agent-desktop/desktop-host/knowledge': ['./apps/agent-host/src/knowledge/index.ts'],
      '@agent-desktop/desktop-host/coding-session-queries': ['./apps/agent-host/src/coding-session-queries.ts'],
      '@agent-desktop/desktop-host/project-hooks': ['./apps/agent-host/src/project-hooks.ts'],
      '@agent-desktop/desktop-host/process': ['./apps/agent-host/src/process.ts'],
    })
    expect(paths['@agent-desktop/desktop-host/workspace-files']).toBeUndefined()
  })

  it('resolves a public Host alias to the source file named by its export', () => {
    write('apps/desktop/src/main.ts', `${processResolve}\n${filesImport}`)

    const result = run()

    expect(result.status, result.report).toBe(1)
    expect(result.report).toContain('desktop-main-no-host-business-imports')
    expect(result.report).toContain('apps/agent-host/src/file-operations.ts')
  })

  it('allows an existing source pair and rejects a new importer of the same target', () => {
    write('apps/desktop/src/main.ts', `${processResolve}\n${filesImport}`)
    write(baseline, JSON.stringify([{
      type: 'dependency',
      from: 'apps/desktop/src/main.ts',
      to: 'apps/agent-host/src/file-operations.ts',
      unresolvedTo: '@agent-desktop/desktop-host/workspace-files',
      dependencyTypes: ['aliased', 'aliased-tsconfig', 'aliased-tsconfig-paths', 'local', 'import'],
      rule: { name: 'desktop-main-no-host-business-imports', severity: 'error' },
    }]))

    const allowed = run()
    expect(allowed.status, allowed.report).toBe(0)

    write('apps/desktop/src/another.ts', filesImport)
    const denied = run()
    expect(denied.status, denied.report).toBe(1)
    expect(denied.report).toMatch(/error desktop-main-no-host-business-imports: apps\/desktop\/src\/another\.ts/u)

    rmSync(join(root, 'apps/desktop/src/another.ts'))
    write('apps/desktop/src/main.ts', processResolve)
    const stale = run()
    expect(stale.status, stale.report).toBe(1)
    expect(stale.report).toContain('1 stale known violations')

    write(baseline, '[]')
    write('apps/desktop/src/main.ts', `${processResolve}\n${filesImport}`)
    const removed = run()
    expect(removed.status, removed.report).toBe(1)
    expect(removed.report).toMatch(/error desktop-main-no-host-business-imports: apps\/desktop\/src\/main\.ts/u)
  })

  it.each([
    ['static import', processImport],
    ['require', "export const host = require('@agent-desktop/desktop-host/process')"],
    ['dynamic import', "export const host = import('@agent-desktop/desktop-host/process')"],
  ])('rejects loading the Host process from Main with %s', (_syntax, loadProcess) => {
    write('apps/desktop/src/main.ts', `${processResolve}\n${loadProcess}`)
    const denied = run()
    expect(denied.status, denied.report).toBe(1)
    expect(denied.report).toContain('desktop-no-load-host-process')
  })

  it('requires a Host process resolution in Main', () => {
    write('apps/desktop/src/main.ts', `// ${processResolve.replaceAll('\n', ' ')}`)
    const result = run()
    expect(result.status, result.report).toBe(1)
    expect(result.report).toContain('apps/desktop/src/main.ts')
    expect(result.report).toContain('require.resolve')
  })

  it('allows require.resolve of the Host process from Main and rejects it from a nested worker', () => {
    write('apps/desktop/src/main.ts', processResolve)
    write('apps/desktop/src/worker.ts', `// ${processResolve.replaceAll('\n', ' ')}`)
    const allowed = run()
    expect(allowed.status, allowed.report).toBe(0)

    write('apps/desktop/src/workers/worker.cts', processResolve)
    const denied = run()
    expect(denied.status, denied.report).toBe(1)
    expect(denied.report).toContain('apps/desktop/src/workers/worker.cts')
    expect(denied.report).toContain('require.resolve')
  })

  it('rejects the real startup expression if its process export is missing', () => {
    write('apps/desktop/src/main.ts', processResolve)
    write(hostManifest, JSON.stringify({ name: '@agent-desktop/desktop-host', exports: {} }))

    const result = run()
    expect(result.status, result.report).toBe(1)
    expect(result.report).toContain('@agent-desktop/desktop-host/process')
    expect(result.report).toContain('process.ts')
  })

  it('rejects a Host subpath after it is removed from exports', () => {
    write('apps/desktop/src/main.ts', `${processResolve}\n${filesImport}`)
    write(hostManifest, JSON.stringify({
      name: '@agent-desktop/desktop-host',
      exports: { './process': { import: './lib/process.js' } },
    }))

    const result = run()

    expect(result.status, result.report).toBe(1)
    expect(result.report).toContain('desktop-host-imports-resolve')
    expect(result.report).toContain('@agent-desktop/desktop-host/workspace-files')
  })

  it('ignores an obsolete Host import in previously compiled desktop output', () => {
    write('apps/desktop/lib/main.js', filesImport)
    write(hostManifest, JSON.stringify({
      name: '@agent-desktop/desktop-host',
      exports: { './process': { import: './lib/process.js' } },
    }))

    const result = run()

    expect(result.status, result.report).toBe(0)
  })

  it('rejects packages importing app code', () => {
    write('packages/common/src/index.ts', "export { stat } from '@fixture/host'")

    const result = run()

    expect(result.status, result.report).toBe(1)
    expect(result.report).toContain('packages-no-app-imports')
  })

  it.each([
    '../../agent-host/src/index.js',
    '@agent-desktop/agent-host/unexported',
  ])('rejects workspace-fs importing agent-host through %s', (specifier) => {
    write('packages/agent-host/src/index.ts', 'export const stat = true')
    write('packages/workspace-fs/src/index.ts', `export { stat } from '${specifier}'`)

    const result = run()

    expect(result.status, result.report).toBe(1)
    expect(result.report).toContain('workspace-fs-no-agent-host')
  })

  it('allows a type reference to Coding and rejects a reverse runtime dependency from knowledge', () => {
    const protocol = 'packages/desktop-protocol/src'
    write(`${protocol}/coding.ts`, [
      "import { knowledge } from './coding-knowledge.js'",
      'export interface CodingContext { sessionId: string }',
      'export const coding = () => knowledge()',
    ].join('\n'))
    write(`${protocol}/coding-knowledge.ts`, [
      "import type { CodingContext } from './coding.js'",
      "export const knowledge = (): CodingContext => ({ sessionId: 'session' })",
    ].join('\n'))
    const allowed = run()
    expect(allowed.status, allowed.report).toBe(0)

    write(`${protocol}/coding-knowledge.ts`, [
      "import type { CodingContext } from './coding.js'",
      "import { coding } from './coding.js'",
      'export const knowledge = (): CodingContext => coding()',
    ].join('\n'))
    const denied = run()
    expect(denied.status, denied.report).toBe(1)
    expect(denied.report).toContain('coding-knowledge-no-coding-runtime')
  })
})
