import { expect, it } from 'vitest'
import { createCommandOutputStore } from '../src/output-store.ts'

it('更新旧命令后仍淘汰其他旧输出，并只允许最新单条超过预算', () => {
  const store = createCommandOutputStore()
  const entry = (id: string, size: number) => ({ toolCallId: id, command: id, stdout: 'x'.repeat(size), stderr: '', exitCode: 0, truncated: false })
  store.put(entry('old', 100))
  store.put(entry('other', 100))
  store.put(entry('old', 5 * 1024 * 1024))
  expect(store.list().map(row => row.toolCallId)).toEqual(['old'])
  store.put(entry('new', 100))
  expect(store.get('old')).toBeUndefined()
  expect(store.get('new')?.stdout.length).toBe(100)
})
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ApprovalLedger } from '@agent-desktop/runtime-pi'
import { createCodingTools } from '../src/coding-tools.ts'

it('durably retains opaque IDs for the same session only', () => {
  const root = mkdtempSync(join(tmpdir(), 'outputs-'))
  try {
    const entry = { toolCallId: '../opaque/id', command: 'node', stdout: '😀中'.repeat(100), stderr: 'tail', exitCode: 0, truncated: false }
    createCommandOutputStore({ root, sessionId: 'a' }).put(entry)
    expect(createCommandOutputStore({ root, sessionId: 'a' }).get(entry.toolCallId)).toEqual(entry)
    expect(createCommandOutputStore({ root, sessionId: 'b' }).get(entry.toolCallId)).toBeUndefined()
  } finally { rmSync(root, { recursive: true, force: true }) }
})

it('pages retained output with Unicode character offsets and continuation', async () => {
  const store = createCommandOutputStore()
  store.put({ toolCallId: 'c', command: 'node', stdout: '😀中abc', stderr: 'err', exitCode: 0, truncated: false })
  const tool = createCodingTools({ workspaceRoot: process.cwd(), ledger: new ApprovalLedger(), outputs: store }).find(t => t.name === 'read_output')!
  const first = await tool.execute('r', { toolCallId: 'c', offset: 0, limit: 2 }, undefined, undefined, {} as never)
  expect(first.details).toMatchObject({ offset: 0, nextOffset: 2, end: false })
  expect(first.content).toEqual([{ type: 'text', text: expect.stringContaining('😀中') }])
  const second = await tool.execute('r2', { toolCallId: 'c', offset: 2, limit: 32768 }, undefined, undefined, {} as never)
  expect(second.details).toMatchObject({ offset: 2, nextOffset: 8, totalCharacters: 8, end: true, stdoutCharacters: 5, stderrCharacters: 3 })
  expect(second.content).toEqual([{ type: 'text', text: expect.stringContaining('abcerr') }])
  await expect(tool.execute('bad', { toolCallId: 'c', offset: -1 }, undefined, undefined, {} as never)).rejects.toThrow(/offset/)
  await expect(tool.execute('bad', { toolCallId: 'c', limit: 32769 }, undefined, undefined, {} as never)).rejects.toThrow(/limit/)
})
it('previews saved command output with head and tail and preserves details', async () => {
  const root = mkdtempSync(join(tmpdir(), 'output-preview-'))
  try {
    const params = { command: 'node', args: ['-e', "process.stdout.write('HEAD' + 'x'.repeat(30000) + 'TAIL')"] }
    const ledger = new ApprovalLedger()
    ledger.approve('long', ApprovalLedger.hash(params))
    const store = createCommandOutputStore()
    const tool = createCodingTools({ workspaceRoot: root, ledger, mode: 'danger-full-access', ticketFor: () => process.execPath, outputs: store }).find(t => t.name === 'exec_command')!
    const result = await tool.execute('long', params, undefined, undefined, {} as never)
    expect(JSON.stringify(result.content)).toContain('omittedCharacters')
    expect(JSON.stringify(result.content)).toContain('TAIL')
    expect(JSON.stringify(result.content).length).toBeLessThan(15000)
    expect(result.details).toMatchObject({ stdout: 'HEAD' + 'x'.repeat(30000) + 'TAIL' })
  } finally { rmSync(root, { recursive: true, force: true }) }
})
it('keeps full inline output when durable storage fails', async () => {
  const root = mkdtempSync(join(tmpdir(), 'output-failure-'))
  try {
    const params = { command: 'node', args: ['-e', "process.stdout.write('x'.repeat(16000))"] }
    const ledger = new ApprovalLedger()
    ledger.approve('failure', ApprovalLedger.hash(params))
    const outputs = { put() { throw new Error('disk full') }, get() { return undefined }, list() { return [] }, clear() {} }
    const tool = createCodingTools({ workspaceRoot: root, ledger, mode: 'danger-full-access', ticketFor: () => process.execPath, outputs }).find(t => t.name === 'exec_command')!
    const result = await tool.execute('failure', params, undefined, undefined, {} as never)
    const text = JSON.stringify(result.content)
    expect(text).toContain('retentionError')
    expect(text).toContain('x'.repeat(16000))
    expect(text).not.toContain('read_output')
    expect(text).not.toContain('previewClipped')
  } finally { rmSync(root, { recursive: true, force: true }) }
})
import { createHash } from 'node:crypto'
import { mkdirSync, symlinkSync, truncateSync, writeFileSync } from 'node:fs'

it('rejects malformed and oversized persisted records before loading them', () => {
  const root = mkdtempSync(join(tmpdir(), 'output-corrupt-'))
  const hash = (text: string) => createHash('sha256').update(text).digest('hex')
  try {
    const dir = join(root, hash('owner'))
    mkdirSync(dir)
    const file = join(dir, hash('c') + '.json')
    writeFileSync(file, JSON.stringify({ toolCallId: 'c', stdout: '', stderr: '' }))
    expect(() => createCommandOutputStore({ root, sessionId: 'owner' }).get('c')).toThrow(/Invalid/)
    truncateSync(file, 32 * 1024 * 1024 + 1)
    expect(() => createCommandOutputStore({ root, sessionId: 'owner' }).get('c')).toThrow(/size/)
  } finally { rmSync(root, { recursive: true, force: true }) }
})

it('rejects linked output storage directories', () => {
  const root = mkdtempSync(join(tmpdir(), 'output-link-'))
  try {
    const target = join(root, 'target')
    mkdirSync(target)
    const linked = join(root, 'linked')
    symlinkSync(target, linked, 'junction')
    expect(() => createCommandOutputStore({ root: linked, sessionId: 'owner' }).put({ toolCallId: 'c', command: 'node', stdout: '', stderr: '', exitCode: 0, truncated: false })).toThrow(/symbolic links/)
  } finally { rmSync(root, { recursive: true, force: true }) }
})

it('reports executor loss separately from recoverable page continuation', async () => {
  const outputs = createCommandOutputStore()
  outputs.put({ toolCallId: 'c', command: 'node', stdout: 'abc', stderr: '', exitCode: 0, truncated: true })
  const tool = createCodingTools({ workspaceRoot: process.cwd(), ledger: new ApprovalLedger(), outputs }).find(t => t.name === 'read_output')!
  const result = await tool.execute('r', { toolCallId: 'c', limit: 1 }, undefined, undefined, {} as never)
  const page = JSON.parse((result.content[0] as { text: string }).text)
  expect(page).toMatchObject({ text: 'a', truncated: true, end: false, nextOffset: 1 })
  expect(page.warning).toContain('超出执行器上限的内容未保留，无法恢复')
})
it('preserves cancellation and captured output when retention fails', async () => {
  const root = mkdtempSync(join(tmpdir(), 'output-cancel-'))
  try {
    const params = { command: 'node', args: ['-e', "process.stdout.write('before-cancel'); setInterval(() => {}, 1000)"] }
    const ledger = new ApprovalLedger()
    ledger.approve('cancel', ApprovalLedger.hash(params))
    const controller = new AbortController()
    const outputs = { put() { throw new Error('disk full') }, get() { return undefined }, list() { return [] }, clear() {} }
    const tool = createCodingTools({ workspaceRoot: root, ledger, mode: 'danger-full-access', ticketFor: () => process.execPath, outputs }).find(t => t.name === 'exec_command')!
    const result = await tool.execute('cancel', params, controller.signal, update => {
      if (JSON.stringify(update).includes('before-cancel')) controller.abort()
    }, {} as never)
    expect(result).toMatchObject({ isError: true, details: { aborted: true, stdout: 'before-cancel' } })
    const text = JSON.stringify(result.content)
    expect(text).toContain('retentionError')
    expect(text).toContain('before-cancel')
    expect(text).not.toContain('read_output')
  } finally { rmSync(root, { recursive: true, force: true }) }
})
