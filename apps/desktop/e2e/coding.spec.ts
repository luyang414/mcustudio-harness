/** Coding S1 E2E：真实窗口 + 真实 Host 端口/工具/进程，只在 provider 边界使用固定脚本。 */

import { mkdtempSync, readFileSync, rmSync, writeFileSync, mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { expect, test } from '@playwright/test'
import { _electron as electron, type ElectronApplication, type Page } from 'playwright'
import type { CodingMessageView } from '@agent-desktop/desktop-protocol'

const here = dirname(fileURLToPath(import.meta.url))
const repoRoot = resolve(here, '../../..')
const HOST_ENTRY = join(here, 'host-entry.mjs')

interface View {
  readonly connection: string
  readonly hostInstanceId?: string
  readonly snapshot?: {
    readonly session: { readonly status: string; readonly mode?: string; readonly error?: string }
    readonly runState?: string
    readonly pending: readonly { readonly id: string; readonly runId: string; readonly toolName: string }[]
    readonly coding?: {
      readonly workspaceRoot: string
      readonly messages: readonly CodingMessageView[]
      readonly toolCalls: readonly { readonly name: string; readonly status: string; readonly exitCode?: number }[]
    }
  }
}
interface DesktopApi {
  getView(): Promise<View>
  onView(listener: (view: View) => void): () => void
  restartHost(): Promise<boolean>
  prompt(text: string): Promise<boolean>
  decide(input: { runId: string; approvalId: string; decision: 'approved' | 'denied'; hostInstanceId?: string }): Promise<boolean>
}

function baseEnv(extra: Record<string, string>): Record<string, string> {
  const inherited = Object.fromEntries(
    Object.entries(process.env).filter(
      (entry): entry is [string, string] => entry[1] !== undefined && entry[0] !== 'ELECTRON_RUN_AS_NODE' && entry[0] !== 'MCUSTUDIO_HOME' && entry[0] !== 'MCU_ELECTRON_PROFILE',
    ),
  )
  return { ...inherited, MCU_DESKTOP_E2E: '1', MCU_COMMAND_ALLOWLIST: 'node', ...extra }
}

async function launch(extra: Record<string, string>): Promise<{ app: ElectronApplication; page: Page }> {
  const app = await electron.launch({ args: [`--user-data-dir=${test.info().outputPath('profile')}`, join(repoRoot, 'apps', 'desktop'), '--compat-desktop'], cwd: repoRoot, env: baseEnv(extra) })
  const page = await app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  return { app, page }
}

const view = (page: Page): Promise<View> =>
  page.evaluate(() => (window as unknown as { mcuDesktop: DesktopApi }).mcuDesktop.getView())

function project(): string {
  const root = mkdtempSync(join(tmpdir(), 'mcu-e2e-coding-'))
  mkdirSync(join(root, 'src'), { recursive: true })
  writeFileSync(join(root, 'src', 'app.js'), 'export const value = 1\n', 'utf8')
  writeFileSync(join(root, 'test.mjs'), [
    "import { readFileSync } from 'node:fs'",
    "const text = readFileSync(new URL('./src/app.js', import.meta.url), 'utf8')",
    "if (!text.includes('value = 2')) process.exit(1)",
    "console.log('ok')",
    '',
  ].join('\n'), 'utf8')
  return root
}

test('S5：用户终端打开、输入并看到真实输出', async () => {
  const root = mkdtempSync(join(tmpdir(), 'mcu-e2e-terminal-'))
  const { app, page } = await launch({
    MCU_WORKSPACE_ROOT: root,
    MCU_DESKTOP_DEMO: '',
    MCU_SESSION_MODE: 'coding',
    MCU_HOST_ENTRY: HOST_ENTRY,
    MCU_E2E_SCRIPT: JSON.stringify([{ text: 'ok' }]),
  })
  try {
    await expect.poll(async () => (await view(page)).snapshot?.session.status).toBe('ready')
    await page.getByRole('button', { name: '打开终端' }).click()
    await expect(page.locator('.coding-terminal')).toBeVisible()
    await page.locator('.coding-panel input[placeholder="输入命令，Enter 发送"]').fill('echo terminal-ok')
    await page.keyboard.press('Enter')
    await expect(page.locator('.coding-terminal')).toContainText('terminal-ok')
  } finally {
    await app.close()
    rmSync(root, { recursive: true, force: true })
  }
})

test('S1：真实窗口完成读 → 改 → 命令批准 → 测试通过', async () => {
  const root = project()
  const script = [
    { toolCalls: [{ id: 'read-1', name: 'read_file', arguments: { path: 'src/app.js' } }] },
    {
      toolCalls: [{
        id: 'edit-1',
        name: 'edit_file',
        arguments: { path: 'src/app.js', edits: [{ oldText: 'value = 1', newText: 'value = 2' }] },
      }],
    },
    { toolCalls: [{ id: 'exec-1', name: 'exec_command', arguments: { command: 'node', args: ['test.mjs'] } }] },
    { text: '完成' },
  ]
  const { app, page } = await launch({
    MCU_WORKSPACE_ROOT: root,
    MCU_DESKTOP_DEMO: '',
    MCU_SESSION_MODE: 'coding',
    MCU_HOST_ENTRY: HOST_ENTRY,
    MCU_E2E_SCRIPT: JSON.stringify(script),
  })
  try {
    await expect.poll(async () => (await view(page)).snapshot?.session.mode).toBe('coding')
    await expect.poll(async () => (await view(page)).snapshot?.session.status).toBe('ready')
    await expect.poll(() => page.locator('.coding-file').count()).toBeGreaterThan(0)
    await page.locator('.coding-file-directory').filter({ hasText: 'src' }).click()
    await page.locator('.coding-file').filter({ hasText: 'app.js' }).click()
    await expect(page.locator('.coding-preview-lines')).toContainText('value = 1')

    expect(await page.evaluate(() => (window as unknown as { mcuDesktop: DesktopApi }).mcuDesktop.prompt('修复并运行测试'))).toBe(true)

    await expect.poll(async () => (await view(page)).snapshot?.pending.length ?? 0).toBe(1)
    const pending = (await view(page)).snapshot?.pending[0]
    expect(pending?.toolName).toBe('exec_command')
    await page.locator('[data-decision="approved"]').click()

    await expect.poll(() => readFileSync(join(root, 'src', 'app.js'), 'utf8')).toContain('value = 2')
    await expect.poll(async () => (await view(page)).snapshot?.runState).toBe('idle')
    const current = await view(page)
    expect(current.snapshot?.coding?.toolCalls.find((call) => call.name === 'exec_command')?.exitCode).toBe(0)
    expect(await page.locator('[data-tool-call]').count()).toBeGreaterThan(0)
  } finally {
    await app.close()
    rmSync(root, { recursive: true, force: true })
  }
})

test('DSH 消息协议：流式内容、工具顺序和历史穿过 Electron IPC', async () => {
  const root = project()
  const script = [
    { text: '先读取文件。', toolCalls: [{ id: 'read-sequence', name: 'read_file', arguments: { path: 'src/app.js' } }] },
    { text: '读取完成。' },
  ]
  const { app, page } = await launch({
    MCU_WORKSPACE_ROOT: root,
    MCU_DESKTOP_DEMO: '',
    MCU_SESSION_MODE: 'coding',
    MCU_HOST_ENTRY: HOST_ENTRY,
    MCU_E2E_SCRIPT: JSON.stringify(script),
  })
  try {
    await expect.poll(async () => (await view(page)).snapshot?.session.status).toBe('ready')
    const run = await page.evaluate(async () => {
      const api = (window as unknown as { mcuDesktop: DesktopApi }).mcuDesktop
      return new Promise<{ messages: readonly CodingMessageView[]; streamedIds: string[] }>((done, reject) => {
        const streamed = new Set<string>()
        const off = api.onView((view) => {
          const messages = view.snapshot?.coding?.messages ?? []
          for (const message of messages) {
            if (message.state === 'streaming' && message.blocks.some((block) => block.type === 'text' && block.text)) streamed.add(message.id)
          }
          if (view.snapshot?.runState === 'idle' && messages.length === 3 && messages[2]?.state === 'complete') {
            off()
            done({ messages, streamedIds: [...streamed] })
          }
        })
        void api.prompt('检查文件').then((accepted) => {
          if (!accepted) { off(); reject(new Error('prompt rejected')) }
        }, reject)
      })
    })
    expect(run.messages).toMatchObject([
      { role: 'user', blocks: [{ type: 'text', text: '检查文件' }] },
      { role: 'assistant', blocks: [
        { type: 'text', text: '先读取文件。' },
        { type: 'tool-call', toolCallId: 'read-sequence', status: 'completed', result: expect.stringContaining('value = 1') },
      ] },
      { role: 'assistant', blocks: [{ type: 'text', text: '读取完成。' }] },
    ])
    expect(run.streamedIds).toEqual(run.messages.filter((message) => message.role === 'assistant').map((message) => message.id))

    const instance = (await view(page)).hostInstanceId
    expect(await page.evaluate(() => (window as unknown as { mcuDesktop: DesktopApi }).mcuDesktop.restartHost())).toBe(true)
    await expect.poll(async () => (await view(page)).hostInstanceId).not.toBe(instance)
    await expect.poll(async () => (await view(page)).snapshot?.coding?.messages).toEqual(run.messages)
  } finally {
    await app.close()
    rmSync(root, { recursive: true, force: true })
  }
})
