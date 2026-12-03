import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { expect, test } from '@playwright/test'
import { _electron as electron } from 'playwright'
import type { LocalDshBridge } from '../renderer/src/adapters/desktop-client/transport'
import { stateRootFor } from './state-root'

const here = dirname(fileURLToPath(import.meta.url))
const repo = resolve(here, '../../..')

test('DSH 原版权限、模型、反馈、用量、分支及顶部视图连接真实 Host', async ({ browserName: _browserName }, testInfo) => {
  test.setTimeout(120_000)
  const root = mkdtempSync(join(tmpdir(), 'mcu-dsh-alignment-'))
  const inherited = Object.fromEntries(Object.entries(process.env).filter((entry): entry is [string, string] =>
    entry[1] !== undefined && !/^(?:ELECTRON_RUN_AS_NODE|MCU_|MCUSTUDIO_HOME|COMMAND_GO_)/u.test(entry[0])))
  const launch = () => electron.launch({ args: [`--user-data-dir=${join(root, 'profile')}`, join(repo, 'apps/desktop'), '--dsh-local-host'], cwd: repo,
    env: { ...inherited, MCU_DESKTOP_E2E: '1', MCU_WORKSPACE_ROOT: root, MCU_HOST_ENTRY: join(here, 'host-entry.mjs'),
      MCU_E2E_SCRIPT: JSON.stringify([{ text: '第一轮已完成', usage: { input: 100, output: 20, cacheRead: 40, cacheWrite: 0, totalTokens: 160 } }, { text: '第二轮已完成' }, { text: '分支继续完成' }]) } })
  let app = await launch()
  let page = await app.firstWindow()
  const errors: string[] = []
  page.on('pageerror', error => errors.push(error.message))
  const view = () => page.evaluate(() => (window as unknown as { localDshHost: LocalDshBridge }).localDshHost.getView())
  const send = async (text: string) => {
    const composer = page.locator('[data-composer-card]:visible')
    await composer.locator('[data-composer-input][contenteditable="true"]').fill(text)
    await composer.getByRole('button', { name: /^(发送消息|Send message)$/u }).click()
    await expect.poll(async () => (await view()).snapshot?.coding?.activeTurnId).toBeUndefined()
  }
  try {
    await expect.poll(async () => (await view()).snapshot?.session.status).toBe('ready')
    const composer = page.locator('[data-composer-card]:visible')
    await composer.getByRole('button', { name: /^工作区内修改$/u }).click()
    await expect(page.getByRole('menuitem', { name: '完全权限', exact: true })).toBeVisible()
    await page.screenshot({ path: testInfo.outputPath('permissions.png') })
    await page.getByRole('menuitem', { name: '完全权限', exact: true }).click()
    await expect(page.getByRole('dialog')).toContainText('无 OS 文件隔离')
    await page.getByRole('button', { name: '取消', exact: true }).click()
    expect((await view()).snapshot?.coding?.permissionMode).toBe('workspace-write')
    await composer.getByRole('button', { name: /^工作区内修改$/u }).click()
    await page.getByRole('menuitem', { name: '完全权限', exact: true }).click()
    await expect(page.getByRole('button', { name: '启用完全权限', exact: true })).toBeDisabled()
    await page.getByRole('checkbox').check()
    await page.getByRole('button', { name: '启用完全权限', exact: true }).click()
    await expect.poll(async () => (await view()).snapshot?.coding?.permissionMode).toBe('danger-full-access')
    await composer.getByRole('button', { name: /模型|Model/u }).click()
    await expect(page.getByRole('menu')).toContainText('推理等级')
    await expect(page.getByRole('menu')).toContainText('Default')
    await page.screenshot({ path: testInfo.outputPath('model.png') })
    await page.getByRole('menuitem', { name: /推理等级/u }).click()
    await page.getByRole('menuitemradio', { name: 'Default', exact: true }).click()
    await send('对齐功能检查')
    await expect(page.getByText('第一轮已完成', { exact: true })).toBeVisible()
    await expect(page.locator('[data-composer-stat="activity"]')).toContainText('1 轮 1 步')
    await expect(page.locator('[data-composer-stat="usage"]')).toContainText('160 tok')
    await expect(page.getByRole('button', { name: /上下文已用 2%/u })).toBeVisible()
    await page.screenshot({ path: testInfo.outputPath('composer-stats.png') })
    const parent = (await view()).snapshot!.coding!.sessionId
    await expect(page.getByText('标准模式', { exact: true })).toHaveCount(0)
    await expect(page.getByText('local-coding', { exact: true })).toHaveCount(0)
    await page.locator('[data-clock="end"]').getByRole('button', { name: '复制', exact: true }).click()
    await expect.poll(() => app.evaluate(({ clipboard }) => clipboard.readText())).toBe('第一轮已完成')
    await expect(page.locator('[data-clock="end"]')).toContainText(/\d{2}:\d{2}/u)
    await expect(page.getByRole('button', { name: /用量 160/u })).toBeVisible()
    await page.getByRole('button', { name: /用量 160/u }).click()
    await expect(page.locator('[data-turn-usage-details]')).toContainText('e2e-provider/e2e-model')
    await expect(page.locator('[data-turn-usage-details]')).toContainText('100')
    await expect(page.locator('[data-turn-usage-details]')).toContainText('40')
    await page.screenshot({ path: testInfo.outputPath('usage.png') })
    await page.keyboard.press('Escape')
    await page.getByRole('button', { name: '好的回答', exact: true }).click()
    await page.getByRole('textbox', { name: '反馈详情' }).fill('本地反馈验收')
    await page.getByRole('button', { name: '任务结果', exact: true }).click()
    await page.screenshot({ path: testInfo.outputPath('feedback.png') })
    await page.getByRole('dialog').getByRole('button', { name: '提交', exact: true }).click()
    await expect(page.getByRole('dialog')).toBeHidden()
    await expect(page.getByRole('button', { name: '取消标记', exact: true })).toHaveAttribute('aria-pressed', 'true')
    const sessionRoot = join(stateRootFor(join(root, 'profile'), root), 'agent', 'sessions')
    const logs = () => readdirSync(sessionRoot).filter(name => name.endsWith('.jsonl')).map(name => readFileSync(join(sessionRoot, name), 'utf8')).join('\n')
    expect(logs()).toContain('本地反馈验收')
    await page.getByRole('tab', { name: '轨迹', exact: true }).click()
    await expect(page.getByText('第一轮已完成', { exact: true })).toBeVisible()
    await expect(page.locator('[data-composer-stat="usage"]')).toContainText('160 tok')
    await page.screenshot({ path: testInfo.outputPath('trajectory-stats.png') })
    await page.getByRole('tab', { name: '统计', exact: true }).click()
    await expect(page.getByText('0.14K', { exact: true }).first()).toBeVisible()
    await expect(page.getByText('0.02K', { exact: true }).first()).toBeVisible()
    await expect(page.getByText('28.57%', { exact: true }).first()).toBeVisible()
    await expect(page.getByText('0 ms', { exact: true })).toHaveCount(0)
    await page.screenshot({ path: testInfo.outputPath('stats.png') })
    const statsTable = page.getByRole('table', { name: '统计', exact: true })
    const clippedStatsCells = () => statsTable.evaluate(table => Array.from(table.querySelectorAll('tr')).flatMap(row =>
      Array.from(row.cells).flatMap((cell, column) => {
        if (cell.colSpan !== 1 || ![0, 3, 4, 5].includes(column)) return []
        const text = document.createRange()
        text.selectNodeContents(cell)
        return text.getBoundingClientRect().right > cell.getBoundingClientRect().right - 6
          ? [cell.textContent?.trim() ?? ''] : []
      })))
    expect(await clippedStatsCells()).toEqual([])
    await app.evaluate(({ BrowserWindow }) => { BrowserWindow.getAllWindows()[0]!.setSize(860, 560) })
    await expect.poll(clippedStatsCells).toEqual([])
    const statsScroll = page.getByRole('region', { name: '统计', exact: true })
    await statsScroll.evaluate(node => { node.scrollLeft = node.scrollWidth })
    await expect(statsTable.getByRole('columnheader', { name: '总用时', exact: true })).toBeInViewport()
    await expect.poll(() => page.locator('body').evaluate(node => node.scrollWidth <= innerWidth)).toBe(true)
    await page.screenshot({ path: testInfo.outputPath('stats-minimum.png') })
    await app.evaluate(({ BrowserWindow }) => { BrowserWindow.getAllWindows()[0]!.setSize(1224, 784) })
    await page.getByRole('tab', { name: '对话', exact: true }).click()
    await page.getByRole('button', { name: '更多会话视图', exact: true }).click()
    await expect(page.getByRole('menu')).toContainText('统计')
    await page.keyboard.press('Escape')
    await expect(page.getByRole('button', { name: /^用 .+ 打开$/u }).first()).toBeVisible()
    await app.evaluate(({ shell }) => {
      const state = globalThis as unknown as { openedPaths: string[] }
      state.openedPaths = []
      shell.openPath = async (path: string) => { state.openedPaths.push(path); return '' }
    })
    await page.getByRole('button', { name: /^用 .+ 打开$/u }).first().click()
    await expect.poll(() => app.evaluate(() => (globalThis as unknown as { openedPaths: string[] }).openedPaths)).toEqual([root])
    await page.screenshot({ path: testInfo.outputPath('aligned.png') })
    await send('第二次检查')
    await expect(page.getByText('第二轮已完成', { exact: true })).toBeVisible()
    await page.getByRole('button', { name: '在新对话中分支', exact: true }).first().click()
    await expect.poll(async () => (await view()).snapshot?.coding?.sessionId).not.toBe(parent)
    await expect(page.getByText('第一轮已完成', { exact: true })).toBeVisible()
    await expect(page.getByText('第二轮已完成', { exact: true })).toBeHidden()
    await send('分支继续')
    await expect(page.getByText('分支继续完成', { exact: true })).toBeVisible()
    const child = (await view()).snapshot!.coding!.sessionId
    const workspaceId = (await view()).snapshot!.coding!.workspaceId
    await page.evaluate(async (id) => {
      const api = (window as unknown as { localDshHost: LocalDshBridge }).localDshHost
      const current = await api.getView()
      const coding = current.snapshot!.coding!
      await api.codingAction({ kind: 'switchSession', context: { hostInstanceId: current.hostInstanceId!, workspaceId: coding.workspaceId, sessionId: coding.sessionId }, targetSessionId: id })
    }, parent)
    // Open the parent's original row, then restart with its original message/rating history.
    await page.locator(`[data-row-key="session:${workspaceId}:${parent}"]`).click()
    await expect(page.getByText('第二轮已完成', { exact: true })).toBeVisible()
    expect(child).not.toBe(parent)
    await app.close()
    app = await launch()
    page = await app.firstWindow()
    page.on('pageerror', error => errors.push(error.message))
    await page.locator(`[data-row-key="session:${workspaceId}:${parent}"]`).click()
    await expect(page.getByText('第二轮已完成', { exact: true })).toBeVisible()
    await page.getByRole('button', { name: '好的回答', exact: true }).last().hover()
    await expect(page.getByRole('button', { name: '取消标记', exact: true })).toHaveAttribute('aria-pressed', 'true')
    await page.getByRole('button', { name: '取消标记', exact: true }).click()
    await expect(page.getByRole('button', { name: '取消标记', exact: true })).toHaveCount(0)
    await page.getByRole('button', { name: '有问题的回答', exact: true }).first().click()
    await page.getByRole('textbox', { name: '反馈详情' }).fill('需要改进，仍留在本机')
    await page.getByRole('dialog').getByRole('button', { name: '提交', exact: true }).click()
    await expect(page.getByRole('button', { name: '取消标记', exact: true })).toHaveAttribute('aria-pressed', 'true')
    await app.evaluate(({ BrowserWindow }) => { BrowserWindow.getAllWindows()[0]!.setSize(860, 560) })
    await expect.poll(() => page.locator('[data-composer-card]:visible').evaluate(node => node.scrollWidth <= node.clientWidth + 1 && node.getBoundingClientRect().bottom <= innerHeight + 1)).toBe(true)
    await page.screenshot({ path: testInfo.outputPath('minimum.png') })
    expect(errors).toEqual([])
  } catch (error) {
    await testInfo.attach('body', { body: await page.locator('body').innerText(), contentType: 'text/plain' })
    await page.screenshot({ path: testInfo.outputPath('failure.png') })
    throw error
  } finally { await app.close(); rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }) }
})
