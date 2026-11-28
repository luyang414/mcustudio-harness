import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { expect, test } from '@playwright/test'
import { _electron as electron } from 'playwright'
import type { LocalDshBridge } from '../renderer/src/adapters/desktop-client/transport'

const here = dirname(fileURLToPath(import.meta.url))
const repo = resolve(here, '../../..')

test('空会话隐藏上下文，1M 会话展示总量和三项估算明细，切换新会话不残留', async ({ browserName: _browserName }, testInfo) => {
  const root = mkdtempSync(join(tmpdir(), 'mcu-dsh-context-'))
  writeFileSync(join(root, 'context.txt'), 'file context '.repeat(1500))
  const inherited = Object.fromEntries(Object.entries(process.env).filter((entry): entry is [string, string] =>
    entry[1] !== undefined && !/^(?:ELECTRON_RUN_AS_NODE|MCU_|MCUSTUDIO_HOME|COMMAND_GO_)/u.test(entry[0])))
  const script = [
    { toolCalls: [{ id: 'read-context', name: 'read_file', arguments: { path: 'context.txt' } }] },
    { text: '上下文资料已读取。', usage: { input: 120_000, output: 700, cacheRead: 3000, cacheWrite: 0, totalTokens: 123_700 } },
  ]
  const app = await electron.launch({ args: [`--user-data-dir=${join(root, 'profile')}`, join(repo, 'apps/desktop'), '--dsh-local-host'], cwd: repo,
    env: { ...inherited, MCU_DESKTOP_E2E: '1', MCU_WORKSPACE_ROOT: root, MCU_HOST_ENTRY: join(here, 'host-entry.mjs'),
      MCU_E2E_SCRIPT: JSON.stringify(script), MCU_E2E_USE_LAUNCH_CONTEXT: '1', MCU_MODEL_CONTEXT_WINDOW: '1000000' } })
  try {
    const page = await app.firstWindow()
    const errors: string[] = []
    page.on('pageerror', error => errors.push(error.message))
    const view = () => page.evaluate(() => (window as unknown as { localDshHost: LocalDshBridge }).localDshHost.getView())
    const meter = page.getByRole('button', { name: /^上下文已用/u })
    await expect.poll(async () => (await view()).snapshot?.session.status).toBe('ready')
    await expect(meter).toHaveCount(0)
    await page.locator('[data-composer-card]:visible [data-composer-input][contenteditable="true"]').fill('读取 context.txt')
    await page.getByRole('button', { name: '发送消息', exact: true }).click()
    await expect(page.getByText('上下文资料已读取。', { exact: true })).toBeVisible()
    const sessionId = (await view()).snapshot!.coding!.sessionId
    await expect(meter).toHaveAccessibleName('上下文已用 12%')
    await meter.click()
    const panel = page.getByRole('dialog', { name: '上下文已用', exact: true })
    await expect(panel).toContainText(/~124[Kk]\s*\/\s*1[Mm]/u)
    for (const name of ['系统提示词', '工具定义', '对话消息']) {
      const row = panel.locator('dl > div').filter({ has: page.getByText(name, { exact: true }) })
      await expect(row.locator('dd')).toHaveText(/^~[1-9][\d.]*[KkMm]?$/u)
    }
    expect((await view()).snapshot!.coding!.contextUsage?.breakdown?.messageTokens).toBeGreaterThan(4000)
    await page.screenshot({ path: testInfo.outputPath('context-breakdown.png') })
    await page.keyboard.press('Escape')
    await page.getByText('新会话', { exact: true }).click()
    await expect.poll(async () => (await view()).snapshot?.coding?.sessionId).not.toBe(sessionId)
    await expect(meter).toHaveCount(0)
    await expect(panel).toHaveCount(0)
    expect(errors).toEqual([])
  } finally {
    await app.close()
    rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  }
})
