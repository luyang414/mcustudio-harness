import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { expect, test } from '@playwright/test'
import { _electron as electron } from 'playwright'
import type { LocalDshBridge } from '../renderer/src/adapters/desktop-client/transport'

const here = dirname(fileURLToPath(import.meta.url))
const repo = resolve(here, '../../..')

test('会话下拉包含置顶、重命名、分叉、复制 ID、在文件夹显示与归档，并持久化状态', async () => {
  const root = mkdtempSync(join(tmpdir(), 'mcu-session-menu-'))
  const inherited = Object.fromEntries(Object.entries(process.env).filter((entry): entry is [string, string] =>
    entry[1] !== undefined && !/^(?:ELECTRON_RUN_AS_NODE|MCU_|MCUSTUDIO_HOME|COMMAND_GO_)/u.test(entry[0])))
  const launch = () => electron.launch({ args: [join(repo, 'apps/desktop'), '--dsh-local-host', `--user-data-dir=${join(root, 'profile')}`], cwd: repo,
    env: { ...inherited, MCU_DESKTOP_E2E: '1', MCU_WORKSPACE_ROOT: root, MCU_HOST_ENTRY: join(here, 'host-entry.mjs'),
      MCU_E2E_SCRIPT: JSON.stringify([{ text: '第一次回复' }]) } })
  let app = await launch()
  let page = await app.firstWindow()
  const bridge = () => page.evaluate(() => (window as unknown as { localDshHost: LocalDshBridge }).localDshHost.getView())
  const states = () => page.evaluate(() => (window as unknown as { localDshHost: LocalDshBridge }).localDshHost.getSessionStates!())
  try {
    await expect.poll(async () => (await bridge()).snapshot?.session.status).toBe('ready')
    await app.evaluate(({ shell }) => {
      const target = shell as unknown as { showItemInFolder: (path: string) => void }
      ;(process as unknown as { __revealed: string[] }).__revealed = []
      target.showItemInFolder = (path: string) => { (process as unknown as { __revealed: string[] }).__revealed.push(path) }
    })
    const composer = page.locator('[data-composer-card]:visible')
    await composer.locator('[data-composer-input][contenteditable="true"]').fill('测试会话菜单')
    await composer.getByRole('button', { name: /^(发送消息|Send message)$/u }).click()
    await expect(page.getByText('第一次回复', { exact: true })).toBeVisible()
    const view = await bridge()
    const sessionId = `${view.snapshot!.coding!.workspaceId}:${view.snapshot!.coding!.sessionId}`
    const row = page.locator('[data-row-key^="session:"]').first()
    const openMenu = async () => {
      await row.click({ button: 'right' })
      await expect(page.getByRole('menuitem').first()).toBeVisible()
    }

    await openMenu()
    const labels = ['置顶会话', '重命名', '分叉会话', '复制 Session ID', '在文件夹显示', '在应用中打开', '归档会话']
    const texts = await page.getByRole('menuitem').allTextContents()
    let previous = -1
    for (const label of labels) {
      const index = texts.findIndex((text, offset) => offset > previous && text.startsWith(label))
      expect(index, `missing or out-of-order menu item: ${label}`).toBeGreaterThan(previous)
      previous = index
    }
    await page.getByRole('menuitem', { name: /^在文件夹显示/u }).click()
    await expect.poll(async () => app.evaluate(() => (process as unknown as { __revealed: string[] }).__revealed)).toContain(root)
    await openMenu()
    await page.getByRole('menuitem', { name: /^置顶会话/u }).click()
    await expect.poll(async () => (await states()).pinnedSessionIds).toContain(sessionId)
    await openMenu()
    await expect(page.getByRole('menuitem', { name: /^取消置顶/u })).toBeVisible()
    await page.getByRole('menuitem', { name: /^取消置顶/u }).click()
    await expect.poll(async () => (await states()).pinnedSessionIds).not.toContain(sessionId)

    await openMenu()
    await page.getByRole('menuitem', { name: /^归档会话/u }).click()
    await expect.poll(async () => (await states()).archivedSessionIds).toContain(sessionId)
    await expect(page.locator('[data-row-key^="session:"]')).toHaveCount(0)
    await page.getByRole('button', { name: /^撤销$/u }).click()
    await expect.poll(async () => (await states()).archivedSessionIds).not.toContain(sessionId)
    await expect(page.locator('[data-row-key^="session:"]')).toHaveCount(1)

    await openMenu()
    await page.getByRole('menuitem', { name: /^置顶会话/u }).click()
    await expect.poll(async () => (await states()).pinnedSessionIds).toContain(sessionId)
    await app.close()
    app = await launch()
    page = await app.firstWindow()
    await expect.poll(async () => (await states()).pinnedSessionIds).toContain(sessionId)
  } finally {
    await app.close()
    rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  }
})
