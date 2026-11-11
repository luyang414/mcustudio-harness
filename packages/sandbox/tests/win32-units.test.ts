import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { allocPtrSlot, decodePtr, isInvalidHandle, isNullPtr, loadWin32Bindings } from '../src/win32/ffi.ts'
import { AclUnavailableError, Win32Error } from '../src/win32/errors.ts'
import { grantWrite } from '../src/win32/acl.ts'
import { makeWellKnownSid } from '../src/win32/token.ts'
import { AclSandbox } from '../src/win32/sandbox.ts'
import { detectAclCapability } from '../src/win32/capability.ts'
import { buildCommandLine, buildEnvironmentBlock, quoteArg, resolveExecutable } from '../src/win32/process.ts'
import { resolveExecutable as resolveExecutableFor } from '../src/executable.ts'
import { tempWriteSid, workspaceWriteSid } from '../src/win32/workspace-sid.ts'
import { createRestrictedToken } from '../src/win32/token.ts'
import { CommandAbortedError, CommandExecutor } from '../src/command-executor.ts'
import * as abi from '../src/win32/abi.ts'

const roots: string[] = []
const sandboxes: AclSandbox[] = []

function temp(prefix: string): string {
  const root = mkdtempSync(join(tmpdir(), prefix))
  roots.push(root)
  return root
}

function sandbox(options: Parameters<typeof AclSandbox.create>[0]): AclSandbox {
  const created = AclSandbox.create(options)
  sandboxes.push(created)
  return created
}

afterEach(() => {
  for (const current of sandboxes.splice(0)) {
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

describe('command line 与环境块', () => {
  it('quoteArg 覆盖空串、空格、引号与尾部反斜杠', () => {
    expect(quoteArg('')).toBe('""')
    expect(quoteArg('plain')).toBe('plain')
    expect(quoteArg('a b')).toBe('"a b"')
    expect(quoteArg('a"b')).toBe('"a\\"b"')
    expect(quoteArg('a b\\')).toBe('"a b\\\\"')
    expect(quoteArg('尾 空格')).toBe('"尾 空格"')
  })

  it('buildCommandLine 逐参数引用', () => {
    expect(buildCommandLine('node', ['--version'])).toBe('node --version')
    expect(buildCommandLine('cmd.exe', ['/c', 'echo hi'])).toBe('cmd.exe /c "echo hi"')
  })

  it('buildEnvironmentBlock 排序并以双 NUL 结尾', () => {
    const block = buildEnvironmentBlock({ PATH: 'C:\\', SystemRoot: 'C:\\Windows' })
    expect(block.toString('utf16le')).toBe('PATH=C:\\\0SystemRoot=C:\\Windows\0\0')
  })
})

describe.runIf(process.platform === 'win32')('resolveExecutable', () => {
  it('只解析 PATH 中的文件，不解析 cwd', () => {
    const path = process.env.PATH ?? ''
    const node = resolveExecutable('node', path)
    expect(node).toMatch(/node\.exe$/iu)
    expect(resolveExecutable('definitely-not-a-real-binary', path)).toBeUndefined()
    expect(resolveExecutable('node', '')).toBeUndefined()
    expect(resolveExecutable('C:\\definitely-missing.exe', path)).toBeUndefined()
    expect(resolveExecutable('node.exe', path)).toMatch(/node\.exe$/iu)
  })
})

describe('辅助分支', () => {
  it('空环境块、正斜杠路径、无 detail 错误与句柄判定', () => {
    expect(buildEnvironmentBlock({}).toString('utf16le')).toBe('\0\0')
    expect(resolveExecutable('/definitely/missing/binary', 'C:////')).toBeUndefined()
    expect(new Win32Error('CloseHandle', 6).message).toBe('CloseHandle failed (Win32 6)')
    const cause = new Error('boom')
    expect(new AclUnavailableError('job', 'no job', { cause }).cause).toBe(cause)
    expect(isNullPtr(undefined)).toBe(true)
    expect(isInvalidHandle(0n as never)).toBe(true)
    expect(isInvalidHandle(0xFFFFFFFFFFFFFFFFn as never)).toBe(true)
    expect(isInvalidHandle(1n as never)).toBe(false)
    expect(isInvalidHandle(-1n as never)).toBe(true)
  })
})

describe('能力探测与错误类型', () => {
  it('非 Windows 平台直接不可用', () => {
    const capability = detectAclCapability({ platform: 'linux' })
    expect(capability).toMatchObject({ available: false, platform: 'linux', ffi: false })
    expect(capability.reason).toContain('platform=')
  })

  it('Windows 上默认真实探测可用', () => {
    if (process.platform !== 'win32') return
    expect(detectAclCapability({ platform: 'win32' })).toMatchObject({ available: true, ffi: true })
  })

  it('FFI 缺失时给出原因', () => {
    const capability = detectAclCapability({ platform: 'win32', probeFfi: () => ({ available: false, detail: 'missing koffi' }) })
    expect(capability).toMatchObject({ available: false, ffi: false, reason: 'missing koffi' })
  })

  it('Win32Error 带 API 名与错误码', () => {
    const error = new Win32Error('SetNamedSecurityInfoW', 5, 'denied')
    expect(error.message).toContain('SetNamedSecurityInfoW')
    expect(error.message).toContain('Win32 5')
    expect(error.win32Code).toBe(5)
  })

  it('AclUnavailableError 保留原因', () => {
    const error = new AclUnavailableError('ffi-missing', 'no ffi')
    expect(error.reason).toBe('ffi-missing')
    expect(error.message).toContain('no ffi')
  })
})

describe('能力 SID 与令牌前置条件', () => {
  it('工作区 SID 确定且与临时 SID 域隔离', () => {
    expect(workspaceWriteSid('C:\\ws')).toBe(workspaceWriteSid('C:\\ws'))
    expect(workspaceWriteSid('C:\\ws')).not.toBe(workspaceWriteSid('C:\\other'))
    expect(tempWriteSid('C:\\temp')).not.toBe(workspaceWriteSid('C:\\temp'))
    expect(tempWriteSid('C:\\temp')).toMatch(/^S-1-4-\d+-\d+-1$/)
  })

  it('workspace-write 无写 SID 时拒绝创建令牌', () => {
    expect(() => createRestrictedToken({} as never, 0n as never, 0n as never, [], { world: 0n as never }, 'workspace-write'))
      .toThrow(/至少需要一个能力 SID/)
  })

  it('非法 well-known SID 类型抛 Win32Error', () => {
    if (process.platform !== 'win32') return
    const api = loadWin32Bindings()
    expect(() => makeWellKnownSid(api, 9999)).toThrow(Win32Error)
  })
})

describe.runIf(process.platform === 'win32')('AclSandbox: 边界与幂等', () => {
  it('工作区不存在或不是目录时拒绝创建', () => {
    const root = temp('mcu-unit-')
    expect(() => AclSandbox.create({ workspaceRoot: join(root, 'missing'), mode: 'workspace-write', integrity: 'none' })).toThrow()
    const file = join(root, 'file.txt')
    writeFileSync(file, 'x')
    expect(() => AclSandbox.create({ workspaceRoot: file, mode: 'workspace-write', integrity: 'none' })).toThrow(AclUnavailableError)
  })

  it('同一工作区重复创建命中精确 ACE 跳过', async () => {
    const workspace = temp('mcu-unit-ws-')
    const first = sandbox({ workspaceRoot: workspace, mode: 'workspace-write', integrity: 'low' })
    const second = sandbox({ workspaceRoot: workspace, mode: 'workspace-write', integrity: 'low' })
    const result = await second.run('node', ['--version'])
    expect(result.exitCode, result.stderr).toBe(0)
    expect(first.enforcement.integrity).toBe('low')
    expect(second.enforcement.integrity).toBe('low')
  }, 30_000)

  it('integrity=none 走 DACL-only，状态为 acl-partial', async () => {
    const workspace = temp('mcu-unit-ws-')
    const current = sandbox({ workspaceRoot: workspace, mode: 'workspace-write', integrity: 'none' })
    expect(current.enforcement).toMatchObject({ level: 'acl-partial', integrity: 'none' })
    const result = await current.run('node', ['--version'])
    expect(result.exitCode).toBe(0)
  }, 30_000)

  it('未知命令、dispose 后调用、重复 dispose', async () => {
    const workspace = temp('mcu-unit-ws-')
    const current = sandbox({ workspaceRoot: workspace, mode: 'workspace-write', integrity: 'none' })
    await expect(current.run('definitely-not-a-real-binary', [])).rejects.toThrow(AclUnavailableError)
    current.dispose()
    expect(() => current.dispose()).not.toThrow()
    await expect(current.run('node', ['--version'])).rejects.toThrow(/dispose/)
  }, 30_000)

  it('grantWrite 对不存在的路径失败且不静默', () => {
    const api = loadWin32Bindings()
    const slot = allocPtrSlot()
    const sidText = workspaceWriteSid(temp('mcu-unit-sid-'))
    expect(api.convertStringSidToSidW(sidText, slot)).not.toBe(0)
    const sid = decodePtr(slot)
    expect(sid).not.toBeNull()
    const world = makeWellKnownSid(api, abi.WinWorldSid)
    expect(() => grantWrite(api, 'C:\\definitely-missing-mcu-dir', sid as never, world, { integrity: 'none' })).toThrow(Win32Error)
  })
})

describe.runIf(process.platform === 'win32')('CommandExecutor: ACL 运行期路径', () => {
  it('ACL 超时终止整棵进程树并返回 timedOut', async () => {
    const workspace = temp('mcu-unit-exec-')
    writeFileSync(join(workspace, 'sleep.js'), 'setTimeout(() => {}, 10000)')
    const command = new CommandExecutor(workspace, { allowlist: ['node'], timeoutMs: 200, integrity: 'none' })
    try {
      const result = await command.run('node', ['sleep.js'])
      expect(result.timedOut).toBe(true)
      expect(result.exitCode).toBeNull()
    } finally {
      command.dispose()
    }
  }, 30_000)

  it('ACL 运行中取消抛 ABORTED', async () => {
    const workspace = temp('mcu-unit-exec-')
    writeFileSync(join(workspace, 'sleep.js'), 'setTimeout(() => {}, 10000)')
    const command = new CommandExecutor(workspace, { allowlist: ['node'], integrity: 'none' })
    const controller = new AbortController()
    try {
      const pending = command.run('node', ['sleep.js'], controller.signal)
      setTimeout(() => controller.abort(), 100)
      await expect(pending).rejects.toThrow(CommandAbortedError)
    } finally {
      command.dispose()
    }
  }, 30_000)

  it('输出超过上限标记 truncated', async () => {
    const workspace = temp('mcu-unit-exec-')
    writeFileSync(join(workspace, 'noisy.js'), "process.stdout.write('x'.repeat(5000))")
    const command = new CommandExecutor(workspace, { allowlist: ['node'], integrity: 'none', outputCapBytes: 128 })
    try {
      const result = await command.run('node', ['noisy.js'])
      expect(result.truncated).toBe(true)
      expect(result.stdout.length).toBeLessThanOrEqual(128)
    } finally {
      command.dispose()
    }
  }, 30_000)

  it('拒绝空 allowlist、逐调用 danger 未开启、能力注入为不可用', async () => {
    const workspace = temp('mcu-unit-exec-')
    expect(() => new CommandExecutor(workspace, { allowlist: [] })).toThrow(/allowlist/)
    const command = new CommandExecutor(workspace, { allowlist: ['node'] })
    try {
      await expect(command.run('node', ['--version'], undefined, { mode: 'danger-full-access' })).rejects.toThrow(/not enabled/)
    } finally {
      command.dispose()
    }
    const unavailable = new CommandExecutor(workspace, {
      allowlist: ['node'],
      allowDegraded: false,
      capability: { available: false, platform: 'win32', ffi: false, reason: 'no acl' },
    })
    try {
      await expect(unavailable.run('node', ['--version'])).rejects.toThrow(/no acl/)
      expect(unavailable.enforcement()).toMatchObject({ level: 'denied', reasons: ['no acl'] })
    } finally {
      unavailable.dispose()
    }
    const noReason = new CommandExecutor(workspace, {
      allowlist: ['node'],
      allowDegraded: false,
      capability: { available: false, platform: 'win32', ffi: false },
    })
    try {
      await expect(noReason.run('node', ['--version'])).rejects.toThrow(/acl unavailable/)
    } finally {
      noReason.dispose()
    }
    const degraded = new CommandExecutor(workspace, {
      allowlist: ['node'],
      capability: { available: false, platform: 'win32', ffi: false, reason: 'no acl' },
    })
    try {
      const result = await degraded.run('node', ['--version'])
      expect(result.exitCode).toBe(0)
      expect(degraded.enforcement()).toMatchObject({ level: 'degraded', reasons: ['no acl'] })
    } finally {
      degraded.dispose()
    }
  }, 30_000)

  it('工作区内绝对路径参数被允许', async () => {
    const workspace = temp('mcu-unit-exec-')
    writeFileSync(join(workspace, 'ok.js'), 'process.stdout.write(String(process.argv.length))')
    const command = new CommandExecutor(workspace, { allowlist: ['node'], integrity: 'none' })
    try {
      const result = await command.run('node', [join(workspace, 'ok.js')])
      expect(result.exitCode, result.stderr).toBe(0)
    } finally {
      command.dispose()
    }
  }, 30_000)

  it('策略层路径同样支持超时、取消与 spawn 失败', async () => {
    const workspace = temp('mcu-unit-exec-')
    writeFileSync(join(workspace, 'sleep.js'), 'setTimeout(() => {}, 10000)')
    const timeout = new CommandExecutor(workspace, {
      allowlist: ['node'],
      mode: 'danger-full-access',
      allowUnrestricted: true,
      dangerApproval: { authorize: () => 'approved' },
      timeoutMs: 200,
    })
    try {
      const result = await timeout.run('node', ['sleep.js'])
      expect(result.timedOut).toBe(true)
      expect(result.exitCode).toBeNull()
    } finally {
      timeout.dispose()
    }
    const abortCommand = new CommandExecutor(workspace, {
      allowlist: ['node'],
      mode: 'danger-full-access',
      allowUnrestricted: true,
      dangerApproval: { authorize: () => 'approved' },
    })
    const controller = new AbortController()
    try {
      const pending = abortCommand.run('node', ['sleep.js'], controller.signal)
      setTimeout(() => controller.abort(), 100)
      await expect(pending).rejects.toThrow(CommandAbortedError)
    } finally {
      abortCommand.dispose()
    }
    const missing = new CommandExecutor(workspace, {
      allowlist: ['definitely-not-a-real-binary'],
      mode: 'danger-full-access',
      allowUnrestricted: true,
      dangerApproval: { authorize: () => 'approved' },
    })
    try {
      await expect(missing.run('definitely-not-a-real-binary', [])).rejects.toThrow()
    } finally {
      missing.dispose()
    }
  }, 30_000)

  it('运行期 ACL 失效：允许降级则标记 degraded，不允许则拒绝', async () => {
    const workspace = temp('mcu-unit-exec-')
    const failing = {
      enforcement: { mode: 'workspace-write' as const, integrity: 'none' as const, level: 'acl-partial' as const, reasons: [] },
      run: async () => {
        throw new AclUnavailableError('token', 'acl revoked')
      },
      dispose: () => undefined,
    }
    const degraded = new CommandExecutor(workspace, { allowlist: ['node'], aclFactory: () => failing })
    try {
      const result = await degraded.run('node', ['--version'])
      expect(result.exitCode).toBe(0)
      expect(degraded.enforcement().level).toBe('degraded')
    } finally {
      degraded.dispose()
    }
    const denied = new CommandExecutor(workspace, { allowlist: ['node'], allowDegraded: false, aclFactory: () => failing })
    try {
      await expect(denied.run('node', ['--version'])).rejects.toThrow(/acl revoked/)
      expect(denied.enforcement().level).toBe('denied')
    } finally {
      denied.dispose()
    }
  }, 30_000)
})

describe('跨平台可执行解析与审批路径冻结', () => {
  it('POSIX 规则同样按 PATH 解析并拒绝相对路径', () => {
    const dir = temp('mcu-exec-resolve-')
    writeFileSync(join(dir, 'tool'), '', 'utf8')
    expect(resolveExecutableFor('tool', dir, 'linux')).toBe(join(dir, 'tool'))
    expect(resolveExecutableFor('./tool', dir, 'linux')).toBeUndefined()
    expect(resolveExecutableFor('missing', dir, 'linux')).toBeUndefined()
    expect(resolveExecutableFor('', dir, 'linux')).toBeUndefined()
    expect(resolveExecutableFor('bad\u0000name', dir, 'linux')).toBeUndefined()
    // 目录不是可执行文件
    expect(resolveExecutableFor(dir, '', 'linux')).toBeUndefined()
  })

  it('当前平台能解析 node 绝对路径', () => {
    expect(resolveExecutableFor('node', process.env.PATH ?? '')).toMatch(/node(\.exe)?$/iu)
  })

  it('票据里的绝对路径不再按 PATH 重新解析', async () => {
    const workspace = temp('mcu-exec-frozen-')
    const command = new CommandExecutor(workspace, {
      allowlist: ['node'],
      allowDegraded: true,
      capability: { available: false, platform: process.platform, ffi: false, reason: 'test' },
      trustedPath: '',
    })
    try {
      // trustedPath 为空：不带票据必然解析失败，只有冻结路径能跑通。
      await expect(command.run('node', ['--version'])).rejects.toThrow(/trusted PATH/)
      const result = await command.run('node', ['--version'], undefined, { executable: process.execPath })
      expect(result.exitCode, result.stderr).toBe(0)
      expect(command.enforcement().level).toBe('degraded')
    } finally {
      command.dispose()
    }
  }, 30_000)

  it('票据路径不是存在的绝对路径时拒绝', async () => {
    const workspace = temp('mcu-exec-frozen-')
    const command = new CommandExecutor(workspace, {
      allowlist: ['node'],
      allowDegraded: true,
      capability: { available: false, platform: process.platform, ffi: false, reason: 'test' },
      trustedPath: process.env.PATH ?? '',
    })
    try {
      await expect(command.run('node', ['--version'], undefined, { executable: 'node' }))
        .rejects.toThrow(/existing absolute path/)
      await expect(command.run('node', ['--version'], undefined, { executable: join(workspace, 'missing-bin') }))
        .rejects.toThrow(/existing absolute path/)
    } finally {
      command.dispose()
    }
  })
})
