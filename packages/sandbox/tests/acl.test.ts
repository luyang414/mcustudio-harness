import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { AclSandbox } from '../src/win32/sandbox.ts'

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
      // 宿主的删除保护可能拦截
    }
  }
})

describe.runIf(process.platform === 'win32')('AclSandbox: 受限令牌执行', () => {
  it('streams decoded stdout and stderr before the command exits', async () => {
    const workspace = temp('mcu-acl-stream-')
    writeFileSync(join(workspace, 'stream.cjs'), "const fs = require('node:fs'); const text = Buffer.from('实时输出'); process.stdout.write(text.subarray(0, 2)); setTimeout(() => { process.stdout.write(text.subarray(2)); process.stderr.write('diagnostic'); }, 40); const timer = setInterval(() => { if (fs.existsSync('release.txt')) { clearInterval(timer); console.log('finished') } }, 20)\n")
    const sandbox = AclSandbox.create({ workspaceRoot: workspace, mode: 'workspace-write', integrity: 'low' })
    const abort = new AbortController()
    const updates: Array<{ stdout: string; stderr: string; truncated: boolean }> = []
    try {
      let settled = false
      const running = sandbox.run('node', ['stream.cjs'], {
        signal: abort.signal,
        onOutput(output) { updates.push(output) },
      }).finally(() => { settled = true })
      try {
        await expect.poll(() => updates.at(-1), { timeout: 2500 }).toMatchObject({ stdout: '实时输出', stderr: 'diagnostic', truncated: false })
        expect(settled).toBe(false)
        expect(updates.some(output => output.stdout.includes('�'))).toBe(false)
        writeFileSync(join(workspace, 'release.txt'), 'continue')
        expect(await running).toMatchObject({ exitCode: 0, stdout: '实时输出finished\n', stderr: 'diagnostic' })
      } finally { abort.abort(); await running }
    } finally { sandbox.dispose() }
  })

  it.each(['low', 'none'] as const)('keeps the Windows piped-child limitation explicit at %s integrity', async integrity => {
    const workspace = temp('mcu-acl-child-')
    writeFileSync(join(workspace, 'child.cjs'), "console.log('child-ok')\n")
    writeFileSync(join(workspace, 'parent.cjs'), "const { spawnSync } = require('node:child_process'); for (const stdio of ['inherit','pipe']) { const child = spawnSync(process.execPath, ['child.cjs'], { stdio }); console.log(JSON.stringify({stdio,status:child.status,error:child.error?.message,stdout:child.stdout?.toString()})); if (child.error || child.status !== 0) process.exitCode = 1 }\n")
    const sandbox = AclSandbox.create({ workspaceRoot: workspace, mode: 'workspace-write', integrity })
    try {
      const result = await sandbox.run('node', ['parent.cjs'])
      expect(result.exitCode, `stdout=${result.stdout} stderr=${result.stderr}`).toBe(1)
      expect(result.stdout).toContain('child-ok')
      expect(result.stdout).toContain('"stdio":"inherit","status":0')
      expect(result.stdout).toMatch(/"stdio":"pipe".*EPERM/u)
    } finally { sandbox.dispose() }
  })
  it('workspace-write 在用户自有目录启用 Low 完整性并跑通命令', async () => {
    const workspace = temp('mcu-acl-ws-')
    const sandbox = AclSandbox.create({ workspaceRoot: workspace, mode: 'workspace-write', integrity: 'low' })
    try {
      expect(sandbox.enforcement.integrity).toBe('low')
      const result = await sandbox.run('node', ['--version'])
      expect(result.exitCode, `stdout=${result.stdout} stderr=${result.stderr}`).toBe(0)
      expect(result.stdout.trim()).toMatch(/^v\d+\./)
    } finally {
      sandbox.dispose()
    }
  }, 30_000)
})
