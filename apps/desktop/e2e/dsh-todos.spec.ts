import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { expect, test } from '@playwright/test'
import { _electron as electron } from 'playwright'
import type { LocalDshBridge } from '../renderer/src/adapters/desktop-client/transport'
import { stateRootFor } from './state-root'

const here = dirname(fileURLToPath(import.meta.url))
const repo = resolve(here, '../../..')

/**
 * 原版 DSH「任务」面板（TodoDock）：真实 Electron + 可控 Pi provider。
 * 模型调用 todo_write 后，Host 把完整列表投影到 session projection；
 * 面板显示状态计数，展开后显示每一项，并随会话快照保留。
 */
test('todo_write 驱动原版任务面板显示真实清单', async ({ browserName: _browserName }, testInfo) => {
  test.setTimeout(120_000)
  const root = mkdtempSync(join(tmpdir(), 'mcu-dsh-todos-'))
  const stateRoot = stateRootFor(join(root, 'profile'), root)
  mkdirSync(join(stateRoot, 'config'), { recursive: true })
  writeFileSync(join(stateRoot, 'config', 'permissions.json'), JSON.stringify({ mode: 'danger-full-access' }))
  const inherited = Object.fromEntries(Object.entries(process.env).filter((entry): entry is [string, string] =>
    entry[1] !== undefined && !/^(?:ELECTRON_RUN_AS_NODE|MCU_|MCUSTUDIO_HOME|COMMAND_GO_)/u.test(entry[0])))
  const script = [
    { toolCalls: [{ id: 'todo-1', name: 'todo_write', arguments: {
      todos: [
        { content: '检查源码', status: 'completed' },
        { content: '修改实现', status: 'in_progress' },
        { content: '运行测试', status: 'pending' },
      ],
    } }] },
    { text: '任务清单已更新' },
  ]
  const app = await electron.launch({ args: [`--user-data-dir=${join(root, 'profile')}`, join(repo, 'apps/desktop'), '--dsh-local-host'], cwd: repo,
    env: { ...inherited, MCU_DESKTOP_E2E: '1', MCU_WORKSPACE_ROOT: root, MCU_HOST_ENTRY: join(here, 'host-entry.mjs'), MCU_E2E_SCRIPT: JSON.stringify(script) } })
  const page = await app.firstWindow()
  const errors: string[] = []
  page.on('pageerror', error => errors.push(error.message))
  const view = () => page.evaluate(() => (window as unknown as { localDshHost: LocalDshBridge }).localDshHost.getView())
  try {
    await expect.poll(async () => (await view()).snapshot?.session.status).toBe('ready')
    const input = page.locator('[data-composer-card]:visible [data-composer-input][contenteditable="true"]')
    await input.fill('执行多步任务')
    await input.press('Enter')

    const panel = page.locator('[data-testid="todo-panel"]')
    await expect(panel).toBeVisible({ timeout: 30_000 })
    await expect(panel).toContainText('任务')
    await expect(panel).toContainText('1 已完成')
    await expect(panel).toContainText('1 进行中')
    await expect(panel).toContainText('1 待处理')
    await panel.getByRole('button').click()
    await expect(panel.locator('li')).toHaveCount(3)
    await expect(panel.getByText('检查源码', { exact: true })).toBeVisible()
    await expect(panel.getByText('修改实现', { exact: true })).toBeVisible()
    await expect(panel.getByText('运行测试', { exact: true })).toBeVisible()
    await expect.poll(async () => (await view()).snapshot?.coding?.todos?.length ?? 0).toBe(3)
    await expect(page.getByText('任务清单已更新', { exact: true })).toBeVisible({ timeout: 30_000 })
    await app.evaluate(({ BrowserWindow }) => { BrowserWindow.getAllWindows()[0]?.setContentSize(1024, 768) })
    await expect(panel).toBeVisible()
    const box = await panel.boundingBox()
    expect(box).not.toBeNull()
    expect(box!.x).toBeGreaterThanOrEqual(0)
    expect(box!.x + box!.width).toBeLessThanOrEqual(1024)
    await page.screenshot({ path: testInfo.outputPath('todo-panel.png') })
    expect(errors).toEqual([])
  } catch (error) {
    await testInfo.attach('body', { body: await page.locator('body').innerText().catch(() => '(page closed)'), contentType: 'text/plain' })
    await page.screenshot({ path: testInfo.outputPath('failure.png') }).catch(() => undefined)
    throw error
  } finally {
    await app.close()
    rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  }
})
