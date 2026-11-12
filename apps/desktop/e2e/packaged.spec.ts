import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { expect, test } from '@playwright/test'
import { _electron as electron } from 'playwright'
import type { LocalDshBridge } from '../renderer/src/adapters/desktop-client/transport'
import { dshSessionId } from '../renderer/src/adapters/desktop-client/session-id'

const here = dirname(fileURLToPath(import.meta.url))
const output = resolve(here, '../../../dist/desktop')
const installer = join(output, 'Agent-Desktop-Setup-0.0.0-x64.exe')
const cleanEnv = () => Object.fromEntries(Object.entries(process.env).filter(
  (entry): entry is [string, string] => entry[1] !== undefined
    && !/^(?:MCU_|COMMAND_GO_|DSH_|ELECTRON_RUN_AS_NODE$|NODE_OPTIONS$)/iu.test(entry[0]),
))

test('Windows 安装后默认打开 DSH，保留凭据，运行终端和 Coding，新增工作区不串会话', async () => {
  test.skip(process.platform !== 'win32', '需要 Windows x64 安装包')
  test.setTimeout(180_000)
  expect(existsSync(installer), '先运行 pnpm desktop:pack:win').toBe(true)
  const root = mkdtempSync(join(tmpdir(), 'mcu-installed-desktop-'))
  const installed = join(root, 'installed')
  const workspace = join(root, 'workspace')
  const profile = join(root, 'profile')
  mkdirSync(workspace)
  const exe = join(installed, 'Agent Desktop.exe')
  const resources = join(installed, 'resources')
  const uninstall = join(installed, 'Uninstall Agent Desktop.exe')
  const sample = 'packaged-local-test-placeholder'
  const start = (overrides: Record<string, string> = {}) => electron.launch({
    executablePath: exe,
    args: [`--user-data-dir=${profile}`],
    cwd: root,
    env: { ...cleanEnv(), MCU_DESKTOP_E2E: '1', MCU_WORKSPACE_ROOT: workspace, ...overrides },
  })
  try {
    const result = spawnSync(installer, ['/S', `/D=${installed}`], { cwd: root, env: cleanEnv(), timeout: 90_000 })
    expect(result.error?.message ?? '').toBe('')
    expect(result.status).toBe(0)
    await expect.poll(() => existsSync(exe)).toBe(true)
    expect(readFileSync(join(resources, 'THIRD_PARTY_NOTICES.md'), 'utf8')).toContain('Copyright (c) 2026 DeepSeek')
    expect(existsSync(join(resources, 'LICENSES', 'Montserrat-OFL.txt'))).toBe(true)
    const app = await start()
    try {
      const page = await app.firstWindow()
      const view = () => page.evaluate(() => (window as unknown as { localDshHost: LocalDshBridge }).localDshHost.getView())
      await expect(page).toHaveURL('dsh-local://app/index.html')
      expect(await app.evaluate(({ app: electronApp }) => electronApp.isPackaged)).toBe(true)
      expect(await page.evaluate(() => 'mcuDesktop' in window)).toBe(false)
      await expect.poll(async () => (await view()).snapshot?.coding?.model?.configured).toBe(false)
      await page.getByRole('button', { name: /^(设置|Settings)$/u }).click()
      const settings = page.getByRole('dialog', { name: /^(设置|Settings)$/u })
      await settings.getByRole('button', { name: /^(模型|Models)$/u }).click()
      const password = settings.locator('input[type=password]')
      await expect(password).toBeVisible()
      await password.fill(sample)
      await settings.getByRole('button', { name: /^(保存|Apply)$/u }).click()
      await expect.poll(async () => (await view()).snapshot?.coding?.model).toMatchObject({
        configured: true, modelId: 'deepseek/deepseek-v4.1-flash', providerId: 'command-go',
      })
      expect(JSON.stringify(await view())).not.toContain(sample)
      await settings.getByRole('button', { name: /^(关闭|Close)$/u }).click()

      await page.getByRole('button', { name: /^(打开右侧边栏|Open right sidebar)$/u }).click()
      await page.locator('[data-sidebar-right-guide-entry=terminal] button').first().click()
      const terminal = page.locator('[data-sidebar-terminal]')
      await expect(terminal.locator('.xterm-rows')).toContainText(workspace)
      await terminal.locator('textarea.xterm-helper-textarea').focus()
      await page.keyboard.insertText('set PRODUCT_MARKER=INSTALLED & echo %PRODUCT_MARKER%')
      await page.keyboard.press('Enter')
      await page.keyboard.insertText('echo PTY_%PRODUCT_MARKER%')
      await page.keyboard.press('Enter')
      await expect(terminal.locator('.xterm-rows')).toContainText('PTY_INSTALLED')
    } finally { await app.close() }
    const credentials = join(profile, 'credentials')
    const entries = readdirSync(credentials)
    expect(entries).toHaveLength(1)
    expect(readFileSync(join(credentials, entries[0]!)).includes(Buffer.from(sample))).toBe(false)
    const reopened = await start()
    try {
      const page = await reopened.firstWindow()
      await expect.poll(() => page.evaluate(async () =>
        (await (window as unknown as { localDshHost: LocalDshBridge }).localDshHost.getView()).snapshot?.coding?.model?.configured)).toBe(true)
    } finally { await reopened.close() }

    // Exercise the installed utility process and the real HTTP, tool and file paths.
    // The local provider supplies deterministic replies; no vendor API is contacted.
    writeFileSync(join(workspace, 'sum.mjs'), 'export const sum = (a, b) => a - b\n')
    writeFileSync(join(workspace, 'sum.test.mjs'), "import { test } from 'node:test'; import assert from 'node:assert/strict'; import { sum } from './sum.mjs'; test('adds', () => assert.equal(sum(2, 3), 5))\n")
    const nodeArgs = ['--test', '--test-isolation=none', 'sum.test.mjs']
    expect(spawnSync(process.execPath, nodeArgs, { cwd: workspace }).status).toBe(1)
    const tool = (id: string, name: string, args: object) => ({
      tool_calls: [{ index: 0, id, type: 'function', function: { name, arguments: JSON.stringify(args) } }],
    })
    const command = { command: 'node', args: nodeArgs }
    const deltas = [
      tool('pack-failed-test', 'exec_command', command),
      tool('pack-edit', 'edit_file', { path: 'sum.mjs', edits: [{ oldText: 'a - b', newText: 'a + b' }] }),
      tool('pack-passed-test', 'exec_command', command),
      { content: '安装版项目测试通过。' },
    ]
    let requests = 0
    const server = createServer((request, response) => {
      request.resume()
      request.once('end', () => {
        const delta = deltas[requests++]
        if (request.url !== '/v1/chat/completions' || delta === undefined) { response.writeHead(404).end(); return }
        const chunk = { id: 'packaged-provider', object: 'chat.completion.chunk', created: 1, model: 'packaged-test' }
        const frame = (value: object, reason: string | null) => 'data: ' + JSON.stringify({
          ...chunk, choices: [{ index: 0, delta: value, finish_reason: reason }],
        }) + '\n\n'
        response.writeHead(200, { 'Content-Type': 'text/event-stream' })
        response.end(frame({ role: 'assistant', ...delta }, null) + frame({}, 'tool_calls' in delta ? 'tool_calls' : 'stop') + 'data: [DONE]\n\n')
      })
    })
    await new Promise<void>((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve) })
    try {
      const address = server.address()
      if (address === null || typeof address === 'string') throw new Error('No local model endpoint')
      const codingApp = await start({
        MCU_MODEL_PROVIDER: 'packaged-provider', MCU_MODEL_ID: 'packaged-test', MCU_MODEL_API: 'openai-completions',
        MCU_MODEL_BASE_URL: `http://127.0.0.1:${address.port}/v1`, MCU_MODEL_API_KEY: sample, MCU_COMMAND_ALLOWLIST: 'node',
      })
      try {
        const page = await codingApp.firstWindow()
        const view = () => page.evaluate(() => (window as unknown as { localDshHost: LocalDshBridge }).localDshHost.getView())
        await expect.poll(async () => (await view()).snapshot?.session.status).toBe('ready')
        const composer = page.locator('[data-composer-input][contenteditable=true]:visible')
        const approval = page.locator('[data-approval-key]')
        const approve = () => approval.getByRole('button', { name: /^(允许一次|Allow once)$/u }).click()
        await composer.fill('运行项目测试，修复失败，再复测。')
        await composer.press('Enter')
        await expect(approval).toContainText('sum.test.mjs')
        await approve()
        await expect.poll(async () => (await view()).snapshot?.coding?.toolCalls.find(call => call.id === 'pack-failed-test')?.exitCode).toBe(1)
        await expect(page.locator('[data-tool="edit"]')).toContainText('sum.mjs')
        await expect(approval).toContainText('sum.test.mjs')
        await approve()
        await expect(page.getByText('安装版项目测试通过。', { exact: true })).toBeVisible()
        expect((await view()).snapshot?.coding?.toolCalls.find(call => call.id === 'pack-passed-test')?.exitCode).toBe(0)
        expect(requests).toBe(4)
        expect(readFileSync(join(workspace, 'sum.mjs'), 'utf8')).toBe('export const sum = (a, b) => a + b\n')
        expect(spawnSync(process.execPath, nodeArgs, { cwd: workspace }).status).toBe(0)

        const first = (await view()).snapshot!.coding!
        const emptyWorkspace = join(root, 'empty-project')
        mkdirSync(emptyWorkspace)
        await codingApp.evaluate(({ dialog }, path) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path] }) }, emptyWorkspace)
        await page.getByRole('button', { name: /^(添加工作区|Add workspace)$/u }).click()
        await expect.poll(async () => (await view()).snapshot?.coding?.workspaceRoot).toBe(emptyWorkspace)
        await expect.poll(async () => (await view()).snapshot?.session.status).toBe('ready')
        const empty = (await view()).snapshot!.coding!
        expect(empty.sessionId).toBe(first.sessionId)
        expect(empty.messages).toEqual([])
        const conversation = page.locator('[data-conversation-session]')
        await expect(conversation).toHaveAttribute('data-conversation-session', dshSessionId(empty.workspaceId, empty.sessionId))
        await expect(conversation.getByText('安装版项目测试通过。', { exact: true })).toHaveCount(0)
        await page.getByRole('button', { name: /^(新建会话|New session)$/iu }).first().click()
        await expect(page.getByText(/新建会话失败|Failed to create session/u)).toHaveCount(0)
        await page.reload()
        await expect(conversation).toHaveAttribute('data-conversation-session', dshSessionId(empty.workspaceId, empty.sessionId))
        const original = page.locator('[data-row-key="workspace:' + first.workspaceId + '"]')
        await original.hover()
        await original.getByRole('button', { name: /新建会话|New session in/iu }).click()
        await expect.poll(async () => (await view()).snapshot?.coding?.workspaceRoot).toBe(workspace)
        const prior = page.locator('[data-row-key="session:' + dshSessionId(first.workspaceId, first.sessionId) + '"]')
        await prior.click()
        await expect(conversation.getByText('安装版项目测试通过。', { exact: true })).toBeVisible()
        expect(requests).toBe(4)
      } finally { await codingApp.close() }
    } finally { await new Promise<void>(resolve => server.close(() => resolve())) }
  } finally {
    if (existsSync(uninstall)) {
      const result = spawnSync(uninstall, ['/S'], { cwd: root, env: cleanEnv(), timeout: 60_000 })
      expect(result.status).toBe(0)
      await expect.poll(() => existsSync(exe)).toBe(false)
    }
    rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  }
})
