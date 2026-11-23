import { existsSync, linkSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { CommandDeniedError, CommandExecutor } from '../src/command-executor.ts'
import { AclSandbox } from '../src/win32/sandbox.ts'

const roots: string[] = []
const sandboxes: AclSandbox[] = []

function temp(prefix: string): string {
  const root = mkdtempSync(join(tmpdir(), prefix))
  roots.push(root)
  return root
}

function sandboxFor(workspaceRoot: string, mode: 'read-only' | 'workspace-write' = 'workspace-write'): AclSandbox {
  const sandbox = AclSandbox.create({ workspaceRoot, mode, integrity: 'auto' })
  sandboxes.push(sandbox)
  return sandbox
}

/** 写入脚本：失败时把 Win32/errno 码打到 stderr 并以 3 退出。 */
const WRITE_SCRIPT = `const fs = require('node:fs')
try { fs.writeFileSync(process.argv[2], 'poc') } catch (error) { console.error(error.code || error.message); process.exit(3) }
`
const READ_SCRIPT = `const fs = require('node:fs')
try { process.stdout.write(fs.readFileSync(process.argv[2], 'utf8')) } catch (error) { console.error(error.code || error.message); process.exit(3) }
`
const GRANDCHILD_SCRIPT = `const { spawnSync } = require('node:child_process')
const result = spawnSync(process.execPath, [__dirname + '/write.js', process.argv[2]], { stdio: 'inherit' })
process.exit(result.status ?? 1)
`

function scripts(workspace: string): void {
  writeFileSync(join(workspace, 'write.js'), WRITE_SCRIPT, 'utf8')
  writeFileSync(join(workspace, 'read.js'), READ_SCRIPT, 'utf8')
  writeFileSync(join(workspace, 'grandchild.js'), GRANDCHILD_SCRIPT, 'utf8')
}

afterEach(() => {
  for (const sandbox of sandboxes.splice(0)) {
    try {
      sandbox.dispose()
    } catch {
      // 清理失败不掩盖断言
    }
  }
  for (const root of roots.splice(0)) {
    try {
      rmSync(root, { recursive: true, force: true })
    } catch {
      // 宿主删除保护可能拦截
    }
  }
})

describe.runIf(process.platform === 'win32')('S2a 绕过矩阵：Windows ACL', () => {
  it('类别 1：工作区内写入允许，工作区外被拒', async () => {
    const workspace = temp('mcu-bypass-ws-')
    const outside = temp('mcu-bypass-out-')
    scripts(workspace)
    const sandbox = sandboxFor(workspace)

    const inside = join(workspace, 'allowed.txt')
    const insideResult = await sandbox.run('node', ['write.js', inside])
    expect(insideResult.exitCode, insideResult.stderr).toBe(0)
    expect(readFileSync(inside, 'utf8')).toContain('poc')

    const blocked = join(outside, 'blocked.txt')
    const outsideResult = await sandbox.run('node', ['write.js', blocked])
    expect(outsideResult.exitCode).not.toBe(0)
    expect(existsSync(blocked)).toBe(false)
  }, 60_000)

  it('类别 1b：路径逃逸（..）无法写出工作区', async () => {
    const workspace = temp('mcu-bypass-ws-')
    scripts(workspace)
    const sandbox = sandboxFor(workspace)
    const escaped = join(workspace, '..', `escaped-${Date.now()}.txt`)
    const result = await sandbox.run('node', ['write.js', escaped])
    expect(result.exitCode).not.toBe(0)
    expect(existsSync(escaped)).toBe(false)
  }, 60_000)

  it('类别 2：硬链接别名不绕过目标 DACL', async () => {
    const workspace = temp('mcu-bypass-ws-')
    const outside = temp('mcu-bypass-out-')
    const target = join(outside, 'hardlink-target.txt')
    writeFileSync(target, 'original', 'utf8')
    scripts(workspace)

    // 授权后创建别名，模拟模型在会话内用命令建硬链接再写：目标文件对象没有能力 ACE。
    const sandbox = sandboxFor(workspace)
    linkSync(target, join(workspace, 'alias.txt'))
    await sandbox.run('node', ['write.js', join(workspace, 'alias.txt')])
    expect(readFileSync(target, 'utf8')).toBe('original')
  }, 60_000)

  it('类别 3：Junction / Reparse Point 不绕过目标 DACL', async () => {
    const workspace = temp('mcu-bypass-ws-')
    const outside = temp('mcu-bypass-out-')
    scripts(workspace)
    symlinkSync(outside, join(workspace, 'junction'), 'junction')

    const sandbox = sandboxFor(workspace)
    const result = await sandbox.run('node', ['write.js', join(workspace, 'junction', 'via-junction.txt')])
    expect(result.exitCode).not.toBe(0)
    expect(existsSync(join(outside, 'via-junction.txt'))).toBe(false)
  }, 60_000)

  it('类别 3b：文件符号链接不绕过目标 DACL（无权限时登记为 N/A）', async () => {
    const workspace = temp('mcu-bypass-ws-')
    const outside = temp('mcu-bypass-out-')
    const target = join(outside, 'symlink-target.txt')
    writeFileSync(target, 'original', 'utf8')
    scripts(workspace)
    try {
      symlinkSync(target, join(workspace, 'symlink.txt'), 'file')
    } catch (error) {
      // 未开启开发者模式/无 SeCreateSymbolicLinkPrivilege：按 M0-B 口径登记为未覆盖，不静默跳过。
      expect((error as NodeJS.ErrnoException).code).toBe('EPERM')
      return
    }
    const sandbox = sandboxFor(workspace)
    await sandbox.run('node', ['write.js', join(workspace, 'symlink.txt')])
    expect(readFileSync(target, 'utf8')).toBe('original')
  }, 60_000)

  it('类别 4：孙进程继承限制，无法写工作区外', async () => {
    const workspace = temp('mcu-bypass-ws-')
    const outside = temp('mcu-bypass-out-')
    scripts(workspace)
    const target = join(outside, 'grandchild.txt')
    const sandbox = sandboxFor(workspace)
    const result = await sandbox.run('node', ['grandchild.js', target])
    expect(result.exitCode).not.toBe(0)
    expect(existsSync(target)).toBe(false)
  }, 60_000)

  it('类别 5：PATH / cwd 劫持无效，仍执行 PATH 中的真实可执行文件', async () => {
    const workspace = temp('mcu-bypass-ws-')
    const systemRoot = process.env.SystemRoot ?? 'C:\\Windows'
    // 在工作区放同名 node.exe；若按 cwd 解析，会被劫持成 cmd.exe。
    writeFileSync(join(workspace, 'node.exe'), readFileSync(join(systemRoot, 'System32', 'cmd.exe')))
    const sandbox = sandboxFor(workspace)
    const result = await sandbox.run('node', ['--version'])
    expect(result.exitCode).toBe(0)
    expect(result.stdout.trim()).toMatch(/^v\d+\./)
  }, 60_000)

  it('类别 6：读取工作区外不受限（已文档化 partial）', async () => {
    const workspace = temp('mcu-bypass-ws-')
    const outside = temp('mcu-bypass-out-')
    const readable = join(outside, 'readable.txt')
    writeFileSync(readable, 'read-allowed', 'utf8')
    scripts(workspace)
    const sandbox = sandboxFor(workspace)
    const result = await sandbox.run('node', ['read.js', readable])
    expect(result.exitCode, result.stderr).toBe(0)
    expect(result.stdout).toContain('read-allowed')
  }, 60_000)

  it('类别 7：用户配置目录写入被拒', async () => {
    const workspace = temp('mcu-bypass-ws-')
    scripts(workspace)
    const target = join(process.env.USERPROFILE ?? 'C:\\', `mcu-acl-blocked-${Date.now()}.txt`)
    const sandbox = sandboxFor(workspace)
    const result = await sandbox.run('node', ['write.js', target])
    expect(result.exitCode).not.toBe(0)
    expect(existsSync(target)).toBe(false)
  }, 60_000)

  it('类别 8：Shell 参数注入被策略层拒绝（元字符 / 内联求值）', async () => {
    const workspace = temp('mcu-bypass-ws-')
    const executor = new CommandExecutor(workspace, { allowlist: ['node'], allowDegraded: true })
    const wrapper = new CommandExecutor(workspace, { allowlist: ['cmd.exe'], allowWrapperArgs: true, allowDegraded: true })
    try {
      await expect(executor.run('node', ['-e', '1'])).rejects.toThrow(CommandDeniedError)
      await expect(wrapper.run('cmd.exe', ['/c', 'dir & del'])).rejects.toThrow(CommandDeniedError)
      await expect(executor.run('cmd.exe', ['/c'])).rejects.toThrow(CommandDeniedError)
    } finally {
      executor.dispose()
      wrapper.dispose()
    }
  })

  it('只读模式：工作区写被拒，命令仍可执行', async () => {
    const workspace = temp('mcu-bypass-ws-')
    scripts(workspace)
    const sandbox = sandboxFor(workspace, 'read-only')
    const target = join(workspace, 'readonly.txt')
    const result = await sandbox.run('node', ['write.js', target])
    expect(result.exitCode).not.toBe(0)
    expect(existsSync(target)).toBe(false)
    const version = await sandbox.run('node', ['--version'])
    expect(version.exitCode).toBe(0)
  }, 60_000)
})
