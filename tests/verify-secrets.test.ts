import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'

const here = dirname(fileURLToPath(import.meta.url))
const repoRoot = resolve(here, '..')
const verifier = join(repoRoot, 'scripts', 'verify-secrets.ts')
const tsxCli = createRequire(import.meta.url).resolve('tsx/cli')
const roots: string[] = []
const fakeGithubToken = ['ghp', '1234567890abcdefghijklmnopqrstuvwxyz'].join('_')

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

function temp(prefix: string): string {
  const root = mkdtempSync(join(tmpdir(), prefix))
  roots.push(root)
  return root
}

function gitRepo(): string {
  const root = temp('verify-secrets-')
  const result = spawnSync('git', ['init'], { cwd: root, encoding: 'utf8' })
  expect(result.status).toBe(0)
  return root
}

function run(cwd: string, args: readonly string[] = []): { status: number | null; output: string } {
  const result = spawnSync(process.execPath, [tsxCli, verifier, ...args], { cwd, encoding: 'utf8' })
  return { status: result.status, output: `${result.stdout ?? ''}${result.stderr ?? ''}` }
}

describe('verify-secrets', () => {
  it('scans an explicit directory recursively and reports a secret', () => {
    const repo = gitRepo()
    const extra = temp('verify-secrets-extra-')
    const nested = join(extra, 'nested')
    mkdirSync(nested, { recursive: true })
    writeFileSync(join(nested, 'transcript.jsonl'), `token = "${fakeGithubToken}"\n`, 'utf8')
    const result = run(repo, ['--paths', extra])
    expect(result.status).toBe(1)
    expect(result.output).toContain('GITHUB_TOKEN')
    expect(result.output).toContain('transcript.jsonl')
  })

  it('keeps the default tracked-file scan when no paths are given', () => {
    const repo = gitRepo()
    writeFileSync(join(repo, 'README.md'), 'clean\n', 'utf8')
    const result = run(repo)
    expect(result.status).toBe(0)
    expect(result.output).toContain('secret scan passed (1 working-tree files)')
  })

  it('accepts an explicit clean directory and rejects a missing path', () => {
    const repo = gitRepo()
    const extra = temp('verify-secrets-clean-')
    mkdirSync(join(extra, 'nested'), { recursive: true })
    writeFileSync(join(extra, 'nested', 'report.json'), JSON.stringify({ ok: true }), 'utf8')
    expect(run(repo, ['--paths', extra]).status).toBe(0)
    const missing = run(repo, ['--paths', join(extra, 'missing')])
    expect(missing.status).not.toBe(0)
    expect(missing.output).toContain('secret scan path does not exist')
  })
})
