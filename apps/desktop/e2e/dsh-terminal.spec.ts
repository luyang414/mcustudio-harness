import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { expect, test } from '@playwright/test'
import { _electron as electron } from 'playwright'
import type { LocalDshBridge } from '../renderer/src/adapters/desktop-client/transport'

const here = dirname(fileURLToPath(import.meta.url))
const repo = resolve(here, '../../..')

test('原版终端使用真实 PTY，重载保留进程与屏幕，关闭后停止进程', async () => {
  test.skip(process.platform !== 'win32', 'Windows ConPTY 验收')
  const root = mkdtempSync(join(tmpdir(), 'mcu-e2e-terminal-'))
  const inherited = Object.fromEntries(Object.entries(process.env).filter((entry): entry is [string, string] => entry[1] !== undefined && entry[0] !== 'ELECTRON_RUN_AS_NODE' && entry[0] !== 'MCUSTUDIO_HOME' && entry[0] !== 'MCU_ELECTRON_PROFILE'))
  const app = await electron.launch({ args: [`--user-data-dir=${join(root, 'profile')}`, join(repo, 'apps', 'desktop'), '--dsh-local-host'], cwd: repo,
    env: { ...inherited, MCU_DESKTOP_E2E: '1', MCU_WORKSPACE_ROOT: root, MCU_HOST_ENTRY: join(here, 'host-entry.mjs'),
      COMMAND_GO_API_KEY: 'terminal-isolation-test-value' } })
  const page = await app.firstWindow()
  const terminal = page.locator('[data-sidebar-terminal]:visible')
  const input = terminal.locator('textarea.xterm-helper-textarea')
  const screen = terminal.locator('.xterm-rows')
  const send = async (command: string) => {
    await input.focus()
    await page.keyboard.insertText(command)
    await page.keyboard.press('Enter')
  }
  try {
    await expect(page.locator('[data-composer-input]:visible')).toBeVisible()
    await page.getByRole('button', { name: /^(打开右侧边栏|Open right sidebar)$/u }).click()
    await page.locator('[data-sidebar-right-guide-entry=terminal] button').first().click()
    await expect(input).toBeAttached({ timeout: 8_000 })
    await expect.poll(async () => await terminal.locator('.xterm-rows').textContent()).toContain(root)
    await send('set TERMINAL_LIFETIME=kept_217')
    await send('echo PTY_%TERMINAL_LIFETIME%')
    await expect(screen).toContainText('PTY_kept_217')
    await send('if not defined COMMAND_GO_API_KEY (echo CLEAN_ENV_314) else (echo INHERITED_SECRET)')
    await expect(terminal.locator('.xterm-rows')).toContainText(/CLEAN_ENV_314\s*[A-Z]:/u)
    await page.getByRole('button', { name: /^(收起右侧边栏|Collapse right sidebar)$/u }).click()
    await expect(terminal).toHaveCount(0)
    await page.getByRole('button', { name: /^(打开右侧边栏|Open right sidebar)$/u }).click()
    await expect(screen).toContainText('PTY_kept_217')
    await page.reload()
    await expect(input).toBeAttached()
    await expect(screen).toContainText('PTY_kept_217')
    await send('echo RECONNECTED_%TERMINAL_LIFETIME%')
    await expect(screen).toContainText('RECONNECTED_kept_217')
    await send("node -e \"console.log('INTERRUPT_'+'READY'); setInterval(()=>{},1000)\"")
    await expect(screen).toContainText('INTERRUPT_READY')
    await page.keyboard.press('Control+c')
    await send('echo RESUMED_%TERMINAL_LIFETIME%')
    await expect(screen).toContainText('RESUMED_kept_217')
    await send('node -e "console.log(\'CHILD_\'+\'READY\');setTimeout(() => require(\'fs\').writeFileSync(\'late.txt\',\'orphan\'), 4000)"')
    await expect(screen).toContainText('CHILD_READY')
    await page.getByRole('tab', { name: /cmd/iu }).getByRole('button', { name: /^(关闭|Close)$/u }).click()
    await expect(input).toHaveCount(0)
    await new Promise(resolve => setTimeout(resolve, 4500))
    expect(existsSync(join(root, 'late.txt'))).toBe(false)
    // Fill one session's visible terminal list, then use another session in the
    // same workspace. Invisible terminals must not exhaust its capacity.
    await page.evaluate(async () => {
      const api = (window as unknown as { localDshHost: LocalDshBridge }).localDshHost
      const original = await api.getView()
      const first = original.snapshot!.coding!
      const context = { hostInstanceId: original.hostInstanceId!, workspaceId: first.workspaceId, sessionId: first.sessionId }
      const create = (sessionId: string, id: string) => api.userTerminal!({ kind: 'create', workspaceId: first.workspaceId, sessionId, id, request: { cols: 80, rows: 24 } })
      for (let i = 0; i < 12; i++) await create(first.sessionId, `filled-${i}`)
      const second = await api.codingAction({ kind: 'createSession', context })
      await create(second.sessionId, 'independent')
      const listed = await api.userTerminal!({ kind: 'list', workspaceId: first.workspaceId, sessionId: second.sessionId }) as { id: string }[]
      if (listed.length !== 1 || listed[0]?.id !== 'independent') throw new Error('terminal scope leaked')
    })
  } finally {
    await app.close()
    rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  }
})
