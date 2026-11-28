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
 * 运行中「排队消息」条（DSH QueueDock）：真实 Electron + 可控 Pi provider。
 * 第一轮延迟挂住，使轮次保持运行；随后发送的 queue 消息进入 Host 队列镜像并投影为
 * inbox.next-turn，队列条出现并真正可用（编辑/删除/插话）。删除后该消息不会进入历史；
 * 插话后其以 steering 通道先于后续 follow-up 送达 Pi。
 */
test('运行中排队条可见，且删除 / 插话按钮真实生效', async ({ browserName: _browserName }, testInfo) => {
  test.setTimeout(120_000)
  const root = mkdtempSync(join(tmpdir(), 'mcu-dsh-queue-'))
  const stateRoot = stateRootFor(join(root, 'profile'), root)
  mkdirSync(join(stateRoot, 'config'), { recursive: true })
  writeFileSync(join(stateRoot, 'config', 'permissions.json'), JSON.stringify({ mode: 'danger-full-access' }))
  const inherited = Object.fromEntries(Object.entries(process.env).filter((entry): entry is [string, string] =>
    entry[1] !== undefined && !/^(?:ELECTRON_RUN_AS_NODE|MCU_|MCUSTUDIO_HOME|COMMAND_GO_)/u.test(entry[0])))
  // 第一轮由文件闸门挂住，避免测试依赖机器速度；删除的那条不应到达模型。
  const script = [
    { waitForFile: join(root, 'continue-first-turn'), text: '第一轮挂起中' },
    { text: '已收到插话与跟进', expectInput: ['插话 1001', '跟进 2002'], expectAbsentInput: ['要删除 3003'] },
  ]
  const launch = () => electron.launch({ args: [`--user-data-dir=${join(root, 'profile')}`, join(repo, 'apps/desktop'), '--dsh-local-host'], cwd: repo,
    env: { ...inherited, MCU_DESKTOP_E2E: '1', MCU_WORKSPACE_ROOT: root, MCU_HOST_ENTRY: join(here, 'host-entry.mjs'), MCU_E2E_SCRIPT: JSON.stringify(script) } })
  let app = await launch()
  let page = await app.firstWindow()
  const errors: string[] = []
  page.on('pageerror', error => errors.push(error.message))
  const view = () => page.evaluate(() => (window as unknown as { localDshHost: LocalDshBridge }).localDshHost.getView())
  try {
    await expect.poll(async () => (await view()).snapshot?.session.status).toBe('ready')
    await expect(page.locator('[data-permission-migration-notice]'))
      .toContainText('旧的工作区完全权限没有被继承')
    const input = page.locator('[data-composer-card]:visible [data-composer-input][contenteditable="true"]')
    await input.fill('开始排队交互验证')
    await input.press('Enter')
    await expect.poll(async () => (await view()).snapshot?.coding?.activeTurnId).toBeDefined()
    // 轮次运行中：连续发送三条排队消息（普通 Enter = follow-up）。
    for (const text of ['跟进 2002', '要删除 3003', '插话 1001']) {
      await input.fill(text)
      await input.press('Enter')
      await expect(input).toHaveText('')
    }
    // 队列条出现，三条都作为真实队列行（非「发送中」pendingRow）。
    const dock = page.locator('[data-queue-dock]')
    await expect(dock).toBeVisible()
    await dock.getByRole('button', { name: /3 条排队消息/u }).click()
    await expect(dock.getByText('跟进 2002', { exact: true })).toBeVisible()
    await expect(dock.getByText('要删除 3003', { exact: true })).toBeVisible()
    await expect(dock.getByText('插话 1001', { exact: true })).toBeVisible()
    // 「发送中…」回声应已被真实队列行取代（不应长期残留）。
    await expect(dock.getByText('发送中…')).toHaveCount(0)
    // Host 队列镜像可见且带稳定 id / 通道。
    await expect.poll(async () => (await view()).snapshot?.coding?.queue?.items.length ?? 0).toBe(3)

    // 删除「要删除 3003」：点击该行删除按钮，队列剩 2，且该文本不再在队列。
    const queueHeader = dock.getByRole('button', { name: /3 条排队消息/u })
    await expect(queueHeader).toHaveAttribute('aria-expanded', 'true')
    await expect(dock.locator('ul')).not.toHaveAttribute('hidden', '')
    const removeRow = dock.locator('li', { hasText: '要删除 3003' })
    const removeButton = removeRow.getByRole('button', { name: '删除排队消息' })
    await expect(removeButton).toBeEnabled()
    await removeButton.click()
    await expect.poll(async () => (await view()).snapshot?.coding?.queue?.items.some(item => item.text === '要删除 3003')).toBe(false)
    await expect(dock.getByText('要删除 3003', { exact: true })).toHaveCount(0)
    await expect(dock).toHaveAttribute('data-expanded', 'true')

    // 插话「插话 1001」：点击插话按钮，该条转到 steering 通道（提前送达）。
    const steerRow = dock.locator('li', { hasText: '插话 1001' })
    const steerButton = steerRow.getByRole('button', { name: '插话发送' })
    try {
      await expect(steerButton).toBeEnabled({ timeout: 3_000 })
    } catch (error) {
      const current = await view()
      const dockState = await dock.evaluate(element => ({
        expanded: element.getAttribute('data-expanded'),
        steerAvailable: element.getAttribute('data-steer-available'),
        headerExpanded: element.querySelector('button')?.getAttribute('aria-expanded'),
        listHidden: element.querySelector('ul')?.hidden,
      }))
      throw new Error(`${String(error)}; steer=${JSON.stringify({ activeTurnId: current.snapshot?.coding?.activeTurnId,
        queue: current.snapshot?.coding?.queue?.items, dock: dockState })}`)
    }
    await steerButton.click()
    await expect.poll(async () => (await view()).snapshot?.coding?.queue?.items.find(item => item.text === '插话 1001')?.lane).toBe('steer')

    // 等待第一轮结束，最后一轮校验：插话与跟进都进入历史，被删除的不会。
    writeFileSync(join(root, 'continue-first-turn'), '')
    await expect(page.getByText('第一轮挂起中', { exact: true })).toBeVisible()
    await expect(page.getByText('已收到插话与跟进', { exact: true })).toBeVisible({ timeout: 30_000 })
    await expect.poll(async () => (await view()).snapshot?.coding?.activeTurnId).toBeUndefined()
    await expect(page.locator('[data-queue-dock]')).toHaveCount(0)
    const userTexts = (await view()).snapshot!.coding!.messages.filter(row => row.role === 'user')
      .flatMap(row => row.blocks).filter(row => row.type === 'text').map(row => (row as { text: string }).text)
    expect(userTexts).toContain('插话 1001')
    expect(userTexts).toContain('跟进 2002')
    expect(userTexts).not.toContain('要删除 3003')
    await page.screenshot({ path: testInfo.outputPath('queue-dock.png') })
    expect(errors).toEqual([])
  } catch (error) {
    await testInfo.attach('body', { body: await page.locator('body').innerText().catch(() => '(page closed)'), contentType: 'text/plain' })
    await page.screenshot({ path: testInfo.outputPath('failure.png') }).catch(() => undefined)
    throw error
  } finally {
    await page.evaluate(async () => {
      const api = (window as unknown as { localDshHost: LocalDshBridge }).localDshHost
      const current = await api.getView()
      const coding = current.snapshot?.coding
      if (current.hostInstanceId !== undefined && coding?.activeTurnId !== undefined) await api.codingAction({ kind: 'abort',
        context: { hostInstanceId: current.hostInstanceId, workspaceId: coding.workspaceId, sessionId: coding.sessionId }, turnId: coding.activeTurnId })
    }).catch(() => undefined)
    await app.close()
    rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  }
})
