import { copyFileSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { AclUnavailableError } from '../src/win32/errors.ts'
import { CommandDeniedError, CommandExecutor, type AclRunner } from '../src/command-executor.ts'

const roots: string[] = []
const executors: CommandExecutor[] = []

function temp(prefix: string): string {
  const root = mkdtempSync(join(tmpdir(), prefix))
  roots.push(root)
  return root
}

function executor(root: string, policy: ConstructorParameters<typeof CommandExecutor>[1]): CommandExecutor {
  const created = new CommandExecutor(root, policy)
  executors.push(created)
  return created
}

afterEach(() => {
  for (const current of executors.splice(0)) {
    try {
      current.dispose()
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

describe.runIf(process.platform === 'win32')('CommandExecutor: ACL 接线与降级', () => {
  it('真实 ACL 后端执行命令，状态为 acl 或 acl-partial', async () => {
    const workspace = temp('mcu-exec-acl-')
    const command = executor(workspace, { allowlist: ['node'], integrity: 'auto' })
    const result = await command.run('node', ['--version'])
    expect(result.exitCode, result.stderr).toBe(0)
    expect(result.stdout.trim()).toMatch(/^v\d+\./)
    const status = command.enforcement()
    expect(['acl', 'acl-partial']).toContain(status.level)
  }, 30_000)

  it('ACL 不可用且禁止降级：拒绝执行', async () => {
    const workspace = temp('mcu-exec-degrade-')
    const command = executor(workspace, {
      allowlist: ['node'],
      allowDegraded: false,
      aclFactory: () => {
        throw new AclUnavailableError('ffi-missing', 'no ffi')
      },
    })
    await expect(command.run('node', ['--version'])).rejects.toThrow(CommandDeniedError)
    expect(command.enforcement().level).toBe('denied')
  })

  it('降级路径也绑定可信绝对路径，工作区同名程序不会被执行', async () => {
    const workspace = temp('mcu-exec-degrade-')
    const systemRoot = process.env.SystemRoot ?? 'C:////Windows'
    copyFileSync(join(systemRoot, 'System32', 'cmd.exe'), join(workspace, 'node.exe'))
    writeFileSync(join(workspace, 'marker.txt'), 'x')
    const command = executor(workspace, {
      allowlist: ['node'],
      allowDegraded: true,
      capability: { available: false, platform: 'win32', ffi: false, reason: 'no acl' },
    })
    const result = await command.run('node', ['--version'])
    expect(result.exitCode, result.stderr).toBe(0)
    expect(result.stdout.trim()).toMatch(/^v\d+\./)
    expect(command.enforcement().level).toBe('degraded')
  }, 30_000)

  it('ACL 不可用且允许降级：退到策略层并标记 degraded', async () => {
    const workspace = temp('mcu-exec-degrade-')
    const command = executor(workspace, {
      allowlist: ['node'],
      allowDegraded: true,
      aclFactory: () => {
        throw new AclUnavailableError('ffi-missing', 'no ffi')
      },
    })
    const result = await command.run('node', ['--version'])
    expect(result.exitCode).toBe(0)
    expect(command.enforcement().level).toBe('degraded')
    expect(command.enforcement().reasons[0]).toContain('no ffi')
  })

  it('acl-partial 状态透传到 enforcement()', async () => {
    const workspace = temp('mcu-exec-partial-')
    const runner: AclRunner = {
      enforcement: { mode: 'workspace-write', integrity: 'none', level: 'acl-partial', reasons: ['label-denied'] },
      run: async () => ({ exitCode: 0, stdout: 'ok', stderr: '', timedOut: false, truncated: false, aborted: false }),
      dispose: () => undefined,
    }
    const command = executor(workspace, { allowlist: ['node'], aclFactory: () => runner })
    const result = await command.run('node', ['--version'])
    expect(result.stdout).toBe('ok')
    expect(command.enforcement()).toMatchObject({ level: 'acl-partial', reasons: ['label-denied'] })
  })

  it('danger-full-access 必须显式开启并提供一次性批准', async () => {
    const workspace = temp('mcu-exec-danger-')
    expect(() => new CommandExecutor(workspace, { allowlist: ['node'], mode: 'danger-full-access' })).toThrow(/allowUnrestricted/)
    expect(() => new CommandExecutor(workspace, {
      allowlist: ['node'],
      mode: 'danger-full-access',
      allowUnrestricted: true,
    })).toThrow(/dangerApproval/)

    const approvals: string[] = []
    const command = executor(workspace, {
      allowlist: ['node'],
      mode: 'danger-full-access',
      allowUnrestricted: true,
      dangerApproval: {
        authorize: (request) => {
          approvals.push(request.mode)
          return 'approved'
        },
      },
    })
    const first = await command.run('node', ['--version'])
    const second = await command.run('node', ['--version'])
    expect(first.exitCode).toBe(0)
    expect(second.exitCode).toBe(0)
    // 每次调用都重新请求，不复用永久开关
    expect(approvals).toEqual(['danger-full-access', 'danger-full-access'])
    expect(command.enforcement().level).toBe('unrestricted')
  }, 30_000)

  it('danger-full-access 批准被拒时拒绝执行', async () => {
    const workspace = temp('mcu-exec-danger-')
    const command = executor(workspace, {
      allowlist: ['node'],
      mode: 'danger-full-access',
      allowUnrestricted: true,
      dangerApproval: { authorize: () => 'denied' },
    })
    await expect(command.run('node', ['--version'])).rejects.toThrow(/approval denied/)
    expect(command.enforcement().level).toBe('denied')
  })

  it('read-only 在 ACL 不可用时拒绝执行，不退化为可写策略层', async () => {
    const workspace = temp('mcu-exec-ro-')
    const command = executor(workspace, {
      allowlist: ['node'],
      mode: 'read-only',
      capability: { available: false, platform: 'win32', ffi: false, reason: 'no acl' },
    })
    await expect(command.run('node', ['--version'])).rejects.toThrow(/read-only mode requires ACL/)
    expect(command.enforcement()).toMatchObject({ mode: 'read-only', level: 'denied' })
  })

  it('逐调用切换模式：状态报告实际模式', async () => {
    const workspace = temp('mcu-exec-mode-')
    const command = executor(workspace, { allowlist: ['node'], integrity: 'auto' })
    const result = await command.run('node', ['--version'], undefined, { mode: 'read-only' })
    expect(result.exitCode).toBe(0)
    expect(['acl', 'acl-partial']).toContain(command.enforcement().level)
    expect(command.enforcement().mode).toBe('read-only')
  }, 30_000)
})
