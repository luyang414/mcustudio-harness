import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { expect, test } from '@playwright/test'
import { _electron as electron } from 'playwright'
import type { LocalDshBridge } from '../renderer/src/adapters/desktop-client/transport'

const here = dirname(fileURLToPath(import.meta.url))
const repo = resolve(here, '../../..')

test('回复中持久化权限并接收 steer / follow-up，真实时间线重载后连续', async ({ browserName: _browserName }, testInfo) => {
  test.setTimeout(120_000)
  const root = mkdtempSync(join(tmpdir(), 'mcu-dsh-running-'))
  const inherited = Object.fromEntries(Object.entries(process.env).filter((entry): entry is [string, string] =>
    entry[1] !== undefined && !/^(?:ELECTRON_RUN_AS_NODE|MCU_|MCUSTUDIO_HOME|COMMAND_GO_)/u.test(entry[0])))
  const script = [
    { text: '正在准备命令', delayMs: 12_000, toolCalls: [{ id: 'version', name: 'exec_command', arguments: {
      command: 'node', args: ['--version'], sandboxMode: 'danger-full-access', justification: '验证运行中交互与审批',
    } }] },
    { delayMs: 180, text: '已接收当前轮引导', expectInput: ['当前轮引导 9284'], expectAbsentInput: ['后续消息 6147'] },
    { delayMs: 180, text: '后续消息处理完成', expectInput: ['当前轮引导 9284', '后续消息 6147'] },
    { toolCalls: [{ id: 'full-access-version', name: 'exec_command', arguments: { command: 'node', args: ['--version'] } }] },
    { text: '完全权限命令已直接执行' },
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
    const input = page.locator('[data-composer-card]:visible [data-composer-input][contenteditable="true"]')
    await input.fill('开始检查运行中交互')
    await input.press('Enter')
    const approval = page.locator('[data-approval-key]')
    await expect(page.getByText('正在准备命令', { exact: true })).toBeVisible()
    const composer = page.locator('[data-composer-card]:visible')
    await composer.getByRole('button', { name: /^工作区内修改$/u }).click()
    await page.getByRole('menuitem', { name: '完全权限', exact: true }).click()
    await page.getByRole('checkbox').check()
    await page.getByRole('button', { name: '启用完全权限', exact: true }).click()
    await expect.poll(async () => (await view()).snapshot?.coding?.permissionMode).toBe('danger-full-access')
    await input.fill('后续消息 6147')
    await input.press('Enter')
    await expect(input).toHaveText('')
    await input.fill('当前轮引导 9284')
    await input.press('Control+Enter')
    await expect(input).toHaveText('')
    expect((await view()).snapshot?.coding?.messages.filter(row => row.role === 'user')).toHaveLength(1)
    await expect(approval).toContainText('node')
    await approval.getByRole('button', { name: /^(允许一次|Allow once)$/u }).click()
    await expect(page.getByText('后续消息处理完成', { exact: true })).toBeVisible()
    await expect.poll(async () => (await view()).snapshot?.coding?.activeTurnId).toBeUndefined()
    await expect(page.locator('[data-queue-dock]')).toHaveCount(0)
    await expect(page.getByText('当前轮引导 9284', { exact: true })).toHaveCount(1)
    await expect(page.getByText('后续消息 6147', { exact: true })).toHaveCount(1)
    const coding = (await view()).snapshot!.coding!
    expect(coding.permissionMode).toBe('danger-full-access')
    expect(coding.messages.filter(row => row.role === 'user').flatMap(row => row.blocks).filter(row => row.type === 'text').map(row => row.text))
      .toEqual(['开始检查运行中交互', '当前轮引导 9284', '后续消息 6147'])
    const spans = () => page.locator('[data-timeline-span]').evaluateAll(nodes => nodes.map(node => ({
      kind: node.getAttribute('data-timeline-span'), left: (node as HTMLElement).style.getPropertyValue('--trajectory-span-left'),
      width: (node as HTMLElement).style.getPropertyValue('--trajectory-span-width'),
    })))
    await page.getByRole('tab', { name: '轨迹', exact: true }).click()
    await expect(page.locator('[data-timeline-span="message"]')).toHaveCount(3)
    await page.getByRole('button', { name: '使用实际时长', exact: true }).click()
    const before = await spans()
    expect(before.filter(span => span.kind === 'message').every(span => parseFloat(span.width) > 0)).toBe(true)
    expect(before.some(span => span.kind === 'tool' && parseFloat(span.width) > 0 && parseFloat(span.left) > 0)).toBe(true)
    const firstModel = before.find(span => span.kind === 'message')!
    const tool = before.find(span => span.kind === 'tool')!
    expect(Math.abs(parseFloat(tool.left) - parseFloat(firstModel.left) - parseFloat(firstModel.width))).toBeLessThan(0.001)
    await page.screenshot({ path: testInfo.outputPath('running-timeline.png') })
    await page.reload()
    await page.getByRole('tab', { name: '轨迹', exact: true }).click()
    const duration = page.getByRole('button', { name: '使用实际时长', exact: true })
    if (await duration.getAttribute('aria-pressed') !== 'true') await duration.click()
    await expect.poll(spans).toEqual(before)
    expect((await view()).snapshot?.coding?.messages).toEqual(coding.messages)
    await page.getByRole('tab', { name: '对话', exact: true }).click()
    await input.fill('完全权限下运行命令')
    await input.press('Enter')
    await expect(page.getByText('完全权限命令已直接执行', { exact: true })).toBeVisible()
    expect((await view()).snapshot?.pending).toHaveLength(0)
    expect((await view()).snapshot?.coding?.toolCalls.find(call => call.id === 'full-access-version')).toMatchObject({ exitCode: 0 })
    await app.close()
    app = await launch()
    page = await app.firstWindow()
    page.on('pageerror', error => errors.push(error.message))
    await expect.poll(async () => (await view()).snapshot?.session.status).toBe('ready')
    // 权限按会话保存：重启后打开刚才那个会话，再确认它的完全权限记录仍在。
    await page.getByRole('treeitem').filter({ hasText: '开始检查运行中交互' }).click()
    await expect.poll(async () => (await view()).snapshot?.coding?.permissionMode).toBe('danger-full-access')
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
