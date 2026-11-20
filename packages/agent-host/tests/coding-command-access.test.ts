import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'
import { expect, it } from 'vitest'
import { ApprovalLedger } from '@agent-desktop/runtime-pi'
import { resolveExecutable } from '@agent-desktop/sandbox'
import { codingCommandAccess, createCodingTools } from '../src/coding-tools.ts'

it('逐次命令超时有界，并且不能修改已授权的时限', async () => {
  for (const timeoutMs of [0, -1, 1.5, '30000', null, 600001]) expect(() => codingCommandAccess({ timeoutMs })).toThrow(/timeoutMs/)
  expect(codingCommandAccess({ timeoutMs: 600000 })).toMatchObject({ timeoutMs: 600000 })
  const root = mkdtempSync(join(tmpdir(), 'coding-command-timeout-'))
  try {
    const params = { command: 'node', args: ['--version'], timeoutMs: 5000 }
    const ledger = new ApprovalLedger()
    ledger.approve('c', ApprovalLedger.hash(params))
    const tool = createCodingTools({ workspaceRoot: root, ledger, mode: 'danger-full-access', ticketFor: () => process.execPath }).find(tool => tool.name === 'exec_command')!
    await expect(tool.execute('c', { ...params, timeoutMs: 600000 }, undefined, undefined, {} as never)).rejects.toThrow(/matching one-time approval/)
    expect((await tool.execute('c', params, undefined, undefined, {} as never)).details).toMatchObject({ exitCode: 0 })
  } finally { rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }) }
})

it.skipIf(process.platform !== 'win32')('Windows 批处理包装入口拒绝双引号参数，拒绝时不启动命令', async () => {
  const root = mkdtempSync(join(tmpdir(), 'quoted-wrapper-'))
  try {
    writeFileSync(join(root, 'test-wrapper.cmd'), '@echo executed>executed.txt\r\n')
    const params = { command: 'test-wrapper.cmd', args: ['say"hello'], sandboxMode: 'danger-full-access', justification: 'wrapper regression' }
    const ledger = new ApprovalLedger()
    ledger.approve('quoted', ApprovalLedger.hash(params))
    const command = createCodingTools({ workspaceRoot: root, ledger, commandAllowlist: ['test-wrapper.cmd', 'cmd.exe'],
      trustedPath: root + delimiter + (process.env.PATH ?? ''), ticketFor: () => resolveExecutable('cmd.exe', process.env.PATH ?? ''),
    }).find(tool => tool.name === 'exec_command')!
    await expect(command.execute('quoted', params, undefined, undefined, {} as never)).rejects.toThrow(/double quotes/i)
    expect(existsSync(join(root, 'executed.txt'))).toBe(false)
  } finally { rmSync(root, { recursive: true, force: true }) }
})

it('完全权限命令实际使用当前用户权限，执行端仍校验只能消费一次的 Host 授权', async () => {
  const root = mkdtempSync(join(tmpdir(), 'full-command-'))
  try {
    writeFileSync(join(root, 'run.cjs'), "require('node:fs').writeFileSync('executed.txt','full')")
    const params = { command: 'node', args: ['run.cjs'] }
    const ledger = new ApprovalLedger()
    const command = createCodingTools({ workspaceRoot: root, ledger, mode: 'danger-full-access', ticketFor: () => resolveExecutable('node', process.env.PATH ?? '') }).find(tool => tool.name === 'exec_command')!
    expect(codingCommandAccess(params, 'danger-full-access').sandboxMode).toBe('danger-full-access')
    await expect(command.execute('full', params, undefined, undefined, {} as never)).rejects.toThrow()
    ledger.approve('full', ApprovalLedger.hash(params))
    const result = await command.execute('full', params, undefined, undefined, {} as never)
    expect(result.details).toMatchObject({ exitCode: 0, enforcement: { mode: 'danger-full-access', level: 'unrestricted' } })
    expect(readFileSync(join(root, 'executed.txt'), 'utf8')).toBe('full')
    await expect(command.execute('full', params, undefined, undefined, {} as never)).rejects.toThrow()
  } finally { rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }) }
})

it('完全权限支持绝对可执行路径和含分号的内联程序，仍需匹配的一次性授权', async () => {
  const root = mkdtempSync(join(tmpdir(), 'full-command-syntax-'))
  try {
    const executable = resolveExecutable('node', process.env.PATH ?? '')!
    const params = { command: executable, args: ['-e', "const fs = require('node:fs'); fs.writeFileSync('executed.txt', 'inline')"] }
    const ledger = new ApprovalLedger()
    const command = createCodingTools({ workspaceRoot: root, ledger, mode: 'danger-full-access', ticketFor: () => executable }).find(tool => tool.name === 'exec_command')!
    await expect(command.execute('inline', params, undefined, undefined, {} as never)).rejects.toThrow(/matching one-time approval/)
    ledger.approve('inline', ApprovalLedger.hash(params))
    const result = await command.execute('inline', params, undefined, undefined, {} as never)
    expect(result.details).toMatchObject({ exitCode: 0 })
    expect(readFileSync(join(root, 'executed.txt'), 'utf8')).toBe('inline')
    await expect(command.execute('inline', params, undefined, undefined, {} as never)).rejects.toThrow(/already consumed/)
  } finally { rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }) }
})

it('计划模式只暴露读取工具和原版 exit_plan_mode 提交入口', () => {
  const root = mkdtempSync(join(tmpdir(), 'plan-tools-'))
  try {
    const names = createCodingTools({ workspaceRoot: root, ledger: new ApprovalLedger(), mode: 'workspace-write', planMode: true })
      .map(tool => tool.name)
    expect(names).toEqual(['read_file', 'read_image', 'list_files', 'find_files', 'search_files', 'todo_read', 'exit_plan_mode'])
  } finally { rmSync(root, { recursive: true, force: true }) }
})

it('计划提交要求一级标题，确保原版计划卡能解析且可预览', async () => {
  const root = mkdtempSync(join(tmpdir(), 'plan-title-'))
  try {
    const tool = createCodingTools({ workspaceRoot: root, ledger: new ApprovalLedger(), planMode: true }).find(tool => tool.name === 'exit_plan_mode')!
    await expect(tool.execute('missing-title', { plan: '1. Read the code' }, undefined, undefined, {} as never)).rejects.toThrow(/heading/i)
    expect(await tool.execute('with-title', { plan: '# Repair plan\n\n1. Read the code' }, undefined, undefined, {} as never))
      .toMatchObject({ details: { plan: '# Repair plan\n\n1. Read the code' } })
  } finally { rmSync(root, { recursive: true, force: true }) }
})

it('授权绑定权限和理由，冻结可执行文件，同一个命令批准只消费一次', async () => {
  const root = mkdtempSync(join(tmpdir(), 'agent-command-approval-'))
  try {
    writeFileSync(join(root, 'append.cjs'), "require('node:fs').appendFileSync('executed.txt','x')")
    const ledger = new ApprovalLedger()
    const params = { command: 'node', args: ['append.cjs'], sandboxMode: 'danger-full-access', justification: 'run project test' }
    const tools = createCodingTools({ workspaceRoot: root, ledger, ticketFor: () => resolveExecutable('node', process.env.PATH ?? '') })
    const command = tools.find(tool => tool.name === 'exec_command')!
    ledger.approve('call', ApprovalLedger.hash(params))
    await expect(command.execute('call', { ...params, justification: 'changed reason' }, undefined, undefined, {} as never)).rejects.toThrow(/matching one-time approval/u)
    await expect(command.execute('call', { ...params, sandboxMode: 'workspace-write' }, undefined, undefined, {} as never)).rejects.toThrow(/matching one-time approval/u)
    await command.execute('call', params, undefined, undefined, {} as never)
    await expect(command.execute('call', params, undefined, undefined, {} as never)).rejects.toThrow(/already consumed/u)
    expect(readFileSync(join(root, 'executed.txt'), 'utf8')).toBe('x')
    const withoutTicket = createCodingTools({ workspaceRoot: root, ledger }).find(tool => tool.name === 'exec_command')!
    await expect(withoutTicket.execute('call', params, undefined, undefined, {} as never)).rejects.toThrow(/approval denied/u)
    expect(readFileSync(join(root, 'executed.txt'), 'utf8')).toBe('x')
  } finally { rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }) }
})
