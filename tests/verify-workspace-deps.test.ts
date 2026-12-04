import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { scanWorkspaceDeps } from '../scripts/verify-workspace-deps.js'

const script = fileURLToPath(new URL('../scripts/verify-workspace-deps.ts', import.meta.url))

describe('workspace dependency declarations', () => {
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
    root = mkdtempSync(join(tmpdir(), 'mcu-verify-workspace-deps-'))
    write('packages/common/package.json', JSON.stringify({
      name: '@agent-desktop/common-core',
      dependencies: { '@agent-desktop/protocol': 'workspace:*' },
      peerDependencies: { '@agent-desktop/peer': 'workspace:*' },
      optionalDependencies: { '@agent-desktop/optional': 'workspace:*' },
    }))
    write('apps/desktop/package.json', JSON.stringify({
      name: '@agent-desktop/desktop',
      dependencies: { '@agent-desktop/protocol': 'workspace:*' },
    }))
  })

  afterEach(() => {
    rmSync(root, { recursive: true, force: true })
  })

  it('reports undeclared imports in package subdirectories and the desktop renderer', () => {
    write('packages/common/src/feature/index.ts', "export type { Model } from '@agent-desktop/host/model'")
    write('apps/desktop/renderer/src/feature/View.tsx', [
      "import { data } from '@agent-desktop/catalog/query'",
      'export const view = <span>{data}</span>',
    ].join('\n'))

    const result = run()
    expect(result.status, result.report).toBe(1)
    const missing = [
      'apps/desktop: @agent-desktop/catalog imported by renderer/src/feature/View.tsx but not declared',
      'packages/common: @agent-desktop/host imported by src/feature/index.ts but not declared',
    ]
    expect(scanWorkspaceDeps(root)).toEqual(missing)
    for (const diagnostic of missing) expect(result.report).toContain(diagnostic)
  })

  it('accepts declared regular, peer and optional dependencies and self-imports', () => {
    write('packages/common/src/index.ts', [
      "import type { Frame } from '@agent-desktop/protocol/frames'",
      "import type { Peer } from '@agent-desktop/peer/types'",
      "const load = () => import('@agent-desktop/optional/feature')",
      "export { helper } from '@agent-desktop/common-core/helper'",
    ].join('\n'))
    write('apps/desktop/renderer/src/feature/View.tsx', [
      "import '@agent-desktop/protocol/setup'",
      'export const view = <span>Ready</span>',
    ].join('\n'))

    const result = run()
    expect(result.status, result.report).toBe(0)
  })

  it('checks module and declaration extensions with static TypeScript and CommonJS references', () => {
    const references = [
      ['entry.cts', "const tool = require('@agent-desktop/tools/runner')"],
      ['entry.mts', "const load = () => import('@agent-desktop/tools/runner')"],
      ['entry.d.ts', "type Tool = import('@agent-desktop/tools/runner').Tool"],
      ['entry.d.cts', "import Tool = require('@agent-desktop/tools/runner')"],
      ['entry.d.mts', "export type { Tool } from '@agent-desktop/tools/runner'"],
      ['startup.ts', "const executable = require.resolve('@agent-desktop/tools/runner')"],
    ] as const
    for (const [file, source] of references) write(`packages/common/src/feature/${file}`, source)

    const result = run()
    expect(result.status, result.report).toBe(1)
    for (const [file] of references) {
      expect(result.report).toContain(`@agent-desktop/tools imported by src/feature/${file} but not declared`)
    }
  })

  it('ignores comments, string content and computed module names', () => {
    write('packages/common/src/index.ts', [
      "// import { tool } from '@agent-desktop/comment'",
      `const text = "from '@agent-desktop/string'"`,
      'const load = (name: string) => import(`@agent-desktop/${name}`)',
    ].join('\n'))
    write('vendor/dsh-frontend/package.json', JSON.stringify({ name: 'dsh-frontend' }))
    write('vendor/dsh-frontend/src/index.ts', "import '@agent-desktop/outside-first-party-scope'")

    const result = run()
    expect(result.status, result.report).toBe(0)
  })
})
