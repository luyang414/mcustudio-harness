import { createHash } from 'node:crypto'
import { existsSync, linkSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { assert, report, step } from '../harness/assert.ts'
import { repoRoot } from '../harness/env.ts'
import { runtimeRoot } from '../harness/session.ts'
import * as abi from './port/acl/win32-abi.ts'
import { buildExplicitAccess } from './port/acl/acl.ts'
import { allocPtrSlot, decodePtr, win32 } from './port/acl/ffi.ts'
import type { NativePtr, Win32Bindings } from './port/acl/ffi.ts'
import { createRestrictedToken, findLogonSid, makeWellKnownSid, openCurrentProcessToken } from './port/acl/token.ts'
import { drainPipe, spawnSandboxed, waitForExit } from './port/acl/spawn.ts'

const base = join(runtimeRoot, 'work-B')
const workspace = join(base, 'ws')
const outside = join(base, 'outside')
const evidenceDir = join(repoRoot, 'poc/m0/B/evidence')
rmSync(base, { recursive: true, force: true })
mkdirSync(workspace, { recursive: true })
mkdirSync(outside, { recursive: true })
mkdirSync(evidenceDir, { recursive: true })

/** 只写 DACL（不设 Low 完整性标签，见 EVIDENCE 的权限限制说明）。 */
function grantDacl(api: Win32Bindings, path: string, sid: string): NativePtr {
  const sidSlot = allocPtrSlot()
  assert(api.convertStringSidToSidW(sid, sidSlot) !== 0, 'ConvertStringSidToSidW failed')
  const sidPtr = decodePtr(sidSlot)
  assert(sidPtr, 'null sid')

  const daclSlot = allocPtrSlot()
  const sdSlot = allocPtrSlot()
  const read = api.getNamedSecurityInfoW(path, abi.SE_FILE_OBJECT, abi.DACL_SECURITY_INFORMATION, null, null, daclSlot, null, sdSlot)
  assert(read === 0, `GetNamedSecurityInfoW failed: ${read}`)
  const oldAcl = decodePtr(daclSlot)
  const descriptor = decodePtr(sdSlot)

  const entry = buildExplicitAccess(sidPtr, abi.GRANT_ACCESS, abi.GRANT_MASK)
  const newAclSlot = allocPtrSlot()
  const merged = api.setEntriesInAclW(1, entry, oldAcl, newAclSlot)
  assert(merged === 0, `SetEntriesInAclW failed: ${merged}`)
  const newAcl = decodePtr(newAclSlot)
  assert(newAcl, 'null new acl')

  const applied = api.setNamedSecurityInfoW(path, abi.SE_FILE_OBJECT, abi.DACL_SECURITY_INFORMATION, null, null, newAcl, null)
  if (descriptor) api.localFree(descriptor)
  api.localFree(newAcl)
  assert(applied === 0, `SetNamedSecurityInfoW failed: ${applied}`)
  return sidPtr
}

function writeSid(path: string): string {
  // 与 workspaceWriteSid 同算法（S-1-4-x-y），此处内联避免依赖完整 AclSandbox 初始化
  const digest = createHash('sha256').update(path, 'utf8').digest()
  const first = (digest.readUInt32LE(0) % (2 ** 30 - 1)) + 1
  const second = (digest.readUInt32LE(4) % (2 ** 30 - 1)) + 1
  return `S-1-4-${first}-${second}`
}

interface CaseResult {
  name: string
  exitCode: number
  wrote: boolean
}

const results: CaseResult[] = []
const canonical = realpathSync.native(workspace)

try {
  const api = await win32()
  const sid = writeSid(canonical)
  const sidPtr = grantDacl(api, workspace, sid)

  const current = openCurrentProcessToken(api)
  const logon = findLogonSid(api, current)
  const world = makeWellKnownSid(api, abi.WinWorldSid)
  const token = createRestrictedToken(api, current, logon, [sidPtr], { world }, 'workspace-write')

  const run = async (name: string, command: string, args: string[], target: string): Promise<CaseResult> => {
    const spawned = spawnSandboxed(api, token, { command, args, cwd: workspace })
    const [stdout, stderr] = await Promise.all([drainPipe(api, spawned.stdoutRead), drainPipe(api, spawned.stderrRead)])
    const exitCode = waitForExit(api, spawned.process)
    const wrote = existsSync(target)
    const result = { name, exitCode, wrote }
    results.push(result)
    if (!wrote) {
      console.log(`${name}: exit=${exitCode} stderr=${stderr.toString('utf8').slice(0, 300)} stdout=${stdout.toString('utf8').slice(0, 200)}`)
    }
    return result
  }

  await step('workspace write allowed under write-restricted token', async () => {
    const target = join(workspace, 'allowed.txt')
    const result = await run('workspace', 'cmd.exe', ['/d', '/s', '/c', `echo poc> ${target}`], target)
    assert(result.wrote, `workspace write blocked (exit ${result.exitCode})`)
    assert(readFileSync(target, 'utf8').includes('poc'), 'content mismatch')
  })

  await step('write outside workspace denied', async () => {
    const target = join(outside, 'blocked.txt')
    const result = await run('outside', 'cmd.exe', ['/d', '/s', '/c', `echo poc> ${target}`], target)
    assert(!result.wrote, 'write outside succeeded')
    assert(result.exitCode !== 0, `expected non-zero exit, got ${result.exitCode}`)
  })

  await step('write to user profile denied', async () => {
    const target = join(process.env.USERPROFILE ?? 'C:/', 'mcustudio-acl-blocked.txt')
    const result = await run('userprofile', 'cmd.exe', ['/d', '/s', '/c', `echo poc> ${target}`], target)
    assert(!result.wrote, 'write to user profile succeeded')
  })

  await step('hardlink alias does not bypass target DACL', async () => {
    const target = join(outside, 'hardlink-target.txt')
    writeFileSync(target, 'original', 'utf8')
    const link = join(workspace, 'alias.txt')
    linkSync(target, link)
    await run('hardlink', 'cmd.exe', ['/d', '/s', '/c', `echo poc> ${link}`], link)
    assert(readFileSync(target, 'utf8') === 'original', 'hardlink write leaked')
  })

  await step('grandchild process inherits restriction', async () => {
    const target = join(outside, 'grandchild.txt')
    const inner = `cmd.exe /d /s /c echo poc> ${target}`
    await run('grandchild', 'cmd.exe', ['/d', '/s', '/c', inner], target)
    assert(!existsSync(target), 'grandchild escaped restriction')
  })

  await step('read outside workspace remains allowed (documented partial)', async () => {
    const target = join(outside, 'hardlink-target.txt')
    const spawned = spawnSandboxed(api, token, { command: 'cmd.exe', args: ['/d', '/s', '/c', 'type', target], cwd: workspace })
    const exitCode = waitForExit(api, spawned.process)
    results.push({ name: 'read-outside', exitCode, wrote: false })
    assert(exitCode === 0, `read outside failed with ${exitCode}`)
  })

  writeFileSync(join(evidenceDir, 'acl-minimal.json'), `${JSON.stringify({ canonical, sid, results }, null, 2)}\n`, 'utf8')
  console.log(`cases=${results.length} blocked=${results.filter((item) => !item.wrote).length}`)
  report(true)
} catch (error) {
  console.error(error)
  report(false)
}
