import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { expect, test } from '@playwright/test'
import { _electron as electron } from 'playwright'
import type { LocalDshBridge } from '../renderer/src/adapters/desktop-client/transport'

const here = dirname(fileURLToPath(import.meta.url))
const repo = resolve(here, '../../..')

test('内置 Agent 预设可设默认、说明对齐本地能力且新建会话成功', async ({ browserName: _browserName }, testInfo) => {
  test.setTimeout(120_000)
  const root = mkdtempSync(join(tmpdir(), 'mcu-e2e-agent-presets-'))
  const profile = join(root, 'profile')
  const workspace = join(root, 'workspace')
  mkdirSync(workspace)
  const inherited = Object.fromEntries(Object.entries(process.env).filter((entry): entry is [string, string] =>
    entry[1] !== undefined && !/^(?:ELECTRON_RUN_AS_NODE|MCU_|MCUSTUDIO_HOME|COMMAND_GO_)/u.test(entry[0])))
  const app = await electron.launch({ args: [`--user-data-dir=${profile}`, join(repo, 'apps', 'desktop'), '--dsh-local-host'], cwd: repo,
    env: { ...inherited, MCU_DESKTOP_E2E: '1', MCU_WORKSPACE_ROOT: workspace, MCU_HOST_ENTRY: join(here, 'host-entry.mjs') } })
  const page = await app.firstWindow()
  const view = () => page.evaluate(() => (window as unknown as { localDshHost: LocalDshBridge }).localDshHost.getView())
  const errors: string[] = []
  page.on('pageerror', error => errors.push(error.message))
  await page.addInitScript(() => {
    Object.assign(window, { __DSH_LOCALE__: { read: async () => ({ languages: ['zh'], preference: 'zh' }), onChange: () => {} } })
  })
  try {
    await page.reload()
    await expect.poll(async () => (await view()).snapshot?.session.status).toBe('ready')
    const startup = (await view()).snapshot!.coding!
    expect(startup.agentPresets?.map(row => row.id)).toEqual(['standard', 'mcu', 'knowledge'])
    expect(startup.agentPresets?.find(row => row.isDefault)?.id).toBe('mcu')
    expect(startup.agentPreset).toBe('mcu')

    await page.getByRole('button', { name: '设置', exact: true }).click()
    const settings = page.getByRole('dialog', { name: '设置', exact: true })
    await settings.getByRole('button', { name: 'Agent 预设', exact: true }).click()
    const standard = settings.locator('[data-agent-preset-id="standard"]')
    const mcu = settings.locator('[data-agent-preset-id="mcu"]')
    await expect(standard).toBeVisible()
    await expect(mcu).toBeVisible()
    for (const absent of ['ptc', 'minimal', 'cordis']) {
      await expect(settings.locator(`[data-agent-preset-id="${absent}"]`)).toHaveCount(0)
    }
    await expect(mcu).toContainText('新任务默认')
    await expect(standard.getByText('新任务默认')).toHaveCount(0)

    await standard.getByRole('button', { name: '模式说明: 标准模式', exact: true }).click()
    const guide = page.locator('[data-guide-page="explanation"]')
    const guideDialog = page.getByRole('dialog').filter({ has: guide })
    await expect(guideDialog).toBeVisible()
    await expect(guide).toContainText('标准模式不包含 MCU 随附嵌入式 Skill')
    await expect(guide).not.toContainText(/PTC|插件管理|工作流/u)
    await guideDialog.screenshot({ path: testInfo.outputPath('agent-preset-guide.png') })
    await page.keyboard.press('Escape')
    await expect(guide).toHaveCount(0)

    await standard.getByRole('button', { name: '设为新任务默认: 标准模式', exact: true }).click()
    await expect(standard).toContainText('新任务默认')
    await expect(mcu.getByText('新任务默认')).toHaveCount(0)
    await page.screenshot({ path: testInfo.outputPath('agent-presets-settings.png') })
    await expect.poll(() => {
      const file = join(profile, 'preferences.json')
      return existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')).defaultAgentPreset : undefined
    }).toBe('standard')

    // Saving the new default only changes future sessions; the blank session that
    // is already open keeps its own preset.
    expect((await view()).snapshot?.coding?.agentPreset).toBe('mcu')

    await settings.getByRole('button', { name: '关闭', exact: true }).click()
    await expect(settings).toHaveCount(0)
    const before = (await view()).snapshot!.coding!
    await page.getByRole('button', { name: /^新建会话$/u }).first().click()
    await expect.poll(async () => (await view()).snapshot?.coding?.sessionId).not.toBe(before.sessionId)
    await expect(page.getByText(/新建会话失败/u)).toHaveCount(0)
    const next = (await view()).snapshot!.coding!
    expect(next.agentPreset).toBe('standard')
    expect(next.agentPresetLocked).toBe(false)
    expect(next.sessions?.find(row => row.id === before.sessionId)?.agentPreset).toBe('mcu')

    const chip = page.locator('[data-slot="conversation.hero.agentPreset"] button[aria-haspopup="menu"]')
    await expect(chip).toContainText('标准模式')
    await chip.click()
    await page.getByRole('menuitem', { name: /MCU 开发/u }).click()
    await expect.poll(async () => (await view()).snapshot?.coding?.agentPreset).toBe('mcu')
    await expect(chip).toContainText('MCU 开发')
    await page.screenshot({ path: testInfo.outputPath('agent-presets-chip.png') })

    // The first accepted turn locks the preset and the header reports the
    // composition the session is actually running.
    const composer = page.locator('[data-composer-card]:visible')
    await composer.locator('[data-composer-input][contenteditable="true"]').fill('确认当前预设')
    await composer.locator('[data-composer-input][contenteditable="true"]').press('Enter')
    await expect(page.getByText('DONE', { exact: true })).toBeVisible()
    await expect.poll(async () => (await view()).snapshot?.coding?.agentPresetLocked).toBe(true)
    await expect(page.locator('[data-slot="conversation.session.header.actions"]')).toContainText('MCU 开发')
    expect(errors).toEqual([])
  } finally {
    await app.close()
    rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  }
})
