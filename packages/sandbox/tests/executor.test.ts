import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { filePrecondition, ProposalStore } from '@agent-desktop/proposal-store'
import type { Proposal } from '@agent-desktop/proposal-store'
import { CommandDeniedError, CommandExecutor, ExecutorError, FileExecutor } from '../src/index.ts'

const roots: string[] = []

function temp(prefix: string): string {
  const root = mkdtempSync(join(tmpdir(), prefix))
  roots.push(root)
  return root
}

afterEach(() => {
  for (const root of roots.splice(0)) {
    try {
      rmSync(root, { recursive: true, force: true })
    } catch {
      // 宿主沙箱可能拦截删除
    }
  }
})

const DIFF = '--- a/src/main.c\n+++ b/src/main.c\n@@ -1,2 +1,2 @@\n void main(void) {\n-  delay(100);\n+  delay_ms(100);\n'

describe('CommandExecutor policy output', () => {
  it('streams before exit and marks capped stderr as truncated', async () => {
    const workspace = temp('mcu-policy-stream-')
    writeFileSync(join(workspace, 'stream.cjs'), "const fs = require('node:fs'); console.error('diagnostic-over-limit'); const timer = setInterval(() => { if (fs.existsSync('release.txt')) { clearInterval(timer); console.log('done') } }, 20)\n")
    const command = new CommandExecutor(workspace, { allowlist: ['node'], outputCapBytes: 8, capability: { available: false, platform: process.platform, ffi: false, reason: 'test policy fallback' } })
    const updates: Array<{ stdout: string; stderr: string; truncated: boolean }> = []
    const abort = new AbortController()
    let settled = false
    const running = command.run('node', ['stream.cjs'], abort.signal, { onOutput: output => { updates.push(output) } }).finally(() => { settled = true })
    try {
      await expect.poll(() => updates.at(-1)).toMatchObject({ stderr: 'diagnost', truncated: true })
      expect(settled).toBe(false)
      writeFileSync(join(workspace, 'release.txt'), 'continue')
      expect(await running).toMatchObject({ exitCode: 0, stdout: 'done\n', stderr: 'diagnost', truncated: true })
    } finally { abort.abort(); await running.catch(() => undefined); command.dispose() }
  })
})

function makeProposal(workspace: string): Proposal {
  mkdirSync(join(workspace, 'src'), { recursive: true })
  const store = ProposalStore.open(temp('mcu-prop-'))
  return store.create({
    sessionId: 's1',
    toolName: 'apply_edit',
    diff: DIFF,
    precondition: filePrecondition(workspace, [join(workspace, 'src/main.c')]),
    expiresAt: new Date(Date.now() + 60_000).toISOString(),
  })
}

describe.runIf(process.platform === 'win32')('当前用户权限命令的 Job 进程树', () => {
  it.each(['abort', 'timeout', 'exit'] as const)('%s 清理独立孙进程，禁止迟到写盘', async ending => {
    const workspace = temp('mcu-unrestricted-tree-')
    writeFileSync(join(workspace, 'child.cjs'), "const fs = require('node:fs'); fs.writeFileSync('ready.txt','ready'); setTimeout(() => fs.writeFileSync('late.txt','bad'), 1600)\n")
    writeFileSync(join(workspace, 'parent.cjs'), `const { spawn } = require('node:child_process'); const fs = require('node:fs'); const child = spawn(process.execPath, ['child.cjs'], {detached:true,stdio:'ignore'}); child.unref(); const timer = setInterval(() => { if(fs.existsSync('ready.txt')) { clearInterval(timer); console.log('child-ready'); ${ending === 'exit' ? 'process.exit(0)' : 'setInterval(() => {}, 1000)'} } }, 10); child.on('error', error => {console.error(error); process.exit(1)})\n`)
    const executor = new CommandExecutor(workspace, { allowlist: ['node'], timeoutMs: ending === 'timeout' ? 700 : 5000, allowUnrestricted: true, dangerApproval: { authorize: () => 'approved' } })
    const controller = new AbortController()
    let output = ''
    const running = executor.run('node', ['parent.cjs'], controller.signal, { mode: 'danger-full-access', onOutput: update => { output = update.stdout } })
    // Attach the rejection handler before triggering cancellation.
    const settled = running.then(result => ({ result }), error => ({ error }))
    try {
      await expect.poll(() => output).toContain('child-ready')
      if (ending === 'abort') controller.abort()
      const outcome = await settled
      if (ending === 'abort') expect(outcome).toMatchObject({ error: { name: 'CommandAbortedError' } })
      else expect(outcome).toMatchObject({ result: { timedOut: ending === 'timeout', exitCode: ending === 'timeout' ? null : 0 } })
      await new Promise(done => setTimeout(done, 1800))
      expect(existsSync(join(workspace, 'late.txt'))).toBe(false)
    } finally { controller.abort(); await settled; executor.dispose() }
  })
})

describe('FileExecutor: 受控写盘', () => {
  it('应用 diff 并原子替换，不残留临时文件', () => {
    const workspace = temp('mcu-ws-')
    mkdirSync(join(workspace, 'src'), { recursive: true })
    writeFileSync(join(workspace, 'src/main.c'), 'void main(void) {\n  delay(100);\n}\n', 'utf8')
    const proposal = makeProposal(workspace)
    const result = new FileExecutor(workspace).execute(proposal)
    expect(result.path).toBe('src/main.c')
    expect(readFileSync(join(workspace, 'src/main.c'), 'utf8')).toContain('delay_ms(100)')
    expect(existsSync(join(workspace, 'src/main.c.mcu-tmp'))).toBe(false)
  })

  it('取消/终态变化发生在提交点前：不写盘且清理临时文件', () => {
    const workspace = temp('mcu-ws-')
    const file = join(workspace, 'src/main.c')
    mkdirSync(join(workspace, 'src'), { recursive: true })
    writeFileSync(file, 'void main(void) {\n  delay(100);\n}\n', 'utf8')
    const proposal = makeProposal(workspace)
    expect(() => new FileExecutor(workspace).execute(proposal, {
      beforeCommit: () => { throw new Error('run is not active: cancelled') },
    })).toThrow(/run is not active/)
    expect(readFileSync(file, 'utf8')).toContain('delay(100)')
    expect(existsSync(`${file}.mcu-tmp`)).toBe(false)

    const aborted = new AbortController()
    aborted.abort()
    expect(() => new FileExecutor(workspace).execute(proposal, { signal: aborted.signal })).toThrow(/aborted before commit/)
    expect(readFileSync(file, 'utf8')).toContain('delay(100)')
    expect(existsSync(`${file}.mcu-tmp`)).toBe(false)
  })

  it('注册回滚后能恢复原文件，不残留回滚临时文件', () => {
    const workspace = temp('mcu-ws-')
    const file = join(workspace, 'src/main.c')
    mkdirSync(join(workspace, 'src'), { recursive: true })
    writeFileSync(file, 'void main(void) {\n  delay(100);\n}\n', 'utf8')
    const proposal = makeProposal(workspace)
    let rollback: (() => void) | undefined
    new FileExecutor(workspace).execute(proposal, { setRollback: (fn) => { rollback = fn } })
    expect(readFileSync(file, 'utf8')).toContain('delay_ms(100)')
    rollback?.()
    expect(readFileSync(file, 'utf8')).toContain('delay(100)')
    expect(existsSync(`${file}.mcu-rollback`)).toBe(false)
  })

  it('负向：批准后文件被改 -> precondition-stale，不写盘', () => {
    const workspace = temp('mcu-ws-')
    const file = join(workspace, 'src/main.c')
    mkdirSync(join(workspace, 'src'), { recursive: true })
    writeFileSync(file, 'void main(void) {\n  delay(100);\n}\n', 'utf8')
    const proposal = makeProposal(workspace)
    writeFileSync(file, 'void main(void) {\n  delay(999);\n}\n', 'utf8')
    expect(() => new FileExecutor(workspace).execute(proposal)).toThrow(/workspace changed/)
    expect(readFileSync(file, 'utf8')).toContain('delay(999)')
  })

  it('负向：工作区外目标被拒', () => {
    const workspace = temp('mcu-ws-')
    mkdirSync(join(workspace, 'src'), { recursive: true })
    writeFileSync(join(workspace, 'src/main.c'), 'void main(void) {\n  delay(100);\n}\n', 'utf8')
    const outside = temp('mcu-out-')
    writeFileSync(join(outside, 'x.c'), 'int x;\n', 'utf8')
    const fake = {
      ...makeProposal(workspace),
      precondition: {
        kind: 'files' as const,
        files: [{ path: join(outside, 'x.c'), size: 6, sha256: '0'.repeat(64) }],
        preconditionHash: '0'.repeat(64),
      },
    } as Proposal
    expect(() => new FileExecutor(workspace).execute(fake)).toThrow(ExecutorError)
  })
})

describe('CommandExecutor: 策略层', () => {
  it('允许白名单命令并限制输出', async () => {
    const workspace = temp('mcu-cmd-')
    writeFileSync(join(workspace, 'hello.js'), "console.log('hello')\n", 'utf8')
    writeFileSync(join(workspace, 'flood.js'), "process.stdout.write('x'.repeat(5000))\n", 'utf8')
    const executor = new CommandExecutor(workspace, { allowlist: ['node'], outputCapBytes: 1024 })
    const ok = await executor.run('node', ['hello.js'])
    expect(ok.exitCode).toBe(0)
    expect(ok.stdout).toContain('hello')

    const flood = await executor.run('node', ['flood.js'])
    expect(flood.stdout).toHaveLength(1024)
    expect(flood.truncated).toBe(true)
  })

  it('负向：非白名单、路径穿越、内联求值、元字符全部拒绝', async () => {
    const workspace = temp('mcu-cmd-')
    const executor = new CommandExecutor(workspace, { allowlist: ['node'] })
    await expect(executor.run('powershell', ['-Command', 'echo'])).rejects.toThrow(CommandDeniedError)
    await expect(executor.run('node', ['../../evil.js'])).rejects.toThrow(/traversal/)
    await expect(executor.run('node', ['-e', 'console.log(1)'])).rejects.toThrow(/inline eval/)
    await expect(executor.run('node', ['a.js;calc'])).rejects.toThrow(/metacharacter/)
  })

  it('超时 -> SIGKILL', async () => {
    const workspace = temp('mcu-cmd-')
    writeFileSync(join(workspace, 'sleep.js'), 'setTimeout(() => {}, 10000)\n', 'utf8')
    const executor = new CommandExecutor(workspace, { allowlist: ['node'], timeoutMs: 200 })
    const result = await executor.run('node', ['sleep.js'])
    expect(result.timedOut).toBe(true)
  })
})
