import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { expect, test } from '@playwright/test'
import { _electron as electron } from 'playwright'
import type { LocalDshBridge } from '../renderer/src/adapters/desktop-client/transport'

const here = dirname(fileURLToPath(import.meta.url))
const repo = resolve(here, '../../..')

test('八语言实际设置页使用本地品牌，且不提供会话日志上传', async ({ browserName: _browserName }, testInfo) => {
  test.setTimeout(120_000)
  const root = mkdtempSync(join(tmpdir(), 'mcu-e2e-branding-'))
  const workspace = join(root, 'workspace')
  mkdirSync(workspace)
  const inherited = Object.fromEntries(Object.entries(process.env).filter((entry): entry is [string, string] =>
    entry[1] !== undefined && !/^(?:ELECTRON_RUN_AS_NODE|MCU_|MCUSTUDIO_HOME|COMMAND_GO_)/u.test(entry[0])))
  const app = await electron.launch({ args: [`--user-data-dir=${join(root, 'profile')}`, join(repo, 'apps/desktop'), '--dsh-local-host'], cwd: repo,
    env: { ...inherited, MCU_DESKTOP_E2E: '1', MCU_E2E_USE_LAUNCH_CONTEXT: '1', MCU_MODEL_CONTEXT_WINDOW: '1000000', MCU_WORKSPACE_ROOT: workspace, MCU_HOST_ENTRY: join(here, 'host-entry.mjs') } })
  const page = await app.firstWindow()
  const errors: string[] = []
  page.on('pageerror', error => errors.push(error.message))
  // Exercise the upstream native locale bootstrap, with actual compiled dictionaries.
  await page.addInitScript(() => {
    const language = sessionStorage.getItem('test-language') ?? 'zh'
    Object.assign(window, { __DSH_LOCALE__: { read: async () => ({ languages: [language], preference: language }), onChange: () => {} } })
  })
  try {
    await expect.poll(async () => {
      const view = await page.evaluate(() => (window as unknown as { localDshHost: LocalDshBridge }).localDshHost.getView())
      return view.snapshot?.coding?.contextUsage?.contextWindow
    }).toBe(1_000_000)
    for (const [language, settingsName] of [
      ['zh', '设置'], ['en', 'Settings'], ['ja', '設定'], ['es', 'Configuración'],
      ['fr', 'Paramètres'], ['de', 'Einstellungen'], ['ru', 'Настройки'], ['pt', 'Configurações'],
    ]) {
      await page.evaluate(language => sessionStorage.setItem('test-language', language), language!)
      await page.reload()
      await expect(page.locator('[data-slot="sidebar.brand.name"]')).toHaveText('McuStudio Harness')
      await page.getByRole('button', { name: settingsName!, exact: true }).click()
      const settings = page.getByRole('dialog', { name: settingsName!, exact: true })
      await expect(settings).not.toContainText(/DSH|DeepSeek|Session Log/u)
      // “通用设置”与“提供方”分区存在；模型设置分区已移除。
      await expect(settings.getByRole('button', { name: /提供方|Providers/u })).toBeVisible()
      await expect(settings).not.toContainText(/DSH|DeepSeek|\$DSH_HOME|api\.deepseek\.com/u)
      await page.screenshot({ path: testInfo.outputPath(`settings-${language}.png`) })
    }
    expect(errors).toEqual([])
  } finally {
    await app.close()
    rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  }
})
