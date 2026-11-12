import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { ApprovalLedger } from '@agent-desktop/runtime-pi'
import { resolveExecutable } from '@agent-desktop/sandbox'
import { codingCommandAccess, createCodingTools } from '../src/coding-tools.ts'

it('完全权限菜单的默认命令实际使用当前用户权限，仍需绑定且只能消费一次的确认', async () => {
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
