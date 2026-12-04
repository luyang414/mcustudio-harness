import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { codingFixture } from './coding-fixture.ts'

const fixture = codingFixture()

describe('Coding 项目命令', () => {
  it('同一构建可显式授权本会话复用，构建配置变化后重新确认', async () => {
    const root = fixture.temp()
    const tools = fixture.temp()
    const native = join(tools, process.platform === 'win32' ? 'IarBuild.exe' : 'iarbuild')
    copyFileSync(process.execPath, native)
    const project = join(root, 'demo.ewp')
    writeFileSync(project, '<project/>')
    const invoke = (id: string) => ({ toolCalls: [{ id, name: 'exec_command', arguments: {
      command: native, args: [project, '-build', 'Debug'], sandboxMode: 'danger-full-access', justification: '运行 IAR 工程构建',
    } }] })
    const service = await fixture.open(root, [invoke('once-build'), invoke('first-build'), invoke('repeat-build'), { text: 'done' },
      invoke('changed-build'), { text: 'done' }])
    await service.start()
    const prompt = service.prompt('重复编译')
    try {
      await expect.poll(() => service.snapshot().pending[0]?.toolCallId).toBe('once-build')
      expect(service.decide(service.snapshot().pending[0]!.id, 'approved')).toBe(true)
      await expect.poll(() => service.snapshot().pending[0]?.toolCallId).toBe('first-build')
      expect(service.snapshot().pending[0]?.canRememberBuild).toBe(true)
      expect(service.decide(service.snapshot().pending[0]!.id, 'approved-build')).toBe(true)
      await expect.poll(() => service.snapshot().pending[0]?.toolCallId
        ?? service.snapshot().coding?.toolCalls.find(item => item.id === 'repeat-build')?.exitCode).toEqual(expect.any(Number))
      await prompt
    } finally { await service.abort(); await prompt }
    writeFileSync(project, '<project><configuration/></project>')
    const changed = service.prompt('再次编译')
    try {
      await expect.poll(() => service.snapshot().pending[0]?.toolCallId).toBe('changed-build')
      writeFileSync(project, '<project><configuration>modified during approval</configuration></project>')
      expect(service.decide(service.snapshot().pending[0]!.id, 'approved-build')).toBe(false)
      await changed
      const rejected = service.snapshot().coding?.toolCalls.find(item => item.id === 'changed-build')
      expect(rejected).toMatchObject({ status: 'failed', result: expect.stringContaining('approval denied') })
      expect(rejected?.exitCode).toBeUndefined()
    } finally { await service.abort(); await changed }
  })

  it('审批显示实际命令时限，错误的 shell 整串给出结构化参数提示且不执行', async () => {
    const root = fixture.temp()
    const service = await fixture.open(root, [
      { toolCalls: [{ id: 'bad-line', name: 'exec_command', arguments: { command: 'node --version' } }] },
      { toolCalls: [{ id: 'timeout-request', name: 'exec_command', arguments: {
        command: 'node', args: ['--version'], timeoutMs: 120000, sandboxMode: 'danger-full-access', justification: '验证审批显示实际时限',
      } }] },
      { text: 'done' },
    ])
    await service.start()
    const running = service.prompt('check command')
    try {
      await expect.poll(() => service.snapshot().pending[0]?.toolCallId).toBe('timeout-request')
      expect(service.snapshot().pending[0]?.timeoutMs).toBe(120000)
      const failed = service.snapshot().coding?.toolCalls.find(call => call.id === 'bad-line')
      expect(failed).toMatchObject({ status: 'failed', result: expect.stringContaining('single executable') })
      service.decide(service.snapshot().pending[0]!.id, 'denied')
      await running
    } finally { await service.abort(); await running }
  })
  it('完全权限在真实 Host 回路中执行绝对入口和内联程序，无待审批项', async () => {
    const root = fixture.temp()
    const service = await fixture.open(root, [
      { toolCalls: [{ id: 'inline-full', name: 'exec_command', arguments: {
        command: process.execPath, args: ['-e', "const fs = require('node:fs'); fs.writeFileSync('inline.txt','ok')"],
      } }] },
      { text: 'done' },
    ])
    await service.start()
    expect(await service.setPermissionMode('danger-full-access')).toBe(true)
    await service.prompt('run the inline project command')
    expect(service.snapshot().pending).toHaveLength(0)
    expect(service.snapshot().coding?.toolCalls.find(call => call.id === 'inline-full')).toMatchObject({ exitCode: 0 })
    expect(existsSync(join(root, 'inline.txt'))).toBe(true)
  })

  it('启用完全权限后命令直接执行，重开保留，退回工作区权限后按沙箱策略直接执行', async () => {
    const root = fixture.temp()
    writeFileSync(join(root, 'write.cjs'), "require('node:fs').writeFileSync('ran.txt','full')")
    const command = (id: string) => ({ toolCalls: [{ id, name: 'exec_command', arguments: { command: 'node', args: ['write.cjs'] } }] })
    const service = await fixture.open(root, [command('full'), { text: 'done' }])
    await service.start()
    expect(await service.setPermissionMode('danger-full-access')).toBe(true)
    const running = service.prompt('execute with full access')
    try {
      await expect.poll(() => service.snapshot().pending.length > 0 || service.snapshot().coding?.toolCalls.some(call => call.exitCode !== undefined)).toBe(true)
      expect(service.snapshot().pending).toHaveLength(0)
      await running
      expect(existsSync(join(root, 'ran.txt'))).toBe(true)
      expect(service.snapshot().coding?.toolCalls.find(call => call.id === 'full')).toMatchObject({ exitCode: 0 })
      expect(service.snapshot().enforcement).toMatchObject({ mode: 'danger-full-access', level: 'unrestricted' })
    } finally { await service.abort(); await running; await service.dispose() }
    const reopened = await fixture.open(root, [command('restored-full'), { text: 'done' }, command('workspace'), { text: 'done' }])
    await reopened.start()
    expect(reopened.snapshot().coding?.permissionMode).toBe('danger-full-access')
    const restored = reopened.prompt('restored full access')
    try {
      await expect.poll(() => reopened.snapshot().pending.length > 0 || reopened.snapshot().coding?.toolCalls.some(call => call.id === 'restored-full' && call.exitCode !== undefined)).toBe(true)
      expect(reopened.snapshot().pending).toHaveLength(0)
      await restored
    } finally { await reopened.abort(); await restored }
    expect(await reopened.setPermissionMode('workspace-write')).toBe(true)
    writeFileSync(join(root, 'ran.txt'), 'before')
    const restricted = reopened.prompt('workspace access')
    try {
      await restricted
      expect(reopened.snapshot().pending).toHaveLength(0)
      expect(reopened.snapshot().coding?.toolCalls.find(call => call.id === 'workspace')).toMatchObject({ exitCode: 0 })
      expect(readFileSync(join(root, 'ran.txt'), 'utf8')).toBe('full')
    } finally { await reopened.abort(); await restricted }
  })
  it('设置“命令审批=逐次审批”时普通项目命令进入审批', async () => {
    const root = fixture.temp()
    const preferences = fixture.temp()
    writeFileSync(join(preferences, 'preferences.json'), '{"defaultCommandApproval":"ask"}\n')
    writeFileSync(join(root, 'write.cjs'), "require('node:fs').writeFileSync('ran.txt','ask')")
    const service = await fixture.open(root, [
      { toolCalls: [{ id: 'ask-command', name: 'exec_command', arguments: { command: 'node', args: ['write.cjs'] } }] },
      { text: 'done' },
    ], { env: { MCU_PREFERENCE_DIR: preferences } })
    await service.start()
    const running = service.prompt('run with configured approval')
    try {
      await expect.poll(() => service.snapshot().pending[0]?.toolCallId).toBe('ask-command')
      expect(service.snapshot().pending[0]).toMatchObject({ command: 'node', args: ['write.cjs'], sandboxMode: 'workspace-write' })
      expect(service.decide(service.snapshot().pending[0]!.id, 'approved')).toBe(true)
      await running
      expect(readFileSync(join(root, 'ran.txt'), 'utf8')).toBe('ask')
    } finally { await service.abort(); await running }
  })

  it('过期批准清理待确认项，不生成执行票据或产生磁盘副作用', async () => {
    const root = fixture.temp()
    writeFileSync(join(root, 'write.cjs'), "require('node:fs').writeFileSync('ran.txt','bad')")
    const service = await fixture.open(root, [
      { toolCalls: [{ id: 'expired', name: 'exec_command', arguments: {
        command: 'node', args: ['write.cjs'], sandboxMode: 'danger-full-access', justification: '验证过期审批不执行',
      } }] },
      { text: 'done' },
    ])
    await service.start()
    const running = service.prompt('wait for approval')
    try {
      await expect.poll(() => service.snapshot().pending[0]).toBeDefined()
      const pending = service.snapshot().pending[0]!
      const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.parse(pending.expiresAt) + 1)
      try { expect(service.decide(pending.id, 'approved')).toBe(false) }
      finally { clock.mockRestore() }
      await running
      expect(service.snapshot().pending).toHaveLength(0)
      expect(existsSync(join(root, 'ran.txt'))).toBe(false)
      expect(service.snapshot().coding!.toolCalls.find(call => call.id === 'expired')?.exitCode).toBeUndefined()
    } finally { await service.abort(); await running }
  })

  it('逐次批准当前用户权限，普通 node --test 失败、编辑后通过，后续默认命令恢复隔离', async () => {
    const root = fixture.temp()
    writeFileSync(join(root, 'sum.mjs'), 'export const sum = (a,b) => a-b\n')
    writeFileSync(join(root, 'sum.test.mjs'), "import { test } from 'node:test'; import assert from 'node:assert/strict'; import { sum } from './sum.mjs'; test('adds', () => assert.equal(sum(2,3),5))\n")
    const elevated = { command: 'node', args: ['--test', 'sum.test.mjs'], sandboxMode: 'danger-full-access', justification: '普通 Node 测试需要创建子进程管道' }
    const service = await fixture.open(root, [
      { toolCalls: [{ id: 'fail', name: 'exec_command', arguments: elevated }] },
      { toolCalls: [{ id: 'edit', name: 'edit_file', arguments: { path: 'sum.mjs', edits: [{ oldText: 'a-b', newText: 'a+b' }] } }] },
      { toolCalls: [{ id: 'pass', name: 'exec_command', arguments: elevated }] },
      { toolCalls: [{ id: 'default', name: 'exec_command', arguments: { command: 'node', args: ['--version'] } }] },
      { text: 'done' },
    ])
    await service.start()
    const running = service.prompt('run normal node tests')
    try {
      for (const id of ['fail', 'pass']) {
        await expect.poll(() => service.snapshot().pending[0]?.toolCallId).toBe(id)
        expect(service.snapshot().pending[0]).toMatchObject({ sandboxMode: 'danger-full-access', justification: elevated.justification })
        service.decide(service.snapshot().pending[0]!.id, 'approved')
      }
      await running
      const calls = service.snapshot().coding!.toolCalls
      expect(calls.find(call => call.id === 'fail')).toMatchObject({ exitCode: 1 })
      expect(calls.find(call => call.id === 'fail')?.result).toContain('ERR_ASSERTION')
      expect(calls.find(call => call.id === 'pass')).toMatchObject({ exitCode: 0 })
      // 普通 workspace-write 命令不再进入审批队列，直接在工作区沙箱执行。
      expect(calls.find(call => call.id === 'default')).toMatchObject({ exitCode: 0 })
      expect(service.snapshot().pending).toHaveLength(0)
      expect(service.snapshot().enforcement.mode).toBe('workspace-write')
    } finally { await service.abort(); await running }
  })

  it.each([undefined, '', '   '])('拒绝缺少理由的当前用户权限请求 (%s)，不执行命令', async justification => {
    const root = fixture.temp()
    writeFileSync(join(root, 'write.cjs'), "require('node:fs').writeFileSync('ran.txt','bad')")
    const service = await fixture.open(root, [
      { toolCalls: [{ id: 'invalid-access', name: 'exec_command', arguments: { command: 'node', args: ['write.cjs'], sandboxMode: 'danger-full-access', ...(justification === undefined ? {} : { justification }) } }] },
      { text: 'done' },
    ])
    await service.start()
    await service.prompt('invalid access')
    expect(service.snapshot().pending).toHaveLength(0)
    expect(existsSync(join(root, 'ran.txt'))).toBe(false)
    expect(service.snapshot().coding!.toolCalls.find(call => call.id === 'invalid-access')?.result).toMatch(/justification/u)
  })

  it('当前用户权限拒绝后不执行，也不自动回退到其他权限', async () => {
    const root = fixture.temp()
    writeFileSync(join(root, 'write.cjs'), "require('node:fs').writeFileSync('ran.txt','bad')")
    const service = await fixture.open(root, [
      { toolCalls: [{ id: 'denied-access', name: 'exec_command', arguments: { command: 'node', args: ['write.cjs'], sandboxMode: 'danger-full-access', justification: '需要子进程管道' } }] },
      { text: 'done' },
    ])
    await service.start()
    const running = service.prompt('deny access')
    await expect.poll(() => service.snapshot().pending[0]).toBeDefined()
    service.decide(service.snapshot().pending[0]!.id, 'denied')
    await running
    expect(existsSync(join(root, 'ran.txt'))).toBe(false)
    expect(service.snapshot().enforcement.mode).toBe('workspace-write')
    expect(service.snapshot().coding!.toolCalls.find(call => call.id === 'denied-access')?.exitCode).toBeUndefined()
  })

  it('通过 Windows cmd 包装器执行 pnpm 并读取真实退出码', async () => {
    const root = fixture.temp()
    mkdirSync(join(root, 'src'), { recursive: true })
    const service = await fixture.open(root, [
      { toolCalls: [{ id: 'pnpm-1', name: 'exec_command', arguments: { command: 'pnpm', args: ['--version'] } }] },
      { text: 'done' },
    ], { env: { MCU_COMMAND_ALLOWLIST: 'pnpm,cmd.exe,node' } })
    await service.start()
    const running = service.prompt('验证 pnpm 入口')
    expect(await running).toBe(true)
    expect(service.snapshot().pending).toHaveLength(0)
    const call = service.snapshot().coding?.toolCalls.find((item) => item.id === 'pnpm-1')
    expect(call?.exitCode).toBe(0)
    expect(call?.result ?? '').toMatch(/\d+\.\d+\.\d+/)
    await service.dispose()
  })
})

describe('Coding 命令输出', () => {
  it.each([
    { ending: 'finish', sandboxMode: 'workspace-write' },
    { ending: 'abort', sandboxMode: 'workspace-write' },
    { ending: 'finish', sandboxMode: 'danger-full-access' },
    { ending: 'abort', sandboxMode: 'danger-full-access' },
  ] as const)('在 $sandboxMode 命令退出前展示实际权限和输出，$ending 后保留并恢复真实内容', async ({ ending, sandboxMode }) => {
    const root = fixture.temp()
    writeFileSync(join(root, 'stream.mjs'), "import { existsSync } from 'node:fs'; console.log('stream-start'); console.error('stream-diagnostic'); const timer = setInterval(() => { if (existsSync('release.txt')) { clearInterval(timer); console.log('stream-end') } }, 20)\n")
    const service = await fixture.open(root, [
      { toolCalls: [{ id: 'stream', name: 'exec_command', arguments: { command: 'node', args: ['stream.mjs'], sandboxMode, justification: '验证运行中权限与输出' } }] },
      { text: 'done' },
    ], { env: { MCU_COMMAND_ALLOWLIST: 'node' } })
    await service.start()
    const running = service.prompt('stream command')
    if (sandboxMode === 'danger-full-access') {
      await expect.poll(() => service.snapshot().pending[0]).toBeDefined()
      expect(service.decide(service.snapshot().pending[0]!.id, 'approved')).toBe(true)
    } else {
      expect(service.snapshot().pending).toHaveLength(0)
    }
    const call = () => service.snapshot().coding?.toolCalls.find(item => item.id === 'stream')
    try {
      await expect.poll(() => call()?.commandOutput?.stdout, { timeout: 2500 }).toContain('stream-start')
      await expect.poll(call).toMatchObject({ status: 'running', commandOutput: { stdout: 'stream-start\n', stderr: 'stream-diagnostic\n' } })
      expect(service.snapshot().enforcement).toMatchObject({ mode: sandboxMode, level: sandboxMode === 'danger-full-access' ? 'unrestricted' : process.platform === 'win32' ? 'acl' : 'degraded' })
      expect(call()?.exitCode).toBeUndefined()
      if (ending === 'finish') writeFileSync(join(root, 'release.txt'), 'continue')
      else await service.abort()
      await running
      expect(call()).toMatchObject({ status: ending === 'finish' ? 'completed' : 'cancelled', commandOutput: { stdout: ending === 'finish' ? 'stream-start\nstream-end\n' : 'stream-start\n' } })
      await service.dispose()
      const reopened = await fixture.open(root)
      await reopened.start()
      expect(reopened.snapshot().coding?.messages.flatMap(message => message.blocks).find(block => block.type === 'tool-call' && block.toolCallId === 'stream')).toMatchObject({ status: ending === 'finish' ? 'completed' : 'cancelled', commandOutput: { stderr: 'stream-diagnostic\n' } })
    } finally { await service.abort(); await running }
  })

  it('取回超限输出时保留截断状态并明确超限部分无法恢复', async () => {
    const root = fixture.temp()
    writeFileSync(join(root, 'large.mjs'), "process.stdout.write('x'.repeat(96 * 1024) + 'lost-tail')\n", 'utf8')
    const service = await fixture.open(root, [
      { toolCalls: [{ id: 'large-output', name: 'exec_command', arguments: { command: 'node', args: ['large.mjs'] } }] },
      { toolCalls: [{ id: 'retained-output', name: 'read_output', arguments: { toolCallId: 'large-output' } }] },
      { text: 'done' },
    ], { env: { MCU_COMMAND_ALLOWLIST: 'node' } })
    await service.start()
    const running = service.prompt('读取超限命令输出')
    expect(service.snapshot().pending).toHaveLength(0)
    await running
    const retained = await service.readCommandOutput('large-output')
    expect(retained).toMatchObject({ exitCode: 0 })
    expect(Buffer.byteLength(retained!.stdout)).toBeLessThanOrEqual(64 * 1024)
    expect(retained!.stdout).not.toContain('lost-tail')
    const read = service.snapshot().coding?.toolCalls.find(call => call.id === 'retained-output')
    expect(read).toMatchObject({ status: 'completed', truncated: true })
    expect(read?.result).toContain('超出执行器上限的内容未保留，无法恢复')
    await service.dispose()
  })

  it('记录完整输出并按 toolCallId 取回', async () => {
    const root = fixture.temp()
    mkdirSync(join(root, 'src'), { recursive: true })
    writeFileSync(join(root, 'print.mjs'), "console.log('output-ok')\n", 'utf8')
    const service = await fixture.open(root, [
      { toolCalls: [{ id: 'exec-out', name: 'exec_command', arguments: { command: 'node', args: ['print.mjs'] } }] },
      { text: 'done' },
    ], { env: { MCU_COMMAND_ALLOWLIST: 'node' } })
    await service.start()
    const running = service.prompt('运行一条命令')
    expect(service.snapshot().pending).toHaveLength(0)
    await running
    const output = await service.readCommandOutput('exec-out')
    expect(output?.command).toContain('node')
    expect(output?.exitCode).toBe(0)
    expect(service.snapshot().coding?.toolCalls[0]).toMatchObject({ commandOutput: { stdout: 'output-ok\n', stderr: '', cwd: root, timedOut: false } })
    await service.dispose()
  })
})
