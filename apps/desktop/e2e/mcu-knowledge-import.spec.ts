import { expect, test, _electron as electron } from '@playwright/test'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { opencodeGoModel } from '../../../packages/desktop-protocol/src/opencode-go.js'
import { hasOpenCodeGoCredential, writeLiveModelPreferences } from './live-model.js'
import { stateRootFor } from './state-root'

const repo = fileURLToPath(new URL('../../../', import.meta.url))
const packageDirectory = process.env['MCU_F072E_E2E_PACKAGE']
const entry = process.env['MCU_F072E_E2E_ENTRY']

test('imports the PY32F072E series once and resolves manual and SDK evidence after restart', async ({}, info) => { // oxlint-disable-line no-empty-pattern
  test.skip(!packageDirectory, 'set MCU_F072E_E2E_PACKAGE to the built PY32F072E directory')
  test.skip(entry !== undefined && !hasOpenCodeGoCredential(), 'Requires a local opencode-go credential in ~/.pi/agent/auth.json')
  test.setTimeout(300_000)
  const source = resolve(packageDirectory!)
  const root = mkdtempSync(join(tmpdir(), 'mcu-knowledge-import-'))
  const workspace = join(root, 'project')
  const profile = join(root, 'profile')
  mkdirSync(workspace)
  writeLiveModelPreferences(profile)
  const part = 'PY32F072C1BT7-E'
  const manifest = JSON.parse(readFileSync(join(source, 'manifest.json'), 'utf8')) as {
    package: { id: string; version: string }; content_fingerprint: string
    format_version: string; structure_profile: string; query_contract: string
    files: { path: string }[]
    assets: { id: string; version: string; content_fingerprint: string; kind: string }[]
    inputs: { source_id: string; version: string; fingerprint: string }[]
  }
  const catalog = join(root, 'catalog.json')
  if (entry !== undefined) {
    const ref = (id: string) => {
      const asset = manifest.assets.find(row => row.id === id)!
      return { id, version: asset.version, content_fingerprint: asset.content_fingerprint }
    }
    const sdk = manifest.inputs.find(row => row.source_id === 'puya:src.sdk')!
    const release = {
      id: 'release:py32f072e-unified',
      package: { id: manifest.package.id, version: manifest.package.version, content_fingerprint: manifest.content_fingerprint },
      format_version: manifest.format_version, structure_profile: manifest.structure_profile, query_contract: manifest.query_contract,
      ruleset_ref: ref('usart-async-config'), sdk_binding_ref: ref('puya.py32f072e.sdk-bindings'),
      sdk_ref: { id: 'PY32F072E-sdk', version: sdk.version, content_fingerprint: sdk.fingerprint },
    }
    writeFileSync(catalog, JSON.stringify({ format: 'mcu-desktop-knowledge-catalog/0.1', packages: [{
      directory: source, release, base: { id: 'base:f072e-e2e' },
      target: { vendor: 'puya', family: 'PY32F072E', part, package_definition_id: 'puya:py32f072e:pkg.lqfp48.c1', instance: 'puya:usart2' },
    }] }))
    mkdirSync(join(workspace, 'EIDE'))
    writeFileSync(join(workspace, 'EIDE', 'Makefile'), 'all:\n\t@echo fixture\n')
    writeFileSync(join(workspace, 'mcustudio.json'), JSON.stringify({
      schemaVersion: 1, displayName: 'F072E 验收工程', defaultBuildConfigId: 'gcc-make',
      buildConfigs: [{ id: 'gcc-make', revision: 1, displayName: 'GCC / Make', entryType: 'makefile',
        entryPath: 'EIDE/Makefile', workdir: 'EIDE', target: 'all', toolchain: 'gcc' }],
      hardware: { part, packageName: 'LQFP48', board: '', note: '', wire: false, target: false },
    }))
  }
  const env = Object.fromEntries(Object.entries(process.env).filter(([key, value]) => value !== undefined
    && !['ELECTRON_RUN_AS_NODE', 'COMMAND_GO_API_KEY', 'MCU_PI_AGENT_DIR', 'MCU_HOST_ENTRY', 'MCU_KNOWLEDGE_ROOT', 'MCU_DESKTOP_E2E', 'MCUSTUDIO_HOME', 'MCU_ELECTRON_PROFILE', 'MCU_MODEL_API_KEY'].includes(key))) as Record<string, string>
  const launch = () => electron.launch({
    args: [`--user-data-dir=${profile}`, join(repo, 'apps', 'desktop'), '--dsh-local-host'], cwd: repo,
    env: { ...env, MCUSTUDIO_HOME: profile, MCU_WORKSPACE_ROOT: workspace, MCU_DESKTOP_DEMO: '',
      ...(entry === undefined ? {} : { MCU_KNOWLEDGE: '1', MCU_KNOWLEDGE_ENTRY: entry, MCU_KNOWLEDGE_CATALOG: catalog,
        MCU_KNOWLEDGE_TIMEOUT_MS: '45000', MCU_MODEL_PROVIDER: opencodeGoModel.providerId, MCU_MODEL_ID: opencodeGoModel.modelId,
        MCU_MODEL_API: opencodeGoModel.api, MCU_MODEL_BASE_URL: opencodeGoModel.baseUrl }) },
  })
  let app = await launch()
  try {
    const page = await app.firstWindow()
    await expect(page).toHaveURL('dsh-local://app/index.html')
    await page.getByRole('tab', { name: '工程', exact: true }).click()
    const project = page.getByRole('region', { name: '工程', exact: true })
    await project.getByRole('button', { name: '浏览知识库', exact: true }).click()
    await expect(project.getByText(/没有已安装的知识包/u)).toBeVisible()
    const importButton = project.getByRole('button', { name: '导入本地知识包' })
    for (const confirm of [false, true, true]) {
      await app.evaluate(({ dialog }, input) => {
        dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [input.source] })
        dialog.showMessageBox = async () => ({ response: input.confirm ? 1 : 0, checkboxChecked: false })
      }, { source, confirm })
      await importButton.click({ timeout: 90_000 })
      await expect(importButton).toBeEnabled({ timeout: 90_000 })
      if (!confirm) await expect(page.getByText(/没有已安装的知识包/u)).toBeVisible()
    }
    await expect(page.getByText('已选中已安装的版本。')).toBeVisible()
    await expect(page.getByText(manifest.content_fingerprint, { exact: true })).toBeVisible()
    await expect(page.getByRole('combobox', { name: '系列与资料版本' }).locator('option')).toHaveCount(1)
    expect(app.windows()).toEqual([page])
    await app.close()
    app = await launch()
    const reopened = await app.firstWindow()
    await reopened.getByRole('tab', { name: '工程', exact: true }).click()
    await reopened.getByRole('button', { name: '浏览知识库', exact: true }).click()
    await expect(reopened.getByText(manifest.content_fingerprint, { exact: true })).toBeVisible()
    const section = reopened.getByRole('region', { name: '系列参考资料' })
    const search = async (query: string) => {
      await section.getByRole('searchbox').fill(query)
      await section.getByRole('button', { name: '搜索', exact: true }).click()
    }
    await search('字符接收')
    await section.getByRole('button', { name: /字符接收.*PDF 第 601–602 页/u }).first().click()
    await expect(section.getByText(/来源版本 0\.2.*§32\.3\.3\.2/u)).toBeVisible()
    await expect(section.getByRole('button', { name: '打开 PDF 原件' })).toBeVisible()
    await reopened.screenshot({ path: info.outputPath('f072e-manual.png') })
    await search('HAL_UART_Receive')
    await section.getByRole('button', { name: /^HAL_UART_Receive\b.*py32f072e_hal_uart\.c:1157/u }).click()
    await expect(section.getByText(/来源版本 1\.1\.2.*py32f072e_hal_uart\.c:1157/u)).toBeVisible()
    if (manifest.files.some(file => /\/source\/.*py32f072e_hal_uart\.c$/u.test(file.path))) {
      await expect(section.locator('pre')).toContainText(/1157\s+HAL_StatusTypeDef HAL_UART_Receive/u)
    }
    await reopened.screenshot({ path: info.outputPath('f072e-sdk.png') })
    await expect(reopened).toHaveURL('dsh-local://app/index.html')
    expect(app.windows()).toEqual([reopened])
    await reopened.getByRole('button', { name: /返回工程/u }).click()
    await expect(reopened.getByRole('button', { name: '浏览知识库', exact: true })).toBeFocused()
    if (entry !== undefined) {
      const binding = reopened.getByRole('region', { name: '工程知识版本' })
      await expect(binding).toBeVisible()
      const choices = binding.getByRole('combobox', { name: '选择固定知识版本' })
      await expect(choices.locator('option')).toHaveCount(2)
      await choices.selectOption({ index: 1 })
      await binding.getByRole('button', { name: '核对绑定' }).click()
      await binding.getByRole('button', { name: '确认绑定' }).click()
      await expect(binding.getByRole('status')).toHaveText('已绑定')
      await reopened.getByRole('tab', { name: /^(对话|Chat)$/u }).click()
      const composer = reopened.locator('[data-composer-input][contenteditable="true"]:visible')
      await composer.fill('只读核对本工程 USART2。先用 mcu_knowledge 获取 project context，并用同一个 context_ref 查询 resources。用 mcu_reference 依次 list、search“字符接收”、open（仅传 operation 和 ref）。收到 open 回执后立即用中文回答完整料号、手册章节和回执定位中的 PDF 页码。无需到工程里找 PDF，无需额外搜索或确认，禁止改文件。')
      await composer.press('Enter')
      const conversation = reopened.locator('[data-conversation-content]')
      await expect(conversation.locator('[data-tool="mcu_knowledge"]').first()).toBeVisible({ timeout: 90_000 })
      await expect(conversation.locator('[data-tool="mcu_reference"]').first()).toBeVisible({ timeout: 100_000 })
      const sessionsDir = join(stateRootFor(profile, workspace), 'agent', 'sessions')
      await expect.poll(() => {
        if (!existsSync(sessionsDir)) return ''
        for (const file of readdirSync(sessionsDir).filter(name => name.endsWith('.jsonl'))) {
          for (const line of readFileSync(join(sessionsDir, file), 'utf8').trim().split('\n').reverse()) {
            try {
              const { message } = JSON.parse(line) as { message?: {
                role: string; stopReason?: string; content?: { type: string; text?: string }[]
              } }
              if (message?.role === 'assistant' && message.stopReason === 'stop') {
                return message.content?.filter(block => block.type === 'text').map(block => block.text).join('\n') ?? ''
              }
            } catch { /* The Host may still be appending the last line. */ }
          }
        }
        return ''
      }, { timeout: 135_000 }).toMatch(/(?=[\s\S]*PY32F072C1BT7-E)(?=[\s\S]*32\.3\.3\.2)(?=[\s\S]*601.{0,12}602)/u)
      await reopened.screenshot({ path: info.outputPath('f072e-session.png') })
    }
    await info.attach('profile', { body: profile, contentType: 'text/plain' })
    console.log('PY32F072E installed profile:', profile)
  } finally {
    // Failure diagnostics must survive a quit confirmation while a model turn is active.
    if (info.errors.length > 0) await app.evaluate(({ app }) => app.exit(1)).catch(() => undefined)
    await app.close()
  }
})
