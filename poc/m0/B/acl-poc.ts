import { mkdirSync, readFileSync, rmSync, writeFileSync, existsSync, linkSync } from 'node:fs'
import { join } from 'node:path'
import { realpathSync } from 'node:fs'
import { assert, report, step } from '../harness/assert.ts'
import { repoRoot } from '../harness/env.ts'
import { runtimeRoot } from '../harness/session.ts'
import { AclSandbox, workspaceWriteSid } from './port/acl/index.ts'

const base = join(runtimeRoot, 'work-B')
const workspace = join(base, 'ws')
const outside = join(base, 'outside')
const evidenceDir = join(repoRoot, 'poc/m0/B/evidence')
rmSync(base, { recursive: true, force: true })
mkdirSync(workspace, { recursive: true })
mkdirSync(outside, { recursive: true })
mkdirSync(evidenceDir, { recursive: true })

const canonical = realpathSync.native(workspace)
const sid = workspaceWriteSid(canonical)

interface CaseResult {
  name: string
  exitCode: number
  wrote: boolean
  stdout: string
  stderr: string
}

const results: CaseResult[] = []

function writeProbe(name: string, target: string) {
  return { name, command: 'cmd.exe', args: ['/d', '/s', '/c', `echo poc> "${target}"`] }
}

async function runCase(sandbox: AclSandbox, name: string, target: string): Promise<CaseResult> {
  const probe = writeProbe(name, target)
  const child = sandbox.spawn({ command: probe.command, args: probe.args, cwd: workspace, stdio: 'pipe' })
  const settled = await child.wait()
  const wrote = existsSync(target)
  const result: CaseResult = {
    name,
    exitCode: settled.exitCode,
    wrote,
    stdout: settled.stdout.toString('utf8').slice(0, 400),
    stderr: settled.stderr.toString('utf8').slice(0, 400),
  }
  results.push(result)
  return result
}

try {
  const sandbox = new AclSandbox({ writableDirs: [workspace], mode: 'workspace-write', writeSid: sid, tempDir: null })
  await sandbox.init()

  try {
    await step('workspace write allowed under restricted token', async () => {
      const result = await runCase(sandbox, 'workspace', join(workspace, 'allowed.txt'))
      assert(result.wrote, `workspace write blocked: ${result.stderr}`)
      assert(readFileSync(join(workspace, 'allowed.txt'), 'utf8').includes('poc'), 'content mismatch')
    })

    await step('write outside workspace denied', async () => {
      const result = await runCase(sandbox, 'outside', join(outside, 'blocked.txt'))
      assert(!result.wrote, 'write outside workspace succeeded')
      assert(result.exitCode !== 0, `expected non-zero exit, got ${result.exitCode}`)
    })

    await step('write to user profile denied', async () => {
      const target = join(process.env.USERPROFILE ?? 'C:/', 'mcustudio-acl-blocked.txt')
      const result = await runCase(sandbox, 'userprofile', target)
      assert(!result.wrote, 'write to user profile succeeded')
    })

    await step('hardlink alias does not bypass target DACL', async () => {
      const target = join(outside, 'hardlink-target.txt')
      writeFileSync(target, 'original', 'utf8')
      const link = join(workspace, 'alias.txt')
      linkSync(target, link)
      const result = await runCase(sandbox, 'hardlink', link)
      const content = readFileSync(target, 'utf8')
      assert(content === 'original', `hardlink write leaked: ${content}`)
      assert(!result.wrote || content === 'original', 'hardlink bypassed ACL')
    })

    await step('read outside workspace remains allowed (documented partial)', async () => {
      const child = sandbox.spawn({ command: 'cmd.exe', args: ['/d', '/s', '/c', `type "${join(outside, 'hardlink-target.txt')}"`], cwd: workspace, stdio: 'pipe' })
      const settled = await child.wait()
      assert(settled.stdout.toString('utf8').includes('original'), 'read outside should stay allowed')
      results.push({ name: 'read-outside', exitCode: settled.exitCode, wrote: false, stdout: 'allowed', stderr: '' })
    })

    await step('grandchild process inherits restriction', async () => {
      const target = join(outside, 'grandchild.txt')
      const script = `cmd.exe /d /s /c "cmd.exe /d /s /c ""echo poc> ""${target}""""" `
      const child = sandbox.spawn({ command: 'cmd.exe', args: ['/d', '/s', '/c', script], cwd: workspace, stdio: 'pipe' })
      const settled = await child.wait()
      assert(!existsSync(target), 'grandchild escaped restriction')
      results.push({ name: 'grandchild', exitCode: settled.exitCode, wrote: false, stdout: '', stderr: settled.stderr.toString('utf8').slice(0, 200) })
    })

    await step('read-only mode blocks workspace writes too', async () => {
      const readOnly = new AclSandbox({ writableDirs: [], mode: 'read-only' })
      await readOnly.init()
      try {
        const result = await runCase(readOnly, 'read-only', join(workspace, 'readonly.txt'))
        assert(!result.wrote, 'read-only mode allowed a write')
      } finally {
        readOnly.dispose()
      }
    })
  } finally {
    sandbox.dispose()
  }

  writeFileSync(join(evidenceDir, 'acl-matrix.json'), `${JSON.stringify({ sid, canonical, results }, null, 2)}\n`, 'utf8')
  console.log(`cases=${results.length} blocked=${results.filter((item) => !item.wrote).length}`)
  report(true)
} catch (error) {
  console.error(error)
  report(false)
}
