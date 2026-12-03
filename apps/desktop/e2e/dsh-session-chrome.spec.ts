import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { expect, test } from '@playwright/test'
import { _electron as electron } from 'playwright'
import type { LocalDshBridge } from '../renderer/src/adapters/desktop-client/transport'
import { stateRootFor } from './state-root'

const here = dirname(fileURLToPath(import.meta.url))
const repo = resolve(here, '../../..')

test('DSH 会话自动命名、权限菜单与原布局在重开和小窗口中可用', async ({ browserName: _browserName }, testInfo) => {
  const root = mkdtempSync(join(tmpdir(), 'mcu-dsh-chrome-'))
  const inherited = Object.fromEntries(Object.entries(process.env).filter((entry): entry is [string, string] =>
    entry[1] !== undefined && !/^(?:ELECTRON_RUN_AS_NODE|MCU_|MCUSTUDIO_HOME|COMMAND_GO_)/u.test(entry[0])))
  const launch = () => electron.launch({ args: [`--user-data-dir=${join(root, 'profile')}`, join(repo, 'apps/desktop'), '--dsh-local-host'], cwd: repo,
    env: { ...inherited, MCU_DESKTOP_E2E: '1', MCU_WORKSPACE_ROOT: root, MCU_HOST_ENTRY: join(here, 'host-entry.mjs'),
      MCU_E2E_SCRIPT: JSON.stringify([{ text: '已经检查项目' }, { text: '继续检查完成' }]) } })
  let app = await launch()
  let page = await app.firstWindow()
  const errors: string[] = []
  page.on('pageerror', error => errors.push(error.message))
  const view = () => page.evaluate(() => (window as unknown as { localDshHost: LocalDshBridge }).localDshHost.getView())
  try {
    await expect.poll(async () => (await view()).snapshot?.session.status).toBe('ready')
    const composer = page.locator('[data-composer-card]:visible')
    await expect(composer).toBeVisible()
    await expect(page.getByRole('tree', { name: '会话' })).toBeVisible()
    await page.screenshot({ path: testInfo.outputPath('initial.png') })
    await expect(page.getByText('探索未来之境', { exact: true })).toBeHidden()
    await expect(page.locator('[data-local-hero-placeholder]')).toHaveAttribute('aria-hidden', 'true')
    expect((await page.locator('[data-local-hero-placeholder]').boundingBox())!.height).toBeGreaterThan(20)
    const permission = composer.getByRole('button', { name: /^工作区内修改$/u })
    await permission.click()
    await expect(page.getByRole('menuitem', { name: /仅可查看/u })).toBeVisible()
    await page.getByRole('menuitem', { name: /仅可查看/u }).click()
    await expect.poll(async () => (await view()).snapshot?.coding?.permissionMode).toBe('read-only')
    await composer.getByRole('button', { name: /仅可查看/u }).click()
    await page.getByRole('menuitem', { name: /^工作区内修改$/u }).click()
    await expect.poll(async () => (await view()).snapshot?.coding?.permissionMode).toBe('workspace-write')
    const model = composer.getByRole('button', { name: /模型|Model/u })
    await expect(model).toBeVisible()
    await model.click()
    await expect(page.getByRole('menu')).toContainText('E2E Model')
    await page.keyboard.press('Escape')
    await composer.locator('[data-composer-input][contenteditable="true"]').fill('修复项目中的登录错误')
    await composer.getByRole('button', { name: /^(发送消息|Send message)$/u }).click()
    await expect(page.getByText('已经检查项目', { exact: true })).toBeVisible()
    await expect(page.locator('[data-row-key^="session:"]')).toContainText('修复项目中的登录错误')
    const sessions = JSON.parse(readFileSync(join(stateRootFor(join(root, 'profile'), root), 'config', 'sessions.json'), 'utf8')) as { name: string }[]
    expect(sessions[0]?.name).toBe('修复项目中的登录错误')
    await app.evaluate(({ BrowserWindow }) => { BrowserWindow.getAllWindows()[0]!.setSize(1024, 768) })
    await expect(page.locator('#local-dsh-host-status')).toHaveCount(0)
    await expect(page.locator('[data-shell-bottom]')).toBeEmpty()
    await expect.poll(() => composer.evaluate(node => node.scrollWidth <= node.clientWidth + 1 && node.getBoundingClientRect().bottom <= innerHeight + 1)).toBe(true)
    await page.screenshot({ path: testInfo.outputPath('compact.png') })
    await app.evaluate(({ BrowserWindow }) => { BrowserWindow.getAllWindows()[0]!.setSize(1440, 900) })
    await expect(page.locator('[data-row-key^="session:"]')).toBeVisible()
    await page.locator('[data-row-key^="session:"]').click({ button: 'right' })
    await page.getByRole('menuitem', { name: /^重命名/u }).click()
    await page.getByRole('dialog').getByRole('textbox').fill('登录修复回归')
    await page.getByRole('dialog').getByRole('button', { name: '重命名', exact: true }).click()
    await expect(page.getByRole('dialog')).toBeHidden()
    await composer.locator('[data-composer-input][contenteditable="true"]').fill('继续检查')
    await composer.getByRole('button', { name: /^(发送消息|Send message)$/u }).click()
    await expect(page.getByText('继续检查完成', { exact: true })).toBeVisible()
    await expect(page.locator('[data-row-key^="session:"]').filter({ hasText: '登录修复回归' })).toBeVisible()
    await app.evaluate(({ BrowserWindow }) => { BrowserWindow.getAllWindows()[0]!.setSize(860, 560) })
    await expect.poll(() => composer.evaluate(node => node.scrollWidth <= node.clientWidth + 1 && node.getBoundingClientRect().bottom <= innerHeight + 1)).toBe(true)
    await expect(composer.getByRole('button', { name: /模型|Model/u })).toBeVisible()
    await page.screenshot({ path: testInfo.outputPath('minimum.png') })
    await app.close()
    app = await launch()
    page = await app.firstWindow()
    const saved = page.locator('[data-row-key^="session:"]').filter({ hasText: '登录修复回归' })
    await expect(saved).toBeVisible()
    await saved.click()
    await expect(page.getByText('已经检查项目', { exact: true })).toBeVisible()
    expect(errors).toEqual([])
  } finally {
    await app.close()
    rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  }
})
