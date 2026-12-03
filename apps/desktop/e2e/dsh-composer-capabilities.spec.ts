import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createRequire } from 'node:module'
import { expect, test } from '@playwright/test'
import { _electron as electron } from 'playwright'
import type { LocalDshBridge } from '../renderer/src/adapters/desktop-client/transport'

const here = dirname(fileURLToPath(import.meta.url))
const repo = resolve(here, '../../..')
const { unzipSync, strFromU8 } = createRequire(join(repo, 'apps/desktop/package.json'))('fflate') as typeof import('fflate')

test('目标可在回复运行时暂停、编辑并直接恢复，随后实际写入文件并完成', async () => {
  test.setTimeout(60_000)
  const root = mkdtempSync(join(tmpdir(), 'mcu-dsh-goal-resume-'))
  const inherited = Object.fromEntries(Object.entries(process.env).filter((entry): entry is [string, string] =>
    entry[1] !== undefined && !/^(?:ELECTRON_RUN_AS_NODE|MCU_|MCUSTUDIO_HOME|COMMAND_GO_)/u.test(entry[0])))
  const objective = '梳理资料结构并生成资料地图'
  const continueModel = join(root, 'continue-model')
  const script = [
    { text: '正在梳理资料结构', waitForFile: continueModel },
    { expectInput: [objective], toolCalls: [{ id: 'write-map', name: 'write_file', arguments: { path: '资料地图.md', content: '# 资料地图\n\n当前工程已核对。\n' } }] },
    { expectInput: [objective], toolCalls: [{ id: 'resume-done', name: 'update_goal', arguments: { status: 'complete' } }] },
    { text: '资料地图已生成。' },
  ]
  const app = await electron.launch({ args: [`--user-data-dir=${join(root, 'profile')}`, join(repo, 'apps/desktop'), '--dsh-local-host'], cwd: repo,
    env: { ...inherited, MCU_DESKTOP_E2E: '1', MCU_WORKSPACE_ROOT: root, MCU_HOST_ENTRY: join(here, 'host-entry.mjs'), MCU_E2E_SCRIPT: JSON.stringify(script) } })
  try {
    const page = await app.firstWindow()
    const errors: string[] = []
    page.on('pageerror', error => errors.push(error.message))
    const view = () => page.evaluate(() => (window as unknown as { localDshHost: LocalDshBridge }).localDshHost.getView())
    await expect.poll(async () => (await view()).snapshot?.session.status).toBe('ready')
    await page.locator('[data-composer-card]:visible [data-composer-input][contenteditable="true"]').fill('/goal 梳理资料结构')
    await page.getByRole('button', { name: '发送消息', exact: true }).click()
    await expect(page.getByText('正在梳理资料结构', { exact: true })).toBeVisible()
    const turnId = (await view()).snapshot?.coding?.activeTurnId
    expect(turnId).toBeDefined()
    const dock = page.locator('[data-goal-bar]')
    await dock.getByRole('button', { name: '暂停目标', exact: true }).click()
    await expect(dock).toContainText('已暂停的目标')
    await dock.getByRole('button', { name: '编辑目标', exact: true }).click()
    await dock.getByRole('textbox', { name: '目标内容' }).fill(objective)
    await dock.getByRole('button', { name: '保存目标', exact: true }).click()
    await expect(dock).toContainText(objective)
    await dock.getByRole('button', { name: '恢复目标', exact: true }).click()
    await expect.poll(async () => (await view()).snapshot?.coding?.goal?.activation).toBe('armed')
    expect((await view()).snapshot?.coding?.activeTurnId).toBe(turnId)
    await expect(dock.getByRole('alert')).toHaveCount(0)
    writeFileSync(continueModel, '')
    await expect(page.getByText('资料地图已生成。', { exact: true })).toBeVisible()
    await expect.poll(async () => (await view()).snapshot?.coding?.goal?.phase).toBe('complete')
    await expect(dock).toHaveCount(0)
    expect(readFileSync(join(root, '资料地图.md'), 'utf8')).toBe('# 资料地图\n\n当前工程已核对。\n')
    expect((await view()).snapshot?.coding?.toolCalls).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: 'write-map', status: 'completed' }),
      expect.objectContaining({ id: 'resume-done', status: 'completed' }),
    ]))
    expect(errors).toEqual([])
  } finally {
    await app.close()
    rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  }
})

test('原版加号菜单的目标、计划、权限、模型与日志均可用，重开保留目标并可清除', async ({ browserName: _browserName }, testInfo) => {
  test.setTimeout(150_000)
  const root = mkdtempSync(join(tmpdir(), 'mcu-dsh-composer-'))
  const inherited = Object.fromEntries(Object.entries(process.env).filter((entry): entry is [string, string] =>
    entry[1] !== undefined && !/^(?:ELECTRON_RUN_AS_NODE|MCU_|MCUSTUDIO_HOME|COMMAND_GO_)/u.test(entry[0])))
  const plan = '# 登录修复计划\n\n1. 检查当前实现\n2. 修复并测试\n\n' + '逐项检查组件和真实行为。\n'.repeat(1500) + '\n最终检查：确认全部步骤可执行。'
  const script = [
    { toolCalls: [{ id: 'submitted-plan', name: 'exit_plan_mode', arguments: { plan } }] },
    { text: '计划已提交，等待确认。' },
    { text: '目标执行中', waitForAbort: true },
    { toolCalls: [{ id: 'finish-goal', name: 'update_goal', arguments: { status: 'complete' } }] },
    { text: '开发目标已完成。' },
    { text: '第二个目标执行中', waitForAbort: true },
  ]
  const launch = () => electron.launch({ args: [`--user-data-dir=${join(root, 'profile')}`, join(repo, 'apps/desktop'), '--dsh-local-host'], cwd: repo,
    env: { ...inherited, MCU_DESKTOP_E2E: '1', MCU_WORKSPACE_ROOT: root, MCU_HOST_ENTRY: join(here, 'host-entry.mjs'), MCU_E2E_SCRIPT: JSON.stringify(script) } })
  let app = await launch()
  let page = await app.firstWindow()
  const errors: string[] = []
  page.on('pageerror', error => errors.push(error.message))
  const view = () => page.evaluate(() => (window as unknown as { localDshHost: LocalDshBridge }).localDshHost.getView())
  const input = () => page.locator('[data-composer-card]:visible [data-composer-input][contenteditable="true"]')
  const send = async (text: string) => {
    await input().fill(text)
    await page.getByRole('button', { name: '发送消息', exact: true }).click()
  }
  const add = async (name: RegExp) => {
    await page.getByRole('button', { name: '添加文件或调用指令', exact: true }).click()
    await page.getByRole('option', { name }).click()
  }
  try {
    await expect.poll(async () => (await view()).snapshot?.session.status).toBe('ready')
    await page.getByRole('button', { name: '添加文件或调用指令', exact: true }).click()
    const options = page.getByRole('listbox', { name: '触发候选建议' }).getByRole('option')
    await expect(options).toHaveCount(7)
    for (const name of ['文件', '目标', '计划', '压缩', '权限', '模型', '下载日志']) await expect(options.filter({ hasText: name })).toBeVisible()
    await expect(options.filter({ hasText: '反馈' })).toHaveCount(0)
    await page.screenshot({ path: testInfo.outputPath('composer-menu.png') })
    const chooser = page.waitForEvent('filechooser')
    await page.getByRole('option', { name: /^文件 file/u }).click()
    await (await chooser).setFiles([])

    await add(/^权限 permission/u)
    await page.getByRole('option', { name: /^仅可查看/u }).click()
    await expect.poll(async () => (await view()).snapshot?.coding?.permissionMode).toBe('read-only')
    await add(/^权限 permission/u)
    await page.getByRole('option', { name: /^工作区内修改$/u }).click()
    await expect.poll(async () => (await view()).snapshot?.coding?.permissionMode).toBe('workspace-write')
    await add(/^模型 model/u)
    await page.getByRole('option', { name: 'E2E Model', exact: true }).click()
    await expect.poll(async () => (await view()).snapshot?.coding?.model?.modelId).toBe('e2e-model')

    await add(/^计划 plan/u)
    await send('/plan 制定登录修复计划')
    await expect(page.getByRole('button', { name: '计划模式已开启，按下关闭' })).toBeVisible()
    await expect(page.getByRole('button', { name: '打开计划：登录修复计划', exact: true })).toBeVisible()
    await page.getByRole('button', { name: '打开计划：登录修复计划', exact: true }).click()
    const preview = page.getByRole('region', { name: '登录修复计划', exact: true })
    await expect(preview.getByRole('heading', { name: '登录修复计划' })).toBeVisible()
    await expect(preview).toContainText('修复并测试')
    await expect(preview).toContainText('最终检查：确认全部步骤可执行。')
    await page.screenshot({ path: testInfo.outputPath('plan-preview.png') })
    await page.getByRole('button', { name: '收起右侧边栏', exact: true }).click()
    await page.getByRole('button', { name: '计划模式已开启，按下关闭' }).click()
    await expect.poll(async () => (await view()).snapshot?.coding?.planMode).toBe(false)

    await add(/^目标 goal/u)
    await send('/goal 修复登录并测试')
    const dock = page.locator('[data-goal-bar]')
    await expect(dock).toContainText('修复登录并测试')
    await dock.getByRole('button', { name: '暂停目标', exact: true }).click()
    await expect(dock).toContainText('已暂停的目标')
    await dock.getByRole('button', { name: '编辑目标', exact: true }).click()
    await dock.getByRole('textbox', { name: '目标内容' }).fill('修复登录并补充回归')
    await dock.getByRole('button', { name: '保存目标', exact: true }).click()
    await expect(dock).toContainText('修复登录并补充回归')
    await expect(dock.getByRole('alert')).toHaveCount(0)
    await page.getByRole('button', { name: '停止生成', exact: true }).click()
    await expect.poll(async () => (await view()).snapshot?.coding?.activeTurnId).toBeUndefined()
    await page.screenshot({ path: testInfo.outputPath('paused-goal.png') })
    await dock.getByRole('button', { name: '恢复目标', exact: true }).click()
    await expect(page.getByText('开发目标已完成。', { exact: true })).toBeVisible()
    await expect(dock).toHaveCount(0)
    await expect(page.getByRole('button', { name: '好的回答', exact: true }).first()).toBeVisible()

    await page.getByRole('button', { name: '更多操作', exact: true }).click()
    await page.getByRole('menuitem', { name: '复制会话为 Markdown', exact: true }).click()
    await expect.poll(() => app.evaluate(({ clipboard }) => clipboard.readText())).toContain('# 登录修复计划')
    const zipPath = join(root, 'session-export.zip')
    await app.evaluate(({ dialog }, filePath) => { dialog.showSaveDialog = async () => ({ canceled: false, filePath }) }, zipPath)
    await add(/^下载日志 export/u)
    await expect(page.getByRole('dialog', { name: '会话日志已保存', exact: true })).toBeVisible()
    const archive = unzipSync(readFileSync(zipPath))
    expect(Object.keys(archive).sort()).toEqual(['conversation.md', 'session.json', 'session.jsonl'])
    expect(strFromU8(archive['session.jsonl']!)).toContain('exit_plan_mode')
    expect(strFromU8(archive['conversation.md']!)).toContain('开发目标已完成。')
    await page.getByRole('dialog').getByRole('button', { name: '关闭', exact: true }).last().click()
    await app.evaluate(({ dialog }) => { dialog.showSaveDialog = async () => ({ canceled: true, filePath: undefined }) })
    await add(/^下载日志 export/u)
    await expect(page.getByRole('dialog')).toHaveCount(0)

    await send('/goal 可在运行时清除的目标')
    await expect(dock).toContainText('可在运行时清除的目标')
    await dock.getByRole('button', { name: '暂停目标', exact: true }).click()
    await expect(dock).toContainText('已暂停的目标')
    await expect(dock.getByRole('alert')).toHaveCount(0)
    await dock.getByRole('button', { name: '清除目标', exact: true }).click()
    await expect(dock).toHaveCount(0)
    expect((await view()).snapshot?.coding?.goal).toBeNull()
    await page.getByRole('button', { name: '停止生成', exact: true }).click()
    await expect.poll(async () => (await view()).snapshot?.coding?.activeTurnId).toBeUndefined()

    await send('/plan on')
    await expect.poll(async () => (await view()).snapshot?.coding?.planMode).toBe(true)
    await send('/goal 下次启动后继续的目标')
    await expect(dock).toContainText('待继续的目标')
    await app.close()
    app = await launch()
    page = await app.firstWindow()
    page.on('pageerror', error => errors.push(error.message))
    await page.getByRole('treeitem').filter({ hasText: '制定登录修复计划' }).click()
    const restored = page.locator('[data-goal-bar]')
    await expect(restored).toContainText('下次启动后继续的目标')
    await expect(restored).toContainText('待继续的目标')
    await restored.getByRole('button', { name: '清除目标', exact: true }).click()
    await expect(restored).toHaveCount(0)
    await page.getByRole('button', { name: '计划模式已开启，按下关闭' }).click()
    await page.getByRole('button', { name: '打开计划：登录修复计划', exact: true }).click()
    await expect(page.getByRole('region', { name: '登录修复计划', exact: true })).toContainText('检查当前实现')
    await expect(page.getByRole('region', { name: '登录修复计划', exact: true })).toContainText('最终检查：确认全部步骤可执行。')
    await app.evaluate(({ BrowserWindow }) => { BrowserWindow.getAllWindows()[0]!.setSize(860, 560) })
    await expect.poll(() => page.locator('[data-composer-card]:visible').evaluate(node => {
      const box = node.getBoundingClientRect()
      return node.scrollWidth <= node.clientWidth + 1 && box.bottom <= innerHeight + 1
    })).toBe(true)
    await page.screenshot({ path: testInfo.outputPath('compact-plan-preview.png') })
    expect(errors).toEqual([])
  } finally {
    await app.close()
    rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  }
})
