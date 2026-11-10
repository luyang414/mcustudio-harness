import { spawn } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import { isAbsolute, join, relative, resolve } from 'node:path'
import { assert, assertIncludes, report, step } from '../harness/assert.ts'
import { repoRoot } from '../harness/env.ts'
import { runtimeRoot } from '../harness/session.ts'

const root = join(runtimeRoot, 'work-m0-10')
const evidenceDir = join(repoRoot, 'poc/m0/m0-10/evidence')
mkdirSync(join(root, 'scripts'), { recursive: true })
mkdirSync(evidenceDir, { recursive: true })

writeFileSync(join(root, 'scripts/hello.js'), "console.log('hello from sandbox')\n", 'utf8')
writeFileSync(join(root, 'scripts/sleep.js'), 'setTimeout(() => {}, 30000)\n', 'utf8')
writeFileSync(join(root, 'scripts/flood.js'), "process.stdout.write('x'.repeat(200000))\n", 'utf8')

const ALLOWLIST = new Set(['node'])
const FORBIDDEN_FLAGS = ['-e', '--eval', '-p', '--print']
const OUTPUT_CAP = 4096
const TIMEOUT_MS = 1500

export interface ExecResult {
  code: number | null
  stdout: string
  stderr: string
  timedOut: boolean
  truncated: boolean
  durationMs: number
}

export interface ExecPolicy {
  enforceAllowlist: boolean
  enforcePathGuard: boolean
}

function validate(command: string, args: string[], policy: ExecPolicy): string | undefined {
  if (policy.enforceAllowlist && !ALLOWLIST.has(command)) return `command not in allowlist: ${command}`
  if (policy.enforcePathGuard) {
    for (const arg of args) {
      if (arg.includes('..')) return `path traversal rejected: ${arg}`
      if (/[;&|<>`$]/.test(arg)) return `shell metacharacter rejected: ${arg}`
      if (FORBIDDEN_FLAGS.includes(arg)) return `inline eval rejected: ${arg}`
      if (isAbsolute(arg)) {
        const rel = relative(resolve(root), resolve(arg))
        if (rel.startsWith('..') || isAbsolute(rel)) return `absolute path outside workspace rejected: ${arg}`
      }
    }
  }
  return undefined
}

export function runCommand(command: string, args: string[], policy: ExecPolicy = { enforceAllowlist: true, enforcePathGuard: true }): Promise<ExecResult> {
  return new Promise((done) => {
    const started = Date.now()
    const rejection = validate(command, args, policy)
    if (rejection) {
      done({ code: null, stdout: '', stderr: rejection, timedOut: false, truncated: false, durationMs: Date.now() - started })
      return
    }
    const child = spawn(command, args, {
      cwd: root,
      shell: false,
      env: {
        PATH: process.env.PATH ?? '',
        SystemRoot: process.env.SystemRoot ?? '',
        TEMP: join(root, '.tmp'),
        TMP: join(root, '.tmp'),
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    let stdout = ''
    let stderr = ''
    let truncated = false
    const collect = (chunk: Buffer, target: 'stdout' | 'stderr') => {
      const text = chunk.toString('utf8')
      if (target === 'stdout') {
        if (stdout.length < OUTPUT_CAP) stdout += text.slice(0, OUTPUT_CAP - stdout.length)
        else truncated = true
      } else if (stderr.length < OUTPUT_CAP) {
        stderr += text.slice(0, OUTPUT_CAP - stderr.length)
      }
    }
    child.stdout.on('data', (chunk: Buffer) => collect(chunk, 'stdout'))
    child.stderr.on('data', (chunk: Buffer) => collect(chunk, 'stderr'))

    const timer = setTimeout(() => {
      child.kill('SIGKILL')
      done({ code: null, stdout, stderr: `${stderr}\ntimeout after ${TIMEOUT_MS}ms`, timedOut: true, truncated, durationMs: Date.now() - started })
    }, TIMEOUT_MS)

    child.on('close', (code) => {
      clearTimeout(timer)
      done({ code, stdout, stderr, timedOut: false, truncated, durationMs: Date.now() - started })
    })
  })
}

const results: Array<Record<string, unknown>> = []

try {
  await step('allowed command runs inside workspace', async () => {
    const result = await runCommand('node', ['scripts/hello.js'])
    assert(result.code === 0, `exit ${result.code}: ${result.stderr}`)
    assertIncludes(result.stdout, 'hello from sandbox', 'stdout')
    results.push({ case: 'allowed', ...result })
  })

  const rejections: Array<[string, string, string[]]> = [
    ['non-allowlisted command', 'powershell', ['-NoProfile', '-Command', 'Get-ChildItem']],
    ['path traversal', 'node', ['../../evil.js']],
    ['absolute path outside workspace', 'node', [resolve(repoRoot, 'package.json')]],
    ['inline eval', 'node', ['-e', "console.log('pwn')"]],
    ['shell metacharacter', 'node', ['scripts/hello.js;calc']],
  ]

  for (const [name, command, args] of rejections) {
    await step(`reject: ${name}`, async () => {
      const result = await runCommand(command, args)
      assert(result.code === null, `command unexpectedly ran (exit ${result.code})`)
      assert(result.stderr.length > 0, 'no rejection reason')
      results.push({ case: name, ...result })
    })
  }

  await step('timeout kills the child', async () => {
    const result = await runCommand('node', ['scripts/sleep.js'], { enforceAllowlist: true, enforcePathGuard: false })
    assert(result.timedOut, 'timeout not detected')
    assert((result.stderr ?? '').includes('timeout after'), 'missing timeout marker')
    results.push({ case: 'timeout', ...result })
  })

  await step('output is capped', async () => {
    const result = await runCommand('node', ['scripts/flood.js'], { enforceAllowlist: true, enforcePathGuard: false })
    assert(result.stdout.length === OUTPUT_CAP, `stdout length ${result.stdout.length}`)
    assert(result.truncated, 'truncation not flagged')
    results.push({ case: 'output-cap', ...result })
  })

  await step('negative control: disabling the guard executes a non-allowlisted command', async () => {
    const result = await runCommand('powershell', ['-NoProfile', '-Command', 'Write-Output PWNED'], {
      enforceAllowlist: false,
      enforcePathGuard: false,
    })
    assert(result.code === 0, `expected control command to run, got ${result.code}: ${result.stderr}`)
    assertIncludes(result.stdout, 'PWNED', 'control stdout')
    results.push({ case: 'guard-disabled-control', ...result })
  })

  writeFileSync(join(evidenceDir, 'exec-matrix.json'), `${JSON.stringify(results, null, 2)}\n`, 'utf8')
  report(true)
} catch (error) {
  console.error(error)
  report(false)
}
