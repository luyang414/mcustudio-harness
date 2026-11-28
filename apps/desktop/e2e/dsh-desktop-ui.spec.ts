import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { expect, test } from '@playwright/test'
import { _electron as electron } from 'playwright'
import type { LocalDshBridge } from '../renderer/src/adapters/desktop-client/transport'
import { stateRootFor } from './state-root'
import { dshSessionId } from '../renderer/src/adapters/desktop-client/session-id'

const here = dirname(fileURLToPath(import.meta.url))
const repo = resolve(here, '../../..')

test('原版附件把文本与图片交给 Pi，重载后仍显示真实文件卡和图像', async () => {
  const root = mkdtempSync(join(tmpdir(), 'mcu-e2e-attachments-'))
  const pixel = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGPgEpH7DwABpAE8k4sOtwAAAABJRU5ErkJggg=='
  const source = '独立的文本附件内容 6148'
  const script = [{ text: '已收到两种附件', expectInput: [source, pixel] }]
  const inherited = Object.fromEntries(Object.entries(process.env).filter((entry): entry is [string, string] => entry[1] !== undefined && entry[0] !== 'ELECTRON_RUN_AS_NODE' && entry[0] !== 'MCUSTUDIO_HOME' && entry[0] !== 'MCU_ELECTRON_PROFILE'))
  const app = await electron.launch({ args: [`--user-data-dir=${join(root, 'profile')}`, join(repo, 'apps', 'desktop'), '--dsh-local-host'], cwd: repo,
    env: { ...inherited, MCU_DESKTOP_E2E: '1', MCU_DESKTOP_DEMO: '', MCU_WORKSPACE_ROOT: root, MCU_HOST_ENTRY: join(here, 'host-entry.mjs'),
      MCU_E2E_VISION: '1', MCU_E2E_SCRIPT: JSON.stringify(script) } })
  const page = await app.firstWindow()
  const view = () => page.evaluate(() => (window as unknown as { localDshHost: LocalDshBridge }).localDshHost.getView())
  const composer = page.locator('[data-composer-card]:visible')
  const input = composer.locator('[data-composer-input][contenteditable="true"]')
  const conversation = page.locator('[data-conversation-session]')
  try {
    await expect.poll(async () => (await view()).snapshot?.session.status).toBe('ready')
    await composer.locator('input[type="file"]').setInputFiles([
      { name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from(source) },
      { name: 'pixel.png', mimeType: 'image/png', buffer: Buffer.from(pixel, 'base64') },
    ])
    await input.fill('读取附件')
    await composer.getByRole('button', { name: /^(发送消息|Send message)$/u }).click({ timeout: 12_000 })
    await expect(conversation.getByText('已收到两种附件', { exact: true })).toBeVisible()
    const history = join(stateRootFor(join(root, 'profile'), root), 'agent')
    const disk = readdirSync(history, { recursive: true, encoding: 'utf8' }).filter(path => path.endsWith('.jsonl'))
      .map(path => readFileSync(join(history, path), 'utf8')).join('\n')
    expect(disk).toContain(source)
    expect(disk).toContain(pixel)
    await page.reload()
    await expect(conversation.getByText('notes.txt', { exact: true })).toBeVisible()
    await expect(conversation.getByText(source, { exact: false })).toHaveCount(0)
    const preview = conversation.getByRole('img', { name: 'pixel.png' })
    await expect(preview).toBeVisible()
    expect(await preview.evaluate(image => (image as HTMLImageElement).naturalWidth)).toBe(1)
  } finally {
    await app.close()
    rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  }
})

test('原版附件卡说明当前模型不接受图片且不会静默发送', async () => {
  const root = mkdtempSync(join(tmpdir(), 'mcu-e2e-text-only-'))
  const inherited = Object.fromEntries(Object.entries(process.env).filter((entry): entry is [string, string] => entry[1] !== undefined && entry[0] !== 'ELECTRON_RUN_AS_NODE' && entry[0] !== 'MCUSTUDIO_HOME' && entry[0] !== 'MCU_ELECTRON_PROFILE'))
  const app = await electron.launch({ args: [`--user-data-dir=${join(root, 'profile')}`, join(repo, 'apps', 'desktop'), '--dsh-local-host'], cwd: repo,
    env: { ...inherited, MCU_DESKTOP_E2E: '1', MCU_DESKTOP_DEMO: '', MCU_WORKSPACE_ROOT: root, MCU_HOST_ENTRY: join(here, 'host-entry.mjs'), MCU_E2E_VISION: '0' } })
  const page = await app.firstWindow()
  const view = () => page.evaluate(() => (window as unknown as { localDshHost: LocalDshBridge }).localDshHost.getView())
  const composer = page.locator('[data-composer-card]:visible')
  try {
    await expect.poll(async () => (await view()).snapshot?.session.status).toBe('ready')
    await composer.locator('input[type="file"]').setInputFiles({
      name: 'pixel.png', mimeType: 'image/png',
      buffer: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGPgEpH7DwABpAE8k4sOtwAAAABJRU5ErkJggg==', 'base64'),
    })
    await expect(composer.getByRole('button', { name: /当前模型不支持图片|current model does not support images/iu })).toBeVisible()
    const input = composer.locator('[data-composer-input][contenteditable="true"]')
    await input.fill('必须连同图片发送')
    await input.press('Enter')
    await expect(input).toContainText('必须连同图片发送')
    expect((await view()).snapshot?.coding?.messages).toEqual([])
  } finally {
    await app.close()
    rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  }
})

test('原版文件与选区引用进入 Pi，重载后可打开历史中的文件', async () => {
  const root = mkdtempSync(join(tmpdir(), 'mcu-e2e-references-'))
  mkdirSync(join(root, 'src'))
  writeFileSync(join(root, 'src', 'build notes.txt'), 'real-reference-file\n' + 'q'.repeat(4001) + '\n')
  writeFileSync(join(root, '.env'), 'not-for-reference\n')
  const inherited = Object.fromEntries(Object.entries(process.env).filter((entry): entry is [string, string] => entry[1] !== undefined && entry[0] !== 'ELECTRON_RUN_AS_NODE' && entry[0] !== 'MCUSTUDIO_HOME' && entry[0] !== 'MCU_ELECTRON_PROFILE'))
  const app = await electron.launch({ args: [`--user-data-dir=${join(root, 'profile')}`, join(repo, 'apps', 'desktop'), '--dsh-local-host'], cwd: repo,
    env: { ...inherited, MCU_DESKTOP_E2E: '1', MCU_DESKTOP_DEMO: '', MCU_WORKSPACE_ROOT: root, MCU_HOST_ENTRY: join(here, 'host-entry.mjs'),
      MCU_E2E_SCRIPT: JSON.stringify([{ text: '已收到文件引用' }, { text: '已收到选中内容', expectInput: ['real-reference-file'] }, { text: '已收到边界引用' }]) } })
  const page = await app.firstWindow()
  const view = () => page.evaluate(() => (window as unknown as { localDshHost: LocalDshBridge }).localDshHost.getView())
  const input = page.locator('[data-composer-input][contenteditable="true"]:visible')
  const options = page.locator('[data-trigger-menu]').getByRole('option')
  try {
    await expect.poll(async () => (await view()).snapshot?.session.status).toBe('ready')
    await input.pressSequentially('@src')
    await expect(options.filter({ hasText: 'src/' })).toBeVisible()
    await input.press('Tab')
    await expect(options.filter({ hasText: 'build notes.txt' })).toBeVisible()
    await options.filter({ hasText: 'build notes.txt' }).click()
    await expect(input).toContainText('build notes.txt')
    await input.press('Enter')
    await expect(page.getByText('已收到文件引用', { exact: true })).toBeVisible()
    await expect.poll(async () => (await view()).snapshot?.coding?.messages.find(message => message.role === 'user')?.blocks)
      .toEqual([expect.objectContaining({ type: 'text', text: '@"src/build notes.txt"' })])
    await page.reload()
    const reference = page.locator('[data-conversation-session]').getByText('build notes.txt', { exact: true })
    await reference.click()
    const preview = page.locator('[data-textpreview-body]:visible')
    await expect(preview).toContainText('real-reference-file')
    await preview.evaluate(element => {
      const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT)
      let match: Node | null
      while ((match = walker.nextNode()) !== null) {
        const offset = match.textContent?.indexOf('real-reference-file') ?? -1
        if (offset < 0) continue
        const range = document.createRange()
        range.setStart(match, offset)
        range.setEnd(match, offset + 'real-reference-file'.length)
        document.getSelection()!.removeAllRanges()
        document.getSelection()!.addRange(range)
        return
      }
      throw new Error('missing file preview text')
    })
    await page.getByRole('button', { name: /^(引用选中内容|Quote selection)$/u }).click({ timeout: 5000 })
    await expect(input.locator('[data-quote-preview]')).toContainText('real-reference-file')
    await input.press('Enter')
    await expect(page.getByText('已收到选中内容', { exact: true })).toBeVisible()
    await expect.poll(async () => (await view()).snapshot?.coding?.messages.filter(message => message.role === 'user').at(-1)?.blocks)
      .toEqual([expect.objectContaining({ type: 'text', text: expect.stringContaining('> real-reference-file') })])
    const selectBoundary = async (length: number) => preview.evaluate((element, count) => {
      const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT)
      let node: Node | null
      while ((node = walker.nextNode()) !== null) {
        const offset = node.textContent?.indexOf('q'.repeat(4001)) ?? -1
        if (offset < 0) continue
        const range = document.createRange()
        range.setStart(node, offset)
        range.setEnd(node, offset + count)
        document.getSelection()!.removeAllRanges()
        document.getSelection()!.addRange(range)
        return
      }
      throw new Error('missing long preview line')
    }, length)
    const quote = page.getByRole('button', { name: /^(引用选中内容|Quote selection)$/u })
    await selectBoundary(4001)
    await expect(quote).toBeDisabled()
    await expect(input.locator('[data-quote-preview]')).toHaveCount(0)
    await selectBoundary(4000)
    await expect(quote).toBeEnabled()
    await quote.click()
    await input.press('Enter')
    await expect(page.getByText('已收到边界引用', { exact: true })).toBeVisible()
    await expect.poll(async () => (await view()).snapshot?.coding?.messages.filter(message => message.role === 'user').at(-1)?.blocks)
      .toEqual([expect.objectContaining({ type: 'text', text: '> ' + 'q'.repeat(4000) })])
  } finally {
    await app.close()
    rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  }
})

test('原版上下文仪表和 /compact 走真实 Pi 会话并继续对话', async () => {
  const root = mkdtempSync(join(tmpdir(), 'mcu-e2e-context-'))
  const profile = join(root, 'profile')
  const agent = join(stateRootFor(profile, root), 'agent')
  mkdirSync(agent, { recursive: true })
  writeFileSync(join(agent, 'settings.json'), JSON.stringify({ compaction: { enabled: false, keepRecentTokens: 100 } }))
  const usage = { input: 1500, output: 30, totalTokens: 1530 }
  const script = [{ text: '第一条回复', usage }, { text: '第二条回复', usage }, { text: '可在磁盘核对的压缩摘要' }, { text: '压缩后继续', usage }]
  const inherited = Object.fromEntries(Object.entries(process.env).filter((entry): entry is [string, string] => entry[1] !== undefined && entry[0] !== 'ELECTRON_RUN_AS_NODE' && entry[0] !== 'MCUSTUDIO_HOME' && entry[0] !== 'MCU_ELECTRON_PROFILE'))
  const app = await electron.launch({ args: [`--user-data-dir=${profile}`, join(repo, 'apps', 'desktop'), '--dsh-local-host'], cwd: repo,
    env: { ...inherited, MCU_DESKTOP_E2E: '1', MCU_DESKTOP_DEMO: '', MCU_WORKSPACE_ROOT: root, MCU_HOST_ENTRY: join(here, 'host-entry.mjs'), MCU_E2E_SCRIPT: JSON.stringify(script) } })
  const page = await app.firstWindow()
  const view = () => page.evaluate(() => (window as unknown as { localDshHost: LocalDshBridge }).localDshHost.getView())
  const input = page.locator('[data-composer-input][contenteditable="true"]:visible')
  const meter = page.getByRole('button', { name: /上下文已用|of context used/u })
  const send = async (text: string) => { await input.fill(text); await input.press('Enter') }
  try {
    await expect.poll(async () => (await view()).snapshot?.session.status).toBe('ready')
    await send('old context '.repeat(350))
    await expect(page.getByText('第一条回复', { exact: true })).toBeVisible()
    await expect.poll(async () => (await view()).snapshot?.coding?.activeTurnId).toBeUndefined()
    await send('recent context '.repeat(60))
    await expect(page.getByText('第二条回复', { exact: true })).toBeVisible()
    await expect.poll(async () => (await view()).snapshot?.coding?.activeTurnId).toBeUndefined()
    await expect(meter).toBeVisible()
    await meter.click()
    await expect(page.getByRole('dialog', { name: /已用|used/iu })).toBeVisible()
    await page.keyboard.press('Escape')
    await send('/compact')
    await expect(page.getByText('已压缩上下文，原始会话历史保留。', { exact: true })).toBeVisible()
    expect((await view()).snapshot?.coding?.contextUsage?.tokens).toBeNull()
    await expect(meter).toHaveCount(0)
    const stateAgent = join(stateRootFor(join(root, 'profile'), root), 'agent')
    const compaction = readdirSync(stateAgent, { recursive: true, encoding: 'utf8' }).filter(path => path.endsWith('.jsonl'))
      .flatMap(path => readFileSync(join(stateAgent, path), 'utf8').split('\n').filter(Boolean).map(line => JSON.parse(line) as Record<string, unknown>))
    expect(compaction).toContainEqual(expect.objectContaining({ type: 'compaction', summary: '可在磁盘核对的压缩摘要' }))
    await expect(page.getByText('第一条回复', { exact: true })).toHaveCount(1)
    await send('继续开发')
    await expect(page.getByText('压缩后继续', { exact: true })).toBeVisible()
    await expect(meter).toBeVisible()
    await page.reload()
    await expect(page.getByText('压缩后继续', { exact: true })).toBeVisible()
    await expect(meter).toBeVisible()
  } finally {
    await app.close()
    rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  }
})

test('原版 DSH 确认真实命令、展示失败与 Diff，再运行通过并独立核对磁盘', async () => {
  const root = mkdtempSync(join(tmpdir(), 'mcu-e2e-coding-'))
  writeFileSync(join(root, 'sum.mjs'), 'export const sum = (a, b) => a - b\n')
  writeFileSync(join(root, 'denied.cjs'), "require('node:fs').writeFileSync('denied.txt','bad')\n")
  writeFileSync(join(root, 'long-running.mjs'), "import { writeFileSync } from 'node:fs'; console.log('started'); setTimeout(() => writeFileSync('late.txt', 'bad'), 30000)\n")
  writeFileSync(join(root, 'sum.test.mjs'), "import { test } from 'node:test'; import assert from 'node:assert/strict'; import { sum } from './sum.mjs'; test('adds', () => assert.equal(sum(2, 3), 5))\n")
  const script = [
    { toolCalls: [{ id: 'denied', name: 'exec_command', arguments: { command: 'node', args: ['denied.cjs'], sandboxMode: 'danger-full-access', justification: '验证拒绝后不执行' } }] },
    { toolCalls: [{ id: 'failing', name: 'exec_command', arguments: { command: 'node', args: ['--test', 'sum.test.mjs'], sandboxMode: 'danger-full-access', justification: 'Node 测试需要创建子进程管道' } }] },
    { toolCalls: [{ id: 'repair', name: 'edit_file', arguments: { path: 'sum.mjs', edits: [{ oldText: 'a - b', newText: 'a + b' }] } }] },
    { toolCalls: [{ id: 'passing', name: 'exec_command', arguments: { command: 'node', args: ['--test', 'sum.test.mjs'], sandboxMode: 'danger-full-access', justification: 'Node 测试需要创建子进程管道' } }] },
    { text: '测试已真实通过。' },
    { toolCalls: [{ id: 'long-running', name: 'exec_command', arguments: { command: 'node', args: ['long-running.mjs'] } }] },
    { text: 'stopped' },
  ]
  const inherited = Object.fromEntries(Object.entries(process.env).filter((entry): entry is [string, string] => entry[1] !== undefined && entry[0] !== 'ELECTRON_RUN_AS_NODE' && entry[0] !== 'MCUSTUDIO_HOME' && entry[0] !== 'MCU_ELECTRON_PROFILE'))
  const app = await electron.launch({ args: [`--user-data-dir=${join(root, 'profile')}`, join(repo, 'apps', 'desktop'), '--dsh-local-host'], cwd: repo,
    env: { ...inherited, MCU_DESKTOP_E2E: '1', MCU_DESKTOP_DEMO: '', MCU_WORKSPACE_ROOT: root, MCU_SANDBOX_MODE: 'danger-full-access',
      MCU_COMMAND_ALLOWLIST: 'node', MCU_HOST_ENTRY: join(here, 'host-entry.mjs'), MCU_E2E_SCRIPT: JSON.stringify(script) } })
  const page = await app.firstWindow()
  const view = () => page.evaluate(() => (window as unknown as { localDshHost: LocalDshBridge }).localDshHost.getView())
  try {
    await expect.poll(async () => (await view()).snapshot?.session.status).toBe('ready')
    expect((await view()).snapshot?.coding?.permissionMode).toBe('workspace-write')
    expect((await view()).snapshot?.enforcement.mode).toBe('workspace-write')
    const input = page.locator('[data-composer-input][contenteditable="true"]:visible')
    const approval = page.locator('[data-approval-key]')
    await input.fill('先验证拒绝不执行，再测试、修复并复测。')
    await input.press('Enter')
    await expect(approval).toContainText('denied.cjs')
    await expect(approval).toContainText('当前用户权限')
    await expect(approval).toContainText('可修改工作区外文件')
    await expect(approval).toContainText('可执行文件：')
    await approval.getByRole('button', { name: /^(拒绝|Reject)$/u }).click()
    await expect(approval).toContainText('sum.test.mjs')
    await expect(approval).toContainText('Node 测试需要创建子进程管道')
    expect(existsSync(join(root, 'denied.txt'))).toBe(false)
    await approval.getByRole('button', { name: /^(允许一次|Allow once)$/u }).click()
    await expect.poll(async () => (await view()).snapshot?.coding?.toolCalls.find(call => call.id === 'failing')?.exitCode).toBe(1)
    await expect(approval).toContainText('sum.test.mjs')
    await expect(page.locator('[data-tool="edit"]')).toContainText('sum.mjs')
    await page.locator('[data-tool="edit"] [role="button"]').first().click()
    await expect(page.locator('[data-tool="edit"]')).toContainText('a + b')
    await approval.getByRole('button', { name: /^(允许一次|Allow once)$/u }).click()
    await expect(page.getByText('测试已真实通过。', { exact: true })).toHaveCount(1)
    const calls = (await view()).snapshot!.coding!.toolCalls
    const toolResults = test.info().outputPath('actual-tool-results.json')
    writeFileSync(toolResults, JSON.stringify(calls, null, 2))
    await test.info().attach('actual-tool-results', { path: toolResults, contentType: 'application/json' })
    expect(calls.find(call => call.id === 'passing')?.exitCode).toBe(0)
    expect((await view()).snapshot?.coding?.permissionMode).toBe('workspace-write')
    expect(readFileSync(join(root, 'sum.mjs'), 'utf8')).toBe('export const sum = (a, b) => a + b\n')
    expect(existsSync(join(root, 'denied.txt'))).toBe(false)
    const terminal = page.locator('[data-sample="bash"]')
    expect(await terminal.count()).toBeGreaterThanOrEqual(3)
    await page.locator('[data-turn-process][aria-expanded="false"]').click()
    const groups = page.locator('button[data-process-activity][aria-expanded="false"]:visible')
    while (await groups.count() > 0) await groups.first().click()
    const firstCommand = terminal.filter({ hasText: 'sum.test.mjs' }).first()
    await expect(firstCommand).toHaveAttribute('data-state', 'error')
    await firstCommand.click()
    await expect(firstCommand.locator('..')).toContainText('执行权限：当前用户权限（无 OS 隔离）')
    await expect(page.getByText(/Expected values to be strictly equal/u).first()).toBeVisible()
    await page.screenshot({ path: test.info().outputPath('dsh-coding-diff-command.png'), scale: 'css' })
    await page.reload()
    await page.locator('[data-turn-process][aria-expanded="false"]').click()
    while (await groups.count() > 0) await groups.first().click()
    await page.locator('[data-tool="edit"] [role="button"]').first().click()
    await expect(page.locator('[data-tool="edit"]')).toContainText('a + b')
    await expect(page.getByText('测试已真实通过。', { exact: true })).toHaveCount(1)
    await input.fill('启动长命令后停止。')
    await input.press('Enter')
    await expect(approval).toContainText('long-running.mjs')
    await expect(approval).toContainText('本次权限：工作区写隔离')
    await approval.getByRole('button', { name: /^(允许一次|Allow once)$/u }).click()
    await expect.poll(async () => (await view()).snapshot?.coding?.toolCalls.find(call => call.id === 'long-running')?.status).toBe('running')
    await expect.poll(async () => (await view()).snapshot?.coding?.toolCalls.find(call => call.id === 'long-running')?.commandOutput?.stdout).toContain('started')
    const runningCard = terminal.filter({ hasText: 'long-running.mjs' })
    await runningCard.click()
    await expect(runningCard.locator('..')).toContainText('执行权限：隔离 partial')
    await expect(page.getByText('started', { exact: true })).toBeVisible()
    expect((await view()).snapshot?.coding?.toolCalls.find(call => call.id === 'long-running')?.exitCode).toBeUndefined()
    await page.getByRole('button', { name: /^(停止生成|Stop generating)$/iu }).click()
    await expect.poll(async () => (await view()).snapshot?.coding?.activeTurnId).toBeUndefined()
    expect(existsSync(join(root, 'late.txt'))).toBe(false)
    const stopped = (await view()).snapshot!.coding!.toolCalls.find(call => call.id === 'long-running')
    expect(stopped?.exitCode).not.toBe(0)
    expect(stopped).toMatchObject({ status: 'cancelled', commandOutput: { stdout: 'started\n' } })
    await page.reload()
    const restored = (await view()).snapshot?.coding?.messages.flatMap(message => message.blocks).find(block => block.type === 'tool-call' && block.toolCallId === 'long-running')
    expect(restored).toMatchObject({ status: 'cancelled', commandOutput: { stdout: 'started\n' } })
  } finally {
    await page.evaluate(async () => {
      const api = (window as unknown as { localDshHost: LocalDshBridge }).localDshHost
      const current = await api.getView()
      const coding = current.snapshot?.coding
      if (current.hostInstanceId !== undefined && coding?.activeTurnId !== undefined) await api.codingAction({ kind: 'abort', context: { hostInstanceId: current.hostInstanceId, workspaceId: coding.workspaceId, sessionId: coding.sessionId }, turnId: coding.activeTurnId })
    }).catch(() => undefined)
    await app.close()
    rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  }
})

test('原版 DSH 入口经隔离的 Host 收发、停止、切换并恢复会话', async () => {
  const info = test.info()
  const root = mkdtempSync(join(tmpdir(), 'mcu-e2e-dsh-'))
  const script = [
    { text: '先读取项目文件。', toolCalls: [{ id: 'read-dsh', name: 'read_file', arguments: { path: 'example.txt' } }] },
    { text: '本地读取完成。' },
    { text: '这段正在生成。', waitForAbort: true },
  ]
  const inherited = Object.fromEntries(Object.entries(process.env).filter(
    (entry): entry is [string, string] => entry[1] !== undefined && entry[0] !== 'ELECTRON_RUN_AS_NODE' && entry[0] !== 'MCUSTUDIO_HOME' && entry[0] !== 'MCU_ELECTRON_PROFILE',
  ))
  writeFileSync(join(root, 'example.txt'), 'real-workspace-file\n')
  const app = await electron.launch({
    args: [`--user-data-dir=${join(root, 'profile')}`, join(repo, 'apps', 'desktop'), '--dsh-local-host'], cwd: repo,
    env: { ...inherited, MCU_DESKTOP_E2E: '1', MCU_DESKTOP_DEMO: '', MCU_WORKSPACE_ROOT: root,
      MCU_SESSION_MODE: 'task', MCU_SANDBOX_MODE: 'read-only', MCU_HOST_ENTRY: join(here, 'host-entry.mjs'),
      MCU_E2E_SCRIPT: JSON.stringify(script) },
  })
  const page = await app.firstWindow()
  const view = () => page.evaluate(() => (window as unknown as { localDshHost: LocalDshBridge }).localDshHost.getView())
  try {
    await expect(page).toHaveURL(/^dsh-local:\/\/app\/index\.html/u)
    const external: string[] = []
    page.on('request', request => { if (/^https?:/u.test(request.url())) external.push(request.url()) })
    await expect(page.locator('[data-slot="sidebar.brand.name"]')).toHaveText('McuStudio Harness')
    await expect(page.locator('script[src="/_desktop/transport.js"]')).toHaveCount(1)
    await expect(page.locator('script[src="/_preview/fixture.js"]')).toHaveCount(0)
    expect(await page.evaluate(() => 'mcuDesktop' in window)).toBe(false)
    expect(await page.evaluate(() => {
      const boot = (window as unknown as { __DSH_BOOT__: { entries: { id: string }[] } }).__DSH_BOOT__
      return boot.entries.map(({ id }) => id)
    })).toEqual(expect.arrayContaining(['@deepseek-ai/dsh-client-ui-chat', '@deepseek-ai/dsh-client-ui-message-feedback', '@deepseek-ai/dsh-client-ui-open-in-app']))
    await expect.poll(async () => (await view()).snapshot?.session.status).toBe('ready')
    const current = (await view()).snapshot!.coding!
    expect(current.permissionMode).toBe('read-only')
    await expect(page.locator('button [data-provider-id="e2e-provider"][data-model-id="e2e-model"]')).toBeVisible()
    await page.getByRole('button', { name: /^(设置|Settings)$/u }).click({ timeout: 5_000 })
    const settings = page.getByRole('dialog', { name: /^(设置|Settings)$/u })
    await expect(settings).not.toContainText(/DSH|DeepSeek|Session Log/u)
    await expect(settings.getByRole('checkbox', { name: /Session Log|Session Log 上传/u })).toHaveCount(0)
    // 原版通用设置行：语言、外观（字号/字体）与运行中 Enter 行为接到本地偏好。
    await expect(settings.getByText(/^(语言|Language)$/u).first()).toBeVisible()
    await expect(settings.getByText(/^(外观|Appearance)$/u).first()).toBeVisible()
    await expect(settings.getByText(/^(繁忙时的发送行为|Send behavior while busy)$/u).first()).toBeVisible()
    // “模型”设置分区已移除：模型选择/推理等级走 composer 菜单，密钥在“提供方”页。
    await expect(settings.getByRole('button', { name: /^(模型|Models)$/u })).toHaveCount(0)
    await expect(settings).not.toContainText(/DSH|DeepSeek|\$DSH_HOME/u)
    // 提供方 section：真实从本地 Host 读取 Pi 提供方列表（不是仅渲染静态标题）。
    await settings.getByRole('button', { name: /^(提供方|Providers)$/u }).click()
    await expect(settings.getByText(/已连接|Connected/u)).toBeVisible()
    await expect(settings.getByText(/自定义服务器|Custom servers/u)).toBeVisible()
    // 至少要出现真实提供方行与「设置密钥」按钮——这要求 providers/call 真正拿到状态。
    await expect(settings.getByRole('button', { name: /^(设置密钥|Set key)$/u }).first()).toBeVisible({ timeout: 8_000 })
    await expect(settings).not.toContainText(/无法读取提供方状态|Could not read provider status/u)
    await settings.getByRole('button', { name: /^(关闭|Close)$/u }).click()
    const session = page.locator('[data-row-key="session:' + dshSessionId(current.workspaceId, current.sessionId) + '"]')
    const input = page.locator('[data-composer-input][contenteditable="true"]:visible')
    const conversation = page.locator('[data-conversation-session]')
    const prompt = '检查本地工作区的文件。'
    await input.fill(prompt)
    await input.press('Enter')
    await expect(conversation.getByText(prompt, { exact: true })).toHaveCount(1)
    await expect(conversation.getByText('本地读取完成。', { exact: true })).toHaveCount(1)
    const tool = conversation.locator('[data-tool="read_file"]')
    await expect(tool).toHaveCount(1)
    await expect.poll(async () => (await view()).snapshot?.coding?.messages).toMatchObject([
      { role: 'user', blocks: [{ type: 'text', text: prompt }] },
      { role: 'assistant', blocks: [
        { type: 'text', text: '先读取项目文件。' },
        { type: 'tool-call', status: 'completed', result: expect.stringContaining('real-workspace-file') },
      ] },
      { role: 'assistant', blocks: [{ type: 'text', text: '本地读取完成。' }] },
    ])
    await expect(page.locator('[data-row-key="session:' + dshSessionId(current.workspaceId, current.sessionId) + '"]')).toContainText(/刚刚|\bnow\b/u, { timeout: 5_000 })
    await page.locator('[data-sidebar-right-expand]').click()
    await page.locator('[data-sidebar-right-guide-entry="files"]').click()
    await page.getByRole('button', { name: 'example.txt', exact: true }).click({ timeout: 5_000 })
    const preview = page.locator('[data-textpreview-body]')
    await expect(preview).toContainText('real-workspace-file', { timeout: 5_000 })
    writeFileSync(join(root, 'example.txt'), 'updated-outside-desktop\n')
    await expect(preview).toContainText('updated-outside-desktop', { timeout: 10_000 })
    const screenshot = info.outputPath('dsh-local-host.png')
    await page.screenshot({ path: screenshot, scale: 'css' })
    await info.attach('DSH 原版界面与本地工具结果', { path: screenshot, contentType: 'image/png' })
    await page.reload()
    await session.click()
    await expect(conversation.getByText(prompt, { exact: true })).toHaveCount(1)
    await expect(conversation.getByText('本地读取完成。', { exact: true })).toHaveCount(1)
    await expect(tool).toHaveCount(1)
    await page.getByRole('button', { name: /^(新建会话|New session)$/iu }).first().click({ timeout: 7_000 })
    await expect.poll(async () => (await view()).snapshot?.coding?.sessionId).not.toBe(current.sessionId)
    const nextSession = (await view()).snapshot!.coding!.sessionId
    await expect(conversation.getByText(prompt, { exact: true })).toHaveCount(0)
    await input.fill('开始后停止')
    await input.press('Enter')
    await expect(conversation.getByText('这段正在生成。', { exact: true })).toBeVisible()
    expect(await page.evaluate(async () => {
      const api = (window as unknown as { localDshHost: LocalDshBridge }).localDshHost
      const view = await api.getView()
      const coding = view.snapshot!.coding!
      try {
        await api.openWorkspace!({ workspaceId: coding.workspaceId,
          context: { hostInstanceId: view.hostInstanceId!, workspaceId: coding.workspaceId, sessionId: coding.sessionId } })
        return 'allowed'
      } catch { return 'rejected' }
    })).toBe('rejected')
    await page.getByRole('button', { name: /^(停止生成|Stop generating)$/iu }).click()
    await expect.poll(async () => (await view()).snapshot?.coding?.activeTurnId).toBeUndefined()
    expect((await view()).snapshot?.coding?.sessionId).toBe(nextSession)
    await session.click()
    await expect.poll(async () => (await view()).snapshot?.coding?.sessionId).toBe(current.sessionId)
    await expect(conversation.getByText('本地读取完成。', { exact: true })).toHaveCount(1)
    await expect(conversation.getByText('开始后停止', { exact: true })).toHaveCount(0)

    let requests = 0
    const canary = createServer((_request, response) => { requests += 1; response.end() })
    await new Promise<void>((ready, reject) => { canary.once('error', reject); canary.listen(0, '127.0.0.1', ready) })
    try {
      const address = canary.address()
      if (address === null || typeof address === 'string') throw new Error('Missing canary address')
      const result = await app.evaluate(async ({ BrowserWindow }, url) => {
        try {
          await BrowserWindow.getAllWindows()[0]!.webContents.session.fetch(url)
          return 'allowed'
        } catch (error) { return String(error) }
      }, 'http://127.0.0.1:' + address.port + '/canary')
      expect(result).toContain('ERR_BLOCKED_BY_CLIENT')
      expect(requests).toBe(0)
    } finally { await new Promise<void>(ready => { canary.close(() => ready()) }) }
    expect(external).toEqual([])
    const secondRoot = mkdtempSync(join(tmpdir(), 'mcu-e2e-second-'))
    try {
      writeFileSync(join(secondRoot, 'second.txt'), 'second-workspace-content\n')
      await app.evaluate(({ dialog }) => { dialog.showOpenDialog = async () => ({ canceled: true, filePaths: [] }) })
      expect(await page.evaluate(async () => {
        const api = (window as unknown as { localDshHost: LocalDshBridge }).localDshHost
        const view = await api.getView()
        return api.pickWorkspace!({ hostInstanceId: view.hostInstanceId!, workspaceId: view.snapshot!.coding!.workspaceId, sessionId: view.snapshot!.coding!.sessionId })
      })).toBeNull()
      expect((await view()).snapshot?.coding?.workspaceRoot).toBe(root)
      await app.evaluate(({ dialog }, chosen) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [chosen] }) }, secondRoot)
      await page.getByRole('button', { name: /^(添加工作区|Add workspace)$/u }).click({ timeout: 5_000 })
      await expect.poll(async () => (await view()).snapshot?.coding?.workspaceRoot).toBe(secondRoot)
      await expect.poll(async () => (await view()).snapshot?.session.status).toBe('ready')
      const second = (await view()).snapshot!.coding!
      // Both workspaces contain a legacy desktop-session. Their DSH cache IDs
      // must differ, including after the add-workspace flow opens its blank.
      expect(second.sessionId).toBe(current.sessionId)
      await expect(conversation).toHaveAttribute('data-conversation-session', dshSessionId(second.workspaceId, second.sessionId))
      expect(second.messages).toEqual([])
      await page.getByRole('button', { name: /^(新建会话|New session)$/iu }).first().click()
      await expect(conversation).toHaveAttribute('data-conversation-session', dshSessionId(second.workspaceId, second.sessionId))
      await expect(page.getByText(/新建会话失败|Failed to create session/u)).toHaveCount(0)
      const denied = await page.evaluate(async (previous) => {
        const api = (window as unknown as { localDshHost: LocalDshBridge }).localDshHost
        const current = await api.getView()
        const coding = current.snapshot!.coding!
        const attempts = await Promise.allSettled([
          api.workspaceFiles!({ kind: 'stat', path: 'example.txt', context: previous }),
          api.openWorkspace!({ path: 'C:/unselected-directory', context: { hostInstanceId: current.hostInstanceId!, workspaceId: coding.workspaceId, sessionId: coding.sessionId } }),
        ])
        return attempts.map(result => result.status)
      }, { hostInstanceId: (await view()).hostInstanceId!, workspaceId: current.workspaceId, sessionId: current.sessionId })
      expect(denied).toEqual(['rejected', 'rejected'])
      await expect(conversation.getByText(prompt, { exact: true })).toHaveCount(0)
      await expect(page.locator('[data-textpreview-body]:visible').filter({ hasText: 'updated-outside-desktop' })).toHaveCount(0)
      await expect(page.getByText(secondRoot.split(/[\\/]/u).at(-1)!, { exact: true }).first()).toBeVisible()
      await page.keyboard.press('Control+Alt+p')
      await page.getByRole('button', { name: 'second.txt', exact: true }).click({ timeout: 5_000 })
      await expect(page.locator('[data-textpreview-body]:visible')).toContainText('second-workspace-content')
      await page.reload()
      await expect.poll(async () => (await view()).snapshot?.coding?.workspaceRoot).toBe(secondRoot)
      await expect(conversation).toHaveAttribute('data-conversation-session', dshSessionId(second.workspaceId, second.sessionId))
      await expect(conversation.getByText(prompt, { exact: true })).toHaveCount(0)
      const originalWorkspace = page.locator('[data-row-key="workspace:' + current.workspaceId + '"]')
      await originalWorkspace.hover()
      await originalWorkspace.getByRole('button', { name: /新建会话|New session in/iu }).click({ timeout: 5_000 })
      await expect.poll(async () => (await view()).snapshot?.coding?.workspaceRoot).toBe(root)
    } finally { rmSync(secondRoot, { recursive: true, force: true }) }
  } finally {
    await page.evaluate(async () => {
      const api = (window as unknown as { localDshHost: LocalDshBridge }).localDshHost
      const view = await api.getView()
      const coding = view.snapshot?.coding
      if (view.hostInstanceId !== undefined && coding?.activeTurnId !== undefined) {
        await api.codingAction({ kind: 'abort', context: { hostInstanceId: view.hostInstanceId, workspaceId: coding.workspaceId, sessionId: coding.sessionId }, turnId: coding.activeTurnId })
      }
    }).catch(() => undefined)
    await app.close()
    rmSync(root, { recursive: true, force: true })
  }
})
