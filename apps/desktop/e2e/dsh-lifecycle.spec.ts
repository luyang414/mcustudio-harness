import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { expect, test } from '@playwright/test'
import { _electron as electron } from 'playwright'
import type { LocalDshBridge } from '../renderer/src/adapters/desktop-client/transport'

const here = dirname(fileURLToPath(import.meta.url))
const repo = resolve(here, '../../..')

test('重开历史后恢复暂停目标，并记录 Host 退出及渲染崩溃而保持主窗口', async () => {
  test.setTimeout(90_000)
  const root = mkdtempSync(join(tmpdir(), 'mcu-dsh-lifecycle-'))
  const inherited = Object.fromEntries(Object.entries(process.env).filter((entry): entry is [string, string] =>
    entry[1] !== undefined && !/^(?:ELECTRON_RUN_AS_NODE|MCU_|MCUSTUDIO_HOME|COMMAND_GO_)/u.test(entry[0])))
  const launch = (script: unknown[]) => electron.launch({ args: [`--user-data-dir=${join(root, 'profile')}`, join(repo, 'apps/desktop'), '--dsh-local-host'], cwd: repo,
    env: { ...inherited, MCU_DESKTOP_E2E: '1', MCU_DESKTOP_E2E_ENABLE_GPU: '1', MCU_TEST_LIFECYCLE_DIR: join(root, 'lifecycle-logs'), MCU_WORKSPACE_ROOT: root,
      MCU_HOST_ENTRY: join(here, 'host-entry.mjs'), MCU_E2E_SCRIPT: JSON.stringify(script) } })
  let app = await launch([{ text: '正在核对资料', waitForAbort: true }])
  let page = await app.firstWindow()
  const view = () => page.evaluate(() => (window as unknown as { localDshHost: LocalDshBridge }).localDshHost.getView())
  try {
    await expect.poll(async () => (await view()).snapshot?.session.status).toBe('ready')
    const sessionId = (await view()).snapshot!.coding!.sessionId
    await page.locator('[data-composer-card]:visible [data-composer-input][contenteditable="true"]').fill('/goal 核对资料结构')
    await page.getByRole('button', { name: '发送消息', exact: true }).click()
    await expect(page.getByText('正在核对资料', { exact: true })).toBeVisible()
    await page.getByRole('button', { name: '暂停目标', exact: true }).click()
    await expect(page.locator('[data-goal-bar]')).toContainText('已暂停的目标')
    await page.getByRole('button', { name: '停止生成', exact: true }).click()
    await expect.poll(async () => (await view()).snapshot?.coding?.activeTurnId).toBeUndefined()
    const logPath = join(root, 'lifecycle-logs', 'desktop-lifecycle.jsonl')
    await app.close()

    app = await launch([
      { toolCalls: [{ id: 'resumed-done', name: 'update_goal', arguments: { status: 'complete' } }] },
      { text: '恢复后核对完成' },
    ])
    page = await app.firstWindow()
    await expect.poll(async () => (await view()).snapshot?.session.status).toBe('ready')
    await page.getByRole('treeitem').filter({ hasText: '核对资料结构' }).click()
    await expect.poll(async () => (await view()).snapshot?.coding?.sessionId).toBe(sessionId)
    await page.getByRole('button', { name: '恢复目标', exact: true }).click()
    await expect(page.getByText('恢复后核对完成', { exact: true })).toBeVisible()
    await expect.poll(async () => (await view()).snapshot?.coding?.activeTurnId).toBeUndefined()
    expect((await view()).snapshot?.coding?.goal?.phase).toBe('complete')
    const rows = () => readFileSync(logPath, 'utf8').trim().split('\n').map(line => JSON.parse(line) as Record<string, unknown>)
    expect(rows()).toEqual(expect.arrayContaining([
      expect.objectContaining({ event: 'goal.request', operation: 'resume', sessionId }),
      expect.objectContaining({ event: 'goal.result', operation: 'resume', accepted: true }),
    ]))
    expect(readFileSync(logPath, 'utf8')).not.toContain('核对资料结构')

    const hostPid = (await view()).host!.pid
    await app.evaluate((_electron, pid) => process.kill(pid), hostPid)
    await expect.poll(async () => (await view()).connection).toBe('disconnected')
    await expect.poll(() => rows().some(row => row['event'] === 'host.exit')).toBe(true)
    expect(app.process().exitCode).toBeNull()
    expect(app.windows()).toHaveLength(1)

    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.webContents.forcefullyCrashRenderer())
    await expect.poll(() => rows().some(row => row['event'] === 'renderer.gone' && row['reason'] === 'crashed')).toBe(true)
    expect(app.process().exitCode).toBeNull()
    expect(app.windows()).toHaveLength(1)
  } finally {
    // The injected Host exit makes task state unknown; approve only this isolated fixture's shutdown.
    await app.evaluate(({ dialog }) => { dialog.showMessageBoxSync = () => 1 }).catch(() => undefined)
    await app.close().catch(() => undefined)
    rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  }
})
