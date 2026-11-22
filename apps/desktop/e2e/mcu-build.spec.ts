import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { execFileSync, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { BuildListResult, BuildRecordResult, BuildRecordView, CodingMessageBlock, SnapshotV1 } from '@agent-desktop/desktop-protocol'
import { expect, test } from '@playwright/test'
import { _electron as electron, type ElectronApplication, type Locator, type Page } from 'playwright'
import { dshSessionId } from '../renderer/src/adapters/desktop-client/session-id.js'

/**
 * D-04 页面构建切片：真实应用 + 真实 GCC + 用户确认。
 *
 * 覆盖本切片的页面成功路径：打开工程 → 提交 → 待确认（展示实际命令/范围/隔离）
 * → 确认派发 → 结束。成功路径必须以 `succeeded` 且产物可用作为通过条件；退化回
 * 「产物未确认」时本用例必须失败，而不是放宽断言。
 */
const here = dirname(fileURLToPath(import.meta.url))
const repo = resolve(here, '../../..')
const HEX_BYTES = 5657
const HEX_SHA256 = 'f6228c06ce3669377992998a88862440401b4b3eab5cf4c8e3da731a693ed306'
const sdkRoot = process.env.MCU_D04_SDK ?? 'D:/Data/Puya/PY32F072/sdk/PY32F072_Firmware_V1.1.4'
const makePath = process.env.MCU_D04_MAKE ?? join(process.env.USERPROFILE ?? '', '.eide', 'bin', 'builder', 'msys', 'bin', 'make.exe')
const gccPath = process.env.MCU_D04_GCC ?? join(process.env.USERPROFILE ?? '', '.eide', 'tools', 'gcc_arm', 'bin')
const modelProvider = process.env.MCU_D04_MODEL_PROVIDER ?? 'commandcode'
const modelId = process.env.MCU_D04_MODEL_ID ?? 'deepseek/deepseek-v4.1-flash'
const cmakePath = process.env.MCU_D04_CMAKE
const iarPath = process.env.MCU_D04_IAR
const relativeProject = 'Projects/PY32F072-STK/Example/EXTI/EXTI_ToggleLed_IT'

test.describe.configure({ timeout: 300_000 })

function inheritedEnv(): Record<string, string> {
  const inherited = Object.fromEntries(
    Object.entries(process.env).filter(
      (entry): entry is [string, string] => entry[1] !== undefined && !/^(?:ELECTRON_RUN_AS_NODE|MCU_|COMMAND_GO_)/u.test(entry[0]),
    ),
  )
  return inherited
}

/** 可写 D-04 副本：EXTI 工程 + 同级 Drivers，布局与原 SDK 一致。 */
function prepareProject(): { root: string; projectRoot: string } {
  const root = mkdtempSync(join(tmpdir(), 'mcu-e2e-build-'))
  const sdk = join(root, 'sdk')
  const projectRoot = join(sdk, relativeProject)
  cpSync(join(sdkRoot, 'Drivers'), join(sdk, 'Drivers'), { recursive: true })
  for (const dir of ['Inc', 'Src', 'EIDE']) {
    mkdirSync(dirname(join(projectRoot, dir)), { recursive: true })
    cpSync(join(sdkRoot, relativeProject, dir), join(projectRoot, dir), { recursive: true })
  }
  writeFileSync(join(projectRoot, 'mcustudio.json'), `${JSON.stringify({
    schemaVersion: 1,
    displayName: 'EXTI_ToggleLed_IT',
    defaultBuildConfigId: 'gcc-make',
    buildConfigs: [{
      id: 'gcc-make',
      revision: 1,
      displayName: 'GCC / Make（EIDE）',
      entryType: 'makefile',
      entryPath: 'EIDE/Makefile',
      workdir: 'EIDE',
      target: 'all',
      toolchain: 'gcc',
    }],
  }, null, 2)}\n`, 'utf8')
  return { root, projectRoot }
}

type BuildHost = {
  getOperation(input: { operationId: string }): Promise<BuildRecordResult>
  listOperations(input: { limit: number }): Promise<BuildListResult>
}

async function readOperation(page: Page, operationId: string): Promise<BuildRecordResult> {
  return await page.evaluate(id => {
    const host = (window as unknown as { localDshHost: BuildHost }).localDshHost
    return host.getOperation({ operationId: id })
  }, operationId)
}

async function readOperationById(page: Page, operationId: string): Promise<BuildRecordView> {
  return (await readOperation(page, operationId)).view
}

async function listOperationIds(page: Page): Promise<string[]> {
  return await page.evaluate(async () => {
    const host = (window as unknown as { localDshHost: BuildHost }).localDshHost
    const { records } = await host.listOperations({ limit: 20 })
    return records.map(record => record.operationId)
  })
}

const buildCards = '[data-build-card][data-operation-id]'
const detailPanels = '[data-build-detail-panel][data-operation-id]'

async function openBuildTab(page: Page): Promise<Locator> {
  const { workspaceId, sessionId } = await readCodingContext(page)
  const mountedId = dshSessionId(workspaceId, sessionId)
  const conversation = page.locator(`[data-conversation-content][data-conversation-session="${mountedId}"]`)
  if (!await conversation.isVisible()) {
    // A Host session change can precede the DSH selection.
    const row = page.locator(`[data-row-key="session:${mountedId}"]`)
    await expect(conversation.or(row).first()).toBeVisible()
    if (!await conversation.isVisible()) await row.click()
  }
  await expect(conversation).toBeVisible()
  const tab = page.getByRole('tab', { name: '构建', exact: true })
  await tab.click()
  const build = conversation.locator('[data-session-build-view]')
  await expect(build).toBeVisible()
  return build
}

async function openProjectBuildHistory(page: Page): Promise<Locator> {
  await page.getByRole('tab', { name: '工程', exact: true }).click()
  const project = page.locator('[data-project-workspace]:visible')
  const history = project.locator('[data-project-build-history]')
  const disclosure = project.locator('summary').filter({ hasText: /^构建历史$/u })
  await expect(disclosure).toBeVisible()
  if (!await history.isVisible()) await disclosure.click()
  await expect(history).toBeVisible()
  return history
}

function buildCard(build: Locator, operationId: string): Locator {
  return build.locator(`[data-build-card][data-operation-id="${operationId}"]`)
}

function buildDetail(page: Page, operationId: string): Locator {
  return page.locator(`[data-build-detail-panel][data-operation-id="${operationId}"]:visible`)
}

async function closeBuildDetail(detail: Locator): Promise<void> {
  await detail.getByRole('button', { name: /^(关闭|返回会话)$/u }).click()
  await expect(detail).toBeHidden()
}

async function openBuildDetail(page: Page, build: Locator, operationId: string): Promise<Locator> {
  await buildCard(build, operationId).getByRole('button', { name: '查看详情', exact: true }).click()
  const detail = buildDetail(page, operationId)
  await expect(detail.getByText(operationId, { exact: true })).toBeVisible({ timeout: 30_000 })
  return detail
}

async function submitBuild(page: Page, build: Locator, entry?: string): Promise<{ operationId: string; detail: Locator }> {
  await expect(page.locator(`${detailPanels}:visible`)).toHaveCount(0)
  const submit = build.getByRole('button', { name: '构建', exact: true })
  await expect(submit).toBeEnabled({ timeout: 60_000 })
  await submit.click()
  if (entry !== undefined) {
    const choices = build.getByRole('group', { name: '选择构建入口' })
    await expect(choices.getByRole('button')).toHaveCount(2)
    await expect(page.locator(`${detailPanels}:visible`)).toHaveCount(0)
    expect(await listOperationIds(page)).toEqual([])
    await choices.getByRole('button', { name: entry, exact: true }).click()
  }
  const panel = page.locator(`${detailPanels}:visible`)
  await expect(panel).toBeVisible({ timeout: 90_000 })
  const operationId = await panel.getAttribute('data-operation-id')
  if (!operationId) throw new Error('missing operation id in build detail')
  const detail = buildDetail(page, operationId)
  await expect(detail.getByText(operationId, { exact: true })).toBeVisible({ timeout: 90_000 })
  return { operationId, detail }
}

async function pendingBuild(page: Page, build: Locator, entry?: string): Promise<{ operationId: string; detail: Locator }> {
  const submitted = await submitBuild(page, build, entry)
  await expect(submitted.detail.getByRole('heading', { name: '待确认的执行计划', exact: true })).toBeVisible({ timeout: 90_000 })
  return submitted
}

async function readCodingSession(page: Page): Promise<string> {
  return await page.evaluate(async () => {
    const view = await (window as unknown as { localDshHost: { getView(): Promise<{ snapshot?: { coding?: { sessionId?: string } } }> } }).localDshHost.getView()
    return view.snapshot?.coding?.sessionId ?? ''
  })
}

async function waitForReadySession(page: Page): Promise<void> {
  await expect.poll(async () => await page.evaluate(async () => {
    const view = await (window as unknown as { localDshHost: { getView(): Promise<{ snapshot?: { session?: { status?: string } } }> } }).localDshHost.getView()
    return view.snapshot?.session?.status ?? 'none'
  }), { timeout: 120_000, intervals: [500, 1000, 2000] }).toBe('ready')
}

/**
 * 创建并切换到第二个真实会话。
 * DSH 的「新会话」按钮在空会话上会复用当前会话（transport 的 session/create 短路），
 * 所以走桌面自己的会话动作入口，拿到与当前会话不同的 sessionId。
 */
async function createDesktopSession(page: Page): Promise<string | undefined> {
  return await page.evaluate(async () => {
    const host = (window as unknown as {
      localDshHost: {
        getView(): Promise<{ hostInstanceId?: string; snapshot?: { coding?: { workspaceId?: string; sessionId?: string } } }>
        codingAction(input: unknown): Promise<{ sessionId?: string }>
      }
    }).localDshHost
    const view = await host.getView()
    const coding = view.snapshot?.coding
    if (view.hostInstanceId === undefined || coding?.workspaceId === undefined || coding.sessionId === undefined) return undefined
    const result = await host.codingAction({
      kind: 'createSession',
      context: { hostInstanceId: view.hostInstanceId, workspaceId: coding.workspaceId, sessionId: coding.sessionId },
    })
    return result.sessionId
  })
}

interface CodingContext { hostInstanceId: string; workspaceId: string; sessionId: string; workspaceRoot: string }

async function readCodingContext(page: Page): Promise<CodingContext> {
  const view = await page.evaluate(async () => {
    const host = (window as unknown as { localDshHost: { getView(): Promise<{ hostInstanceId?: string; snapshot?: { coding?: { workspaceId?: string; sessionId?: string; workspaceRoot?: string } } }> } }).localDshHost
    const current = await host.getView()
    return {
      hostInstanceId: current.hostInstanceId,
      workspaceId: current.snapshot?.coding?.workspaceId,
      sessionId: current.snapshot?.coding?.sessionId,
      workspaceRoot: current.snapshot?.coding?.workspaceRoot,
    }
  })
  if (view.hostInstanceId === undefined || view.workspaceId === undefined
    || view.sessionId === undefined || view.workspaceRoot === undefined) throw new Error('coding context is not ready')
  return view as CodingContext
}

async function readCodingWorkspaceRoot(page: Page): Promise<string> {
  return await page.evaluate(async () => {
    const view = await (window as unknown as { localDshHost: { getView(): Promise<{ snapshot?: { coding?: { workspaceRoot?: string } } }> } }).localDshHost.getView()
    return (view.snapshot?.coding?.workspaceRoot ?? '').toLowerCase()
  })
}

async function openWorkspaceById(page: Page, workspaceId: string): Promise<void> {
  const context = await readCodingContext(page)
  await page.evaluate(async input => {
    const host = (window as unknown as { localDshHost: { openWorkspace(input: unknown): Promise<unknown> } }).localDshHost
    await host.openWorkspace({
      context: { hostInstanceId: input.context.hostInstanceId, workspaceId: input.context.workspaceId, sessionId: input.context.sessionId },
      workspaceId: input.workspaceId,
    })
  }, { context, workspaceId })
}

async function openWorkspaceError(page: Page, workspaceId: string): Promise<string> {
  try {
    await openWorkspaceById(page, workspaceId)
    return ''
  } catch (error) {
    return error instanceof Error ? error.message : String(error)
  }
}

/** 极简持续构建：先写一行日志（验证部分日志），再睡住等外部终止。 */
function prepareSlowProject(): { root: string; projectRoot: string } {
  const root = mkdtempSync(join(tmpdir(), 'mcu-e2e-c4-'))
  const projectRoot = join(root, 'sdk', relativeProject)
  mkdirSync(join(projectRoot, 'EIDE'), { recursive: true })
  writeFileSync(join(projectRoot, 'EIDE', 'Makefile'), [
    'all:',
    '\t@echo partial-log-start',
    '\t@sleep 120',
    '',
  ].join('\n'))
  writeFileSync(join(projectRoot, 'mcustudio.json'), `${JSON.stringify({
    schemaVersion: 1,
    displayName: 'EXTI_ToggleLed_IT',
    defaultBuildConfigId: 'gcc-make',
    buildConfigs: [{
      id: 'gcc-make',
      revision: 1,
      displayName: 'GCC / Make（EIDE）',
      entryType: 'makefile',
      entryPath: 'EIDE/Makefile',
      workdir: 'EIDE',
      target: 'all',
      toolchain: 'gcc',
    }],
  }, null, 2)}\n`, 'utf8')
  return { root, projectRoot }
}

/** 构建自身制造超过监测上限的变更：用来验证事件溢出按「产物未确认」处理。 */
function prepareOverflowProject(): { root: string; projectRoot: string } {
  const project = prepareSlowProject()
  writeFileSync(join(project.projectRoot, 'EIDE', 'Makefile'), [
    'all:',
    '\t@echo overflow-build-start',
    '\t@i=0; while [ $$i -lt 240 ]; do : > ../overflow-$$i.tmp; i=$$((i+1)); done',
    '\t@sleep 20',
    '',
  ].join('\n'))
  return project
}

function powershell(script: string): string {
  return execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], {
    encoding: 'utf8', timeout: 30_000,
  })
}

/**
 * 操作 Host 是主进程下加载了 `koffi.node` 的 node.mojom.NodeService；
 * Coding Host 同形但不加载它。两个都是 utilityProcess，只能靠模块区分。
 */
function operationHostPid(mainPid: number): number | undefined {
  const listed = powershell(`Get-CimInstance Win32_Process | Where-Object { $_.Name -eq 'electron.exe' -and $_.ParentProcessId -eq ${mainPid} -and $_.CommandLine -like '*node.mojom.NodeService*' } | Select-Object -ExpandProperty ProcessId`)
  const candidates = listed.split(/\s+/u).map(value => Number(value)).filter(value => Number.isInteger(value) && value > 0)
  for (const pid of candidates) {
    try {
      const modules = powershell(`(Get-Process -Id ${pid}).Modules | Where-Object { $_.ModuleName -eq 'koffi.node' } | Select-Object -ExpandProperty ModuleName`)
      if (modules.includes('koffi.node')) return pid
    } catch {
      // 进程已退出或模块不可读：换下一个候选。
    }
  }
  return undefined
}

/** 强制结束后残留的渲染/工具进程可能持有临时 profile；按路径清掉再删目录。 */
function killProcessesMatching(token: string): void {
  try {
    const escaped = token.replace(/'/gu, "''")
    powershell(`Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -like '*${escaped}*' -and $_.Name -ne 'powershell.exe' -and $_.Name -ne 'pwsh.exe' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }`)
  } catch {
    // 清理失败不掩盖原始断言。
  }
}

test('页面提交必须经用户确认后派发，D-04 真实构建成功并给出可用 HEX', async () => {
  expect(process.platform).toBe('win32')
  const { root, projectRoot } = prepareProject()
  let app: ElectronApplication | undefined
  try {
    app = await electron.launch({
      args: [`--user-data-dir=${join(root, 'profile')}`, join(repo, 'apps', 'desktop'), '--dsh-local-host'],
      cwd: repo,
      env: {
        ...inheritedEnv(),
        MCU_WORKSPACE_ROOT: projectRoot,
        MCU_MODEL_PROVIDER: modelProvider,
        MCU_MODEL_ID: modelId,
        MCU_BUILD_MAKE: makePath,
        GCC_PATH: gccPath,
        // 真实 D-04 布局里 Drivers 在工程目录之外；按设计登记为外部监测根。
        MCU_BUILD_EXTERNAL_ROOTS: join(root, 'sdk'),
      },
    })
    const shell = await app.firstWindow()
    await shell.waitForLoadState('domcontentloaded')
    // 等 Coding 会话就绪：构建归属校验要求工程与活动会话是同一工程。
    await waitForReadySession(shell)

    const build = await openBuildTab(shell)

    // 1) 必须先停在待确认，并把实际命令与范围交给页面。
    const { operationId, detail } = await pendingBuild(shell, build)
    expect(app.windows()).toEqual([shell])
    const awaiting = await readOperationById(shell, operationId)
    expect(awaiting.lifecycle).toBe('awaiting_confirmation')
    expect(awaiting.canConfirm).toBe(true)
    expect(awaiting.pendingPlan?.executable.toLowerCase()).toContain('make.exe')
    expect(awaiting.pendingPlan?.argv.some(arg => arg.startsWith('BUILD_DIR='))).toBe(true)
    expect(awaiting.pendingPlan?.cwd.toLowerCase()).toBe(join(projectRoot, 'EIDE').toLowerCase())
    expect(awaiting.pendingPlan?.writeScopes).toContain(projectRoot)
    expect(awaiting.pendingPlan?.outputScope.startsWith(projectRoot)).toBe(true)
    // 确认计划时必须能看到实际隔离等级；partial 必须在页面上显式出现。
    expect(['acl', 'acl-partial']).toContain(awaiting.pendingPlan?.isolation?.level)
    await expect(detail.getByText('Windows ACL', { exact: true })).toBeVisible()
    if (awaiting.pendingPlan?.isolation?.level === 'acl-partial') {
      await expect(detail.getByText(/部分生效（DACL-only）/u).first()).toBeVisible()
    }
    expect(awaiting.executionState).toBeUndefined()
    expect(awaiting.artifacts).toEqual([])

    // 2) 用户确认后才派发。
    await detail.getByRole('button', { name: '确认并派发', exact: true }).click()
    // 用记录轮询判定终态，再核对页面显示；避免文本同时出现在列表与详情里造成歧义。
    await expect.poll(async () => (await readOperationById(shell, operationId)).lifecycle, { timeout: 240_000, intervals: [500, 1000, 2000] }).toBe('ended')
    await expect(detail.getByText('已结束', { exact: true })).toBeVisible()
    const finished = await readOperationById(shell, operationId)
    expect(finished.lifecycle).toBe('ended')
    expect(finished.executionState).toBe('started')
    // 成功路径是本次切片的验收对象：退化回「产物未确认」必须让用例失败。
    expect(finished.outcome).toBe('succeeded')
    expect(finished.hexAvailable).toBe(true)
    expect(finished.artifacts).toHaveLength(1)
    expect(finished.artifacts[0]?.sha256).toBe(HEX_SHA256)
    await expect(detail.getByText('产物未确认', { exact: false })).toHaveCount(0)
    await expect(detail.getByText(HEX_SHA256, { exact: true })).toBeVisible()

    // 3) 归档里确有本次 HEX（与 D-04 基线一致），页面也把同一份产物作为可用结果给出。
    const outputDir = join(projectRoot, '.mcu-desktop', 'mcu', 'builds', finished.operationId, 'output')
    const hexName = readdirSync(outputDir).find(name => name.toLowerCase().endsWith('.hex'))
    expect(hexName).toBeTruthy()
    const hex = readFileSync(join(outputDir, hexName as string))
    expect(hex.length).toBe(HEX_BYTES)
    expect(createHash('sha256').update(hex).digest('hex')).toBe(HEX_SHA256)

    // 归档 result.json 的成功事实必须干净：没有覆盖缺口、没有监测变更、没有证据缺口。
    const archiveDir = join(projectRoot, '.mcu-desktop', 'mcu', 'builds', finished.operationId)
    expect(existsSync(join(archiveDir, 'inputs.json'))).toBe(true)
    expect(existsSync(join(archiveDir, 'build.log'))).toBe(true)
    const archiveResult = JSON.parse(readFileSync(join(archiveDir, 'result.json'), 'utf8'))
    expect(archiveResult.coverage?.gap ?? null).toBeNull()
    expect(archiveResult.monitor?.complete).toBe(true)
    expect(archiveResult.monitor?.changed).toBe(false)
    expect(archiveResult.evidenceGaps).toEqual([])
    expect(archiveResult.snapshotOk).toBe(true)
    console.log('MCU_BUILD_SLICE_EVIDENCE', JSON.stringify({
      coverage: archiveResult.coverage,
      monitor: {
        complete: archiveResult.monitor?.complete,
        changed: archiveResult.monitor?.changed,
        changes: (archiveResult.monitor?.changes ?? []).map((change: { relativePath: string; at: string; root: string }) => ({
          path: change.relativePath, at: change.at, root: change.root,
        })),
      },
      inputsDigest: archiveResult.inputsDigest,
      evidenceGaps: archiveResult.evidenceGaps,
      snapshotOk: archiveResult.snapshotOk,
      projectRoot,
      lifecycle: finished.lifecycle,
      outcome: finished.outcome,
      failureLabel: finished.failureLabel,
      hex: { name: hexName, bytes: hex.length, sha256: createHash('sha256').update(hex).digest('hex') },
      archiveDir: outputDir,
      model: `${modelProvider}/${modelId}`,
    }))
  } finally {
    await app?.close().catch(() => undefined)
    rmSync(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 200 })
  }
})


test('工程配置修订变化后首次确认被阻塞，重新提交后才能派发', async () => {
  expect(process.platform).toBe('win32')
  const { root, projectRoot } = prepareProject()
  let app: ElectronApplication | undefined
  try {
    app = await electron.launch({
      args: [`--user-data-dir=${join(root, 'profile')}`, join(repo, 'apps', 'desktop'), '--dsh-local-host'],
      cwd: repo,
      env: {
        ...inheritedEnv(),
        MCU_WORKSPACE_ROOT: projectRoot,
        MCU_MODEL_PROVIDER: modelProvider,
        MCU_MODEL_ID: modelId,
        MCU_BUILD_MAKE: makePath,
        GCC_PATH: gccPath,
        MCU_BUILD_EXTERNAL_ROOTS: join(root, 'sdk'),
      },
    })
    const shell = await app.firstWindow()
    await shell.waitForLoadState('domcontentloaded')
    await waitForReadySession(shell)
    const build = await openBuildTab(shell)
    const { operationId, detail } = await pendingBuild(shell, build)
    const awaiting = await readOperationById(shell, operationId)
    expect(awaiting.lifecycle).toBe('awaiting_confirmation')

    // 在待确认期间修改磁盘配置并递增修订；确认入口必须重读它。
    const configPath = join(projectRoot, 'mcustudio.json')
    const config = JSON.parse(readFileSync(configPath, 'utf8')) as {
      buildConfigs: Array<{ revision: number }>
    }
    const target = config.buildConfigs[0]
    if (target === undefined) throw new Error('build config missing')
    target.revision += 1
    writeFileSync(configPath, `${JSON.stringify(config, null, 2)}\n`, 'utf8')

    await detail.getByRole('button', { name: '确认并派发', exact: true }).click()
    // 页面显示阻塞结果和实际原因。
    await expect(detail.getByText(/未派发：被阻塞（工程配置或构建失败）：build config revision is no longer current/u)).toBeVisible({ timeout: 60_000 })
    await expect(detail.getByText('被阻塞', { exact: true }).first()).toBeVisible()
    await expect(detail.getByText(/已确认并派发/u)).toHaveCount(0)
    const blocked = await readOperationById(shell, operationId)
    expect(blocked.lifecycle).toBe('ended')
    expect(blocked.outcome).toBe('blocked')
    expect(blocked.hexAvailable).toBe(false)

    // 用新修订重新提交后再确认，才可能真正构建。
    await closeBuildDetail(detail)
    const next = await pendingBuild(shell, build)
    await expect(next.detail.getByRole('heading', { name: /@2$/u })).toBeVisible()
    await next.detail.getByRole('button', { name: '确认并派发', exact: true }).click()
    await expect.poll(async () => (await readOperationById(shell, next.operationId)).lifecycle, { timeout: 240_000, intervals: [500, 1000, 2000] }).toBe('ended')
    const finished = await readOperationById(shell, next.operationId)
    expect(finished.outcome).toBe('succeeded')
    expect(finished.hexAvailable).toBe(true)
  } finally {
    await app?.close().catch(() => undefined)
    rmSync(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 200 })
  }
})


test('G17-C4 页面停止运行后为 stopped 且不提供可用 HEX', async () => {
  expect(process.platform).toBe('win32')
  const { root, projectRoot } = prepareProject()
  writeFileSync(join(projectRoot, 'EIDE', 'Makefile'), [
    'all:',
    '\t@echo slow-build-start',
    '\t@ping -n 120 127.0.0.1 > /dev/null 2>&1',
    '',
  ].join('\n'))
  let app: ElectronApplication | undefined
  try {
    app = await electron.launch({
      args: [`--user-data-dir=${join(root, 'profile')}`, join(repo, 'apps', 'desktop'), '--dsh-local-host'],
      cwd: repo,
      env: {
        ...inheritedEnv(),
        MCU_WORKSPACE_ROOT: projectRoot,
        MCU_MODEL_PROVIDER: modelProvider,
        MCU_MODEL_ID: modelId,
        MCU_BUILD_MAKE: makePath,
        GCC_PATH: gccPath,
        MCU_BUILD_EXTERNAL_ROOTS: join(root, 'sdk'),
      },
    })
    const shell = await app.firstWindow()
    await shell.waitForLoadState('domcontentloaded')
    await waitForReadySession(shell)
    const build = await openBuildTab(shell)
    const { operationId, detail } = await pendingBuild(shell, build)
    await detail.getByRole('button', { name: '确认并派发', exact: true }).click()
    await expect.poll(async () => (await readOperationById(shell, operationId)).lifecycle, { timeout: 60_000, intervals: [200, 500, 1000] }).toBe('running')
    await detail.getByRole('button', { name: /^(停止运行|停止构建)$/u }).click()
    await expect.poll(async () => (await readOperationById(shell, operationId)).lifecycle, { timeout: 120_000, intervals: [500, 1000, 2000] }).toBe('stopped')
    const stopped = await readOperationById(shell, operationId)
    expect(stopped.lifecycle).toBe('stopped')
    expect(stopped.hexAvailable).toBe(false)
    expect(stopped.artifacts).toEqual([])
    await expect(detail.getByText('暂无已确认产物', { exact: true })).toBeVisible()
  } finally {
    await app?.close().catch(() => undefined)
    rmSync(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 200 })
  }
})


test('G17-C3 非零退出显示构建失败且不提供可用 HEX', async () => {
  expect(process.platform).toBe('win32')
  const { root, projectRoot } = prepareProject()
  writeFileSync(join(projectRoot, 'EIDE', 'Makefile'), 'all:\n\t@exit 2\n')
  let app: ElectronApplication | undefined
  try {
    app = await electron.launch({
      args: [`--user-data-dir=${join(root, 'profile')}`, join(repo, 'apps', 'desktop'), '--dsh-local-host'],
      cwd: repo,
      env: {
        ...inheritedEnv(),
        MCU_WORKSPACE_ROOT: projectRoot,
        MCU_MODEL_PROVIDER: modelProvider,
        MCU_MODEL_ID: modelId,
        MCU_BUILD_MAKE: makePath,
        GCC_PATH: gccPath,
        MCU_BUILD_EXTERNAL_ROOTS: join(root, 'sdk'),
      },
    })
    const shell = await app.firstWindow()
    await shell.waitForLoadState('domcontentloaded')
    await waitForReadySession(shell)
    const build = await openBuildTab(shell)
    const { operationId, detail } = await pendingBuild(shell, build)
    await detail.getByRole('button', { name: '确认并派发', exact: true }).click()
    await expect.poll(async () => (await readOperationById(shell, operationId)).lifecycle, { timeout: 120_000, intervals: [500, 1000, 2000] }).toBe('ended')
    const failed = await readOperationById(shell, operationId)
    expect(failed.outcome).toBe('failed')
    expect(failed.hexAvailable).toBe(false)
    expect(failed.artifacts).toEqual([])
    await expect(detail.getByText('构建失败', { exact: true }).first()).toBeVisible()
  } finally {
    await app?.close().catch(() => undefined)
    rmSync(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 200 })
  }
})


/**
 * G17-C3：同一工程先成功后失败，失败记录不能继承上一轮的可用 HEX。
 */
test('G17-C3 页面：失败构建不继承上一轮可用 HEX', async () => {
  expect(process.platform).toBe('win32')
  const { root, projectRoot } = prepareProject()
  let app: ElectronApplication | undefined
  try {
    app = await electron.launch({
      args: [`--user-data-dir=${join(root, 'profile')}`, join(repo, 'apps', 'desktop'), '--dsh-local-host'],
      cwd: repo,
      env: {
        ...inheritedEnv(),
        MCU_WORKSPACE_ROOT: projectRoot,
        MCU_MODEL_PROVIDER: modelProvider,
        MCU_MODEL_ID: modelId,
        MCU_BUILD_MAKE: makePath,
        GCC_PATH: gccPath,
        MCU_BUILD_EXTERNAL_ROOTS: join(root, 'sdk'),
      },
    })
    const shell = await app.firstWindow()
    await shell.waitForLoadState('domcontentloaded')
    await waitForReadySession(shell)
    const build = await openBuildTab(shell)

    // 第一轮：成功并留下可用 HEX。
    const first = await pendingBuild(shell, build)
    await first.detail.getByRole('button', { name: '确认并派发', exact: true }).click()
    await expect.poll(async () => (await readOperationById(shell, first.operationId)).lifecycle, {
      timeout: 240_000, intervals: [500, 1000, 2000],
    }).toBe('ended')
    const succeeded = await readOperationById(shell, first.operationId)
    expect(succeeded.outcome).toBe('succeeded')
    expect(succeeded.hexAvailable).toBe(true)

    await closeBuildDetail(first.detail)

    // 第二轮：构建入口改为非零退出；上一轮的 HEX 仍在磁盘上。
    writeFileSync(join(projectRoot, 'EIDE', 'Makefile'), 'all:\n\t@exit 2\n')
    const second = await pendingBuild(shell, build)
    expect(second.operationId).not.toBe(first.operationId)
    await second.detail.getByRole('button', { name: '确认并派发', exact: true }).click()
    await expect.poll(async () => (await readOperationById(shell, second.operationId)).lifecycle, {
      timeout: 120_000, intervals: [500, 1000, 2000],
    }).toBe('ended')
    const failed = await readOperationById(shell, second.operationId)
    expect(failed.outcome).toBe('failed')
    expect(failed.hexAvailable).toBe(false)
    expect(failed.artifacts).toEqual([])
    // 上一轮记录仍可用；失败记录自己的输出目录里没有 HEX。
    expect((await readOperationById(shell, first.operationId)).hexAvailable).toBe(true)
    const hexes = readdirSync(join(projectRoot, '.mcu-desktop', 'mcu', 'builds', second.operationId, 'output'))
      .filter(name => name.toLowerCase().endsWith('.hex'))
    expect(hexes).toEqual([])

    await expect(second.detail.getByText('构建失败', { exact: true }).first()).toBeVisible({ timeout: 30_000 })
    await expect(second.detail.getByText('暂无已确认产物', { exact: true })).toBeVisible()
    await expect(second.detail.getByText(HEX_SHA256, { exact: true })).toHaveCount(0)
    await closeBuildDetail(second.detail)
    const firstAgain = await openBuildDetail(shell, build, first.operationId)
    await expect(firstAgain.getByText(HEX_SHA256, { exact: true })).toBeVisible({ timeout: 30_000 })
    console.log('MCU_G17_C3_STALE_HEX_EVIDENCE', JSON.stringify({
      success: first.operationId,
      failed: second.operationId,
      staleHexInFailedArchive: hexes.length,
    }))
  } finally {
    if (app !== undefined) {
      const closed = await Promise.race([
        app.close().then(() => true).catch(() => true),
        new Promise<boolean>(resolve => setTimeout(() => resolve(false), 8_000)),
      ])
      if (!closed) {
        const pid = app.process().pid
        if (pid !== undefined) spawnSync('taskkill', ['/F', '/T', '/PID', String(pid)], { stdio: 'ignore' })
      }
    }
    rmSync(root, { recursive: true, force: true, maxRetries: 40, retryDelay: 250 })
  }
})


/**
 * G17-C2：同一工程的 A/B 两个会话。
 *
 * A 运行期间用一次真实写入放行构建，同时构成输入变化：make 正常退出（0）也只能
 * 得到「产物未确认」。B 在 A 占用工程时只能排队，A 结束后进入待确认；此时 B 重提
 * 必须生成新操作，旧项被替代并给出页面提示，而不是沿用旧计划。
 */
test('G17-C2 页面：A 运行中输入变化降级为产物未确认，B 重提替代旧计划', async () => {
  expect(process.platform).toBe('win32')
  const { root, projectRoot } = prepareProject()
  // D-04 配方：sleep 结束后 make 正常退出 0。ping 在受限令牌下会以 1 退出，
  // sleep.exe 与 make.exe 同目录且已在构建 PATH 上，不依赖网络与额外权限。
  writeFileSync(join(projectRoot, 'EIDE', 'Makefile'), [
    'all:',
    '\t@echo slow-build-start',
    '\t@sleep 30',
    '\t@echo slow-build-end',
    '',
  ].join('\n'))
  let app: ElectronApplication | undefined
  try {
    app = await electron.launch({
      args: [`--user-data-dir=${join(root, 'profile')}`, join(repo, 'apps', 'desktop'), '--dsh-local-host'],
      cwd: repo,
      env: {
        ...inheritedEnv(),
        MCU_WORKSPACE_ROOT: projectRoot,
        MCU_MODEL_PROVIDER: modelProvider,
        MCU_MODEL_ID: modelId,
        MCU_BUILD_MAKE: makePath,
        GCC_PATH: gccPath,
        MCU_BUILD_EXTERNAL_ROOTS: join(root, 'sdk'),
      },
    })
    const shell = await app.firstWindow()
    await shell.waitForLoadState('domcontentloaded')
    await waitForReadySession(shell)
    const sessionA = await readCodingSession(shell)
    expect(sessionA).not.toBe('')

    const build = await openBuildTab(shell)

    // 1) A 会话提交并派发到运行中。
    const first = await pendingBuild(shell, build)
    const awaitingA = await readOperationById(shell, first.operationId)
    expect(awaitingA.lifecycle).toBe('awaiting_confirmation')
    expect(awaitingA.sessionId).toBe(sessionA)
    await first.detail.getByRole('button', { name: '确认并派发', exact: true }).click()
    await expect.poll(async () => (await readOperationById(shell, awaitingA.operationId)).lifecycle, {
      timeout: 60_000, intervals: [200, 500, 1000],
    }).toBe('running')
    console.log('[C2] A running', awaitingA.operationId, 'session', sessionA)

    await closeBuildDetail(first.detail)

    // 2) 同一工程的另一个会话 B：A 占用工程时提交只能排队。
    const created = await createDesktopSession(shell)
    expect(created).toBeTruthy()
    expect(created).not.toBe(sessionA)
    await expect.poll(async () => await readCodingSession(shell), {
      timeout: 120_000, intervals: [500, 1000, 2000],
    }).toBe(created)
    await waitForReadySession(shell)
    const sessionB = await readCodingSession(shell)
    expect(sessionB).toBe(created)
    console.log('[C2] B active', sessionB)

    const buildB = await openBuildTab(shell)
    const second = await submitBuild(shell, buildB)
    await expect.poll(async () => (await readOperationById(shell, second.operationId)).lifecycle, {
      timeout: 90_000, intervals: [500, 1000, 2000],
    }).toBe('waiting')
    const queued = await readOperationById(shell, second.operationId)
    expect(queued.pendingPlan).toBeUndefined()
    expect(queued.canConfirm).toBe(false)
    expect(queued.operationId).not.toBe(awaitingA.operationId)
    expect(queued.sessionId).toBe(sessionB)
    await expect(second.detail.locator('[data-build-detail-status]')).toHaveText('等待派发', { timeout: 30_000 })
    console.log('[C2] B queued', queued.operationId, queued.lifecycle)

    // 3) 运行窗口内写入一个输入文件：make 仍以 0 正常退出，但输入证据已变化，
    //    因此只能是「产物未确认」，不能因为退出 0 就给出可用 HEX。
    writeFileSync(join(projectRoot, 'Src', 'c2-input-change.c'), '/* changed while A was running */\n')
    await expect.poll(async () => (await readOperationById(shell, awaitingA.operationId)).lifecycle, {
      timeout: 120_000, intervals: [500, 1000, 2000],
    }).toBe('ended')
    const unverified = await readOperationById(shell, awaitingA.operationId)
    if (unverified.outcome !== 'unverified') {
      console.log('[C2] A unexpected result', JSON.stringify({
        outcome: unverified.outcome,
        failureCode: unverified.failureCode,
        failureLabel: unverified.failureLabel,
        executionState: unverified.executionState,
        logs: (unverified.logs ?? []).map(line => line.text),
      }))
    }
    expect(unverified.outcome).toBe('unverified')
    expect(unverified.failureCode).toBe('artifact_missing')
    expect(unverified.executionState).toBe('started')
    expect(unverified.hexAvailable).toBe(false)
    expect((unverified.logs ?? []).some(line => line.text.includes('slow-build-start'))).toBe(true)
    expect((unverified.logs ?? []).some(line => line.text.includes('slow-build-end'))).toBe(true)

    const archive = JSON.parse(readFileSync(join(projectRoot, '.mcu-desktop', 'mcu', 'builds', awaitingA.operationId, 'result.json'), 'utf8'))
    expect(archive.outcome).toBe('unverified')
    expect(archive.monitor?.complete).toBe(true)
    expect(archive.monitor?.changed).toBe(true)
    expect((archive.monitor?.changes ?? []).length).toBeGreaterThan(0)

    await closeBuildDetail(second.detail)
    const projectHistory = await openProjectBuildHistory(shell)
    const historyA = await openBuildDetail(shell, projectHistory, awaitingA.operationId)
    await expect(historyA.getByText('产物未确认：不提供可用 HEX，请查看证据与失败原因。')).toBeVisible({ timeout: 30_000 })
    await expect(historyA.getByText('产物缺失或归属不明（artifact_missing）').first()).toBeVisible()
    await closeBuildDetail(historyA)
    await openBuildTab(shell)

    // 4) A 释放工程后 B 才能进入待确认；排在后面的操作没有提前拿到计划。
    await expect.poll(async () => (await readOperationById(shell, queued.operationId)).lifecycle, {
      timeout: 120_000, intervals: [500, 1000, 2000],
    }).toBe('awaiting_confirmation')
    const awaitingB = await readOperationById(shell, queued.operationId)
    expect(awaitingB.sessionId).toBe(sessionB)
    expect(awaitingB.canConfirm).toBe(true)
    const queuedDetail = await openBuildDetail(shell, buildB, queued.operationId)
    await expect(queuedDetail.getByText('待确认的执行计划', { exact: true })).toBeVisible({ timeout: 30_000 })
    await closeBuildDetail(queuedDetail)

    // 5) B 重提：生成新操作，旧项转 cancelled 并记录替代关系。
    const retried = await pendingBuild(shell, buildB)
    await expect.poll(async () => ((await readOperationById(shell, queued.operationId)).replacedBy ?? '').startsWith('op-'), {
      timeout: 90_000, intervals: [300, 500, 1000],
    }).toBe(true)
    const replaced = await readOperationById(shell, queued.operationId)
    expect(replaced.lifecycle).toBe('cancelled')
    expect(replaced.outcome).toBe('not_evaluated')
    const replacementId = replaced.replacedBy
    expect(replacementId).toBeTruthy()
    expect(replacementId).not.toBe(queued.operationId)
    expect(replacementId).toBe(retried.operationId)

    await expect.poll(async () => (await readOperationById(shell, retried.operationId)).lifecycle, {
      timeout: 120_000, intervals: [500, 1000, 2000],
    }).toBe('awaiting_confirmation')
    const replacement = await readOperationById(shell, retried.operationId)
    expect(replacement.operationId).not.toBe(queued.operationId)
    expect(replacement.sessionId).toBe(sessionB)

    // 页面必须显示替代提示，而不是继续展示旧计划；记录总数不因重提而膨胀。
    await closeBuildDetail(retried.detail)
    const replacedDetail = await openBuildDetail(shell, buildB, queued.operationId)
    await expect(replacedDetail.getByText(`已被新提交替代（${replacementId}），旧计划不再生效。`)).toBeVisible({ timeout: 30_000 })
    await expect(replacedDetail.getByText('已取消', { exact: true }).first()).toBeVisible()
    await closeBuildDetail(replacedDetail)
    await expect((await openProjectBuildHistory(shell)).locator(buildCards)).toHaveCount(3, { timeout: 30_000 })
    expect((await listOperationIds(shell)).sort()).toEqual([awaitingA.operationId, queued.operationId, retried.operationId].sort())
    await openBuildTab(shell)

    // 6) B 取消本会话的待确认计划。
    const replacementDetail = await openBuildDetail(shell, buildB, retried.operationId)
    await expect(replacementDetail.getByText('待确认的执行计划', { exact: true })).toBeVisible({ timeout: 30_000 })
    await replacementDetail.getByRole('button', { name: '取消构建', exact: true }).click()
    await expect.poll(async () => (await readOperationById(shell, retried.operationId)).lifecycle, {
      timeout: 60_000, intervals: [500, 1000, 2000],
    }).toBe('cancelled')
    console.log('MCU_G17_C2_EVIDENCE', JSON.stringify({
      sessionA,
      sessionB,
      operationA: awaitingA.operationId,
      operationB: queued.operationId,
      replacement: replacementId,
      aOutcome: unverified.outcome,
      aFailureCode: unverified.failureCode,
      monitorChanged: archive.monitor?.changed,
      projectRoot,
    }))
  } finally {
    if (app !== undefined) {
      // 运行中或待确认项会让优雅退出弹确认框；给优雅退出一个有限窗口，超时就结束整棵树。
      // 不再等待 close 的原始 promise：应用已退出时它可能一直不落定。
      const closed = await Promise.race([
        app.close().then(() => true).catch(() => true),
        new Promise<boolean>(resolve => setTimeout(() => resolve(false), 8_000)),
      ])
      if (!closed) {
        const pid = app.process().pid
        if (pid !== undefined) spawnSync('taskkill', ['/F', '/T', '/PID', String(pid)], { stdio: 'ignore' })
      }
    }
    rmSync(root, { recursive: true, force: true, maxRetries: 40, retryDelay: 250 })
  }
})


test('G17-C1 切到新会话后仍能按原 operationId 查回构建记录', async () => {
  expect(process.platform).toBe('win32')
  const { root, projectRoot } = prepareProject()
  const launch = async (): Promise<ElectronApplication> => await electron.launch({
    args: [`--user-data-dir=${join(root, 'profile')}`, join(repo, 'apps', 'desktop'), '--dsh-local-host'],
    cwd: repo,
    env: {
      ...inheritedEnv(),
      MCU_WORKSPACE_ROOT: projectRoot,
      MCU_MODEL_PROVIDER: modelProvider,
      MCU_MODEL_ID: modelId,
      MCU_BUILD_MAKE: makePath,
      GCC_PATH: gccPath,
      MCU_BUILD_EXTERNAL_ROOTS: join(root, 'sdk'),
    },
  })
  let app: ElectronApplication | undefined
  try {
    app = await launch()
    const shell = await app.firstWindow()
    await shell.waitForLoadState('domcontentloaded')
    await waitForReadySession(shell)
    const build = await openBuildTab(shell)
    const { operationId, detail } = await pendingBuild(shell, build)
    await detail.getByRole('button', { name: '确认并派发', exact: true }).click()
    await expect.poll(async () => (await readOperationById(shell, operationId)).lifecycle, { timeout: 240_000, intervals: [500, 1000, 2000] }).toBe('ended')
    const { view: before, resultCount } = await readOperation(shell, operationId)
    expect(resultCount).toBeGreaterThan(0)
    expect(before.outcome).toBe('succeeded')
    expect(typeof before.sessionId).toBe('string')

    await closeBuildDetail(detail)

    // 切到真实的新会话：构建记录归属原会话，但跨会话仍必须可查。
    const sessionB = await createDesktopSession(shell)
    expect(sessionB).toBeTruthy()
    expect(sessionB).not.toBe(before.sessionId)
    await expect.poll(async () => await readCodingSession(shell), {
      timeout: 120_000, intervals: [500, 1000, 2000],
    }).toBe(sessionB)
    await waitForReadySession(shell)
    expect(await readCodingSession(shell)).toBe(sessionB)

    const buildB = await openBuildTab(shell)
    await expect(buildB.getByText('此会话暂无通过「构建」发起的记录。', { exact: true })).toBeVisible({ timeout: 60_000 })
    await expect(buildCard(buildB, operationId)).toHaveCount(0)
    const historical = await openBuildDetail(shell, await openProjectBuildHistory(shell), operationId)
    await expect(historical.getByText(HEX_SHA256, { exact: true })).toBeVisible()
    await expect(historical.locator('[data-build-log]')).toContainText(/\S/u)
    await expect(historical.getByText('此记录由其他会话发起。切换到发起会话可继续操作。', { exact: true })).toBeVisible()
    const actionButtons = historical.getByRole('button', { name: /^(确认并派发|取消构建|停止运行|停止构建|重新核对|重新核对释放)$/u })
    await expect(actionButtons.and(historical.locator('button:enabled'))).toHaveCount(0)
    expect(app.windows()).toEqual([shell])

    const after = await readOperationById(shell, operationId)
    expect(after.operationId).toBe(before.operationId)
    expect(after.sessionId).toBe(before.sessionId)
    expect(after.outcome).toBe('succeeded')
    expect(after.hexAvailable).toBe(true)
    expect((after.logs ?? []).length).toBeGreaterThan(0)

    // 同路径重开：关闭应用后以同一 profile 和同一工程路径重启。
    // 工程身份与记录必须沿用，不能因为重开生成第二个工程或丢掉历史。
    await app.close()
    app = await launch()
    const reopenedShell = await app.firstWindow()
    await reopenedShell.waitForLoadState('domcontentloaded')
    await waitForReadySession(reopenedShell)
    const reopenedBuild = await openProjectBuildHistory(reopenedShell)
    const reopenedDetail = await openBuildDetail(reopenedShell, reopenedBuild, operationId)
    await expect(reopenedDetail.locator('[data-build-log]')).toContainText(/\S/u)
    const { view: reopened, resultCount: reopenedResultCount } = await readOperation(reopenedShell, operationId)
    expect(reopenedResultCount).toBe(resultCount)
    expect(reopened.projectId).toBe(before.projectId)
    expect(reopened.sessionId).toBe(before.sessionId)
    expect(reopened.outcome).toBe('succeeded')
    expect(reopened.hexAvailable).toBe(true)
    expect((reopened.logs ?? []).length).toBeGreaterThan(0)
    const reopenedIds = await listOperationIds(reopenedShell)
    expect(reopenedIds).toEqual([operationId])
    console.log('MCU_G17_C1_REOPEN_EVIDENCE', JSON.stringify({
      operationId: before.operationId,
      projectId: before.projectId,
      lifecycle: reopened.lifecycle,
      hexAvailable: reopened.hexAvailable,
      records: reopenedIds.length,
    }))
  } finally {
    await app?.close().catch(() => undefined)
    rmSync(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 200 })
  }
})


/**
 * G17-C3：监测事件溢出（监测丢失）时页面只给「产物未确认」。
 *
 * 构建配方在运行窗口内制造 240 个文件变更，超过监测上限；即使 make 退出 0，输入
 * 覆盖也已不完整，页面与归档都不能给出可用 HEX。
 */
test('G17-C3 页面：监测事件溢出后只给出产物未确认', async () => {
  expect(process.platform).toBe('win32')
  const { root, projectRoot } = prepareOverflowProject()
  let app: ElectronApplication | undefined
  try {
    app = await electron.launch({
      args: [`--user-data-dir=${join(root, 'profile')}`, join(repo, 'apps', 'desktop'), '--dsh-local-host'],
      cwd: repo,
      env: {
        ...inheritedEnv(),
        MCU_WORKSPACE_ROOT: projectRoot,
        MCU_BUILD_MAKE: makePath,
        GCC_PATH: gccPath,
        MCU_BUILD_EXTERNAL_ROOTS: join(root, 'sdk'),
      },
    })
    const shell = await app.firstWindow()
    await shell.waitForLoadState('domcontentloaded')
    await waitForReadySession(shell)
    const build = await openBuildTab(shell)
    const { operationId, detail } = await pendingBuild(shell, build)
    await detail.getByRole('button', { name: '确认并派发', exact: true }).click()
    await expect.poll(async () => (await readOperationById(shell, operationId)).lifecycle, {
      timeout: 120_000, intervals: [500, 1000, 2000],
    }).toBe('ended')

    const view = await readOperationById(shell, operationId)
    expect(view.outcome).toBe('unverified')
    expect(view.failureCode).toBe('artifact_missing')
    expect(view.hexAvailable).toBe(false)
    expect(view.artifacts).toEqual([])
    const archive = JSON.parse(readFileSync(join(projectRoot, '.mcu-desktop', 'mcu', 'builds', operationId, 'result.json'), 'utf8'))
    expect(archive.outcome).toBe('unverified')
    expect(archive.monitor?.overflow).toBe(true)
    expect(archive.monitor?.changed).toBe(true)

    await expect(detail.getByText('产物未确认：不提供可用 HEX，请查看证据与失败原因。')).toBeVisible({ timeout: 30_000 })
    await expect(detail.getByText('暂无已确认产物', { exact: true })).toBeVisible()
    await expect(detail.getByText('构建成功')).toHaveCount(0)
    console.log('MCU_G17_C3_OVERFLOW_EVIDENCE', JSON.stringify({
      operationId: operationId,
      outcome: view.outcome,
      failureCode: view.failureCode,
      overflow: archive.monitor?.overflow,
      changed: archive.monitor?.changed,
    }))
  } finally {
    if (app !== undefined) {
      const closed = await Promise.race([
        app.close().then(() => true).catch(() => true),
        new Promise<boolean>(resolve => setTimeout(() => resolve(false), 8_000)),
      ])
      if (!closed) {
        const pid = app.process().pid
        if (pid !== undefined) spawnSync('taskkill', ['/F', '/T', '/PID', String(pid)], { stdio: 'ignore' })
      }
    }
    rmSync(root, { recursive: true, force: true, maxRetries: 40, retryDelay: 250 })
  }
})


/**
 * G17-C4：构建运行中操作 Host 进程被强制结束。
 *
 * 页面必须报 Host 不可用而不是给成功/可用 HEX；结束主进程（Job kill-on-close 收敛
 * 执行链）后重启同一 profile，旧操作恢复为 `result_unknown` + `release_pending`，
 * 已写入的部分日志仍可查，且不自动重放。
 */
test('G17-C4 页面：操作 Host 失联后记录不可用，重启恢复为结果未知并保留部分日志', async () => {
  expect(process.platform).toBe('win32')
  const { root, projectRoot } = prepareSlowProject()
  const profile = join(root, 'profile')
  const launch = async (): Promise<ElectronApplication> => await electron.launch({
    args: [`--user-data-dir=${profile}`, join(repo, 'apps', 'desktop'), '--dsh-local-host'],
    cwd: repo,
    env: {
      ...inheritedEnv(),
      MCU_WORKSPACE_ROOT: projectRoot,
      MCU_BUILD_MAKE: makePath,
      GCC_PATH: gccPath,
      MCU_BUILD_EXTERNAL_ROOTS: join(root, 'sdk'),
    },
  })
  let app: ElectronApplication | undefined
  let operationId = ''
  try {
    app = await launch()
    const shell = await app.firstWindow()
    await shell.waitForLoadState('domcontentloaded')
    await waitForReadySession(shell)
    const build = await openBuildTab(shell)
    const submitted = await pendingBuild(shell, build)
    operationId = submitted.operationId
    const sessionId = await readCodingSession(shell)
    await submitted.detail.getByRole('button', { name: '确认并派发', exact: true }).click()
    await expect.poll(async () => (await readOperationById(shell, operationId)).lifecycle, {
      timeout: 60_000, intervals: [200, 500, 1000],
    }).toBe('running')
    // 先确认部分日志已写入，再让 Host 消失。
    await expect.poll(async () => ((await readOperationById(shell, operationId)).logs ?? []).some(line => line.text.includes('partial-log-start')), {
      timeout: 60_000, intervals: [300, 500, 1000],
    }).toBe(true)

    const mainPid = await app.evaluate(() => process.pid)
    const hostPid = operationHostPid(mainPid)
    expect(hostPid).toBeTruthy()
    spawnSync('taskkill', ['/F', '/PID', String(hostPid)], { stdio: 'ignore' })

    // Host 不在：页面只能报不可用，不能显示成功或可用 HEX。
    await expect(submitted.detail.getByText(/operation host is not running/u).first()).toBeVisible({ timeout: 60_000 })
    await expect(submitted.detail.getByText('暂无已确认产物', { exact: true })).toBeVisible()
    await expect(submitted.detail.getByText('构建成功', { exact: true })).toHaveCount(0)

    // 结束主进程（Job kill-on-close 收敛执行链），再用同一 profile 重启。
    const launcher = app.process()
    spawnSync('taskkill', ['/F', '/PID', String(mainPid)], { stdio: 'ignore' })
    await new Promise<void>(resolve => {
      const timer = setTimeout(resolve, 20_000)
      launcher.once('exit', () => { clearTimeout(timer); resolve() })
    })
    app = undefined
    killProcessesMatching(profile)
    await new Promise(resolve => setTimeout(resolve, 2_000))

    app = await launch()
    const restarted = await app.firstWindow()
    await restarted.waitForLoadState('domcontentloaded')
    await waitForReadySession(restarted)
    await expect.poll(() => readCodingSession(restarted)).toBe(sessionId)
    const buildAgain = await openBuildTab(restarted)
    await expect.poll(async () => (await readOperationById(restarted, operationId)).lifecycle, {
      timeout: 120_000, intervals: [500, 1000, 2000],
    }).toBe('result_unknown')
    const recovered = await readOperationById(restarted, operationId)
    expect(recovered.outcome).toBeUndefined()
    expect(recovered.hexAvailable).toBe(false)
    expect(recovered.artifacts).toEqual([])
    expect(recovered.release?.state).toBe('release_pending')
    expect(recovered.recovery?.reason).toBe('host_restart')
    expect((recovered.logs ?? []).some(line => line.text.includes('partial-log-start'))).toBe(true)
    const recoveredDetail = await openBuildDetail(restarted, buildAgain, operationId)
    await expect(recoveredDetail.locator('[data-build-detail-status]')).toContainText('结果未知')
    await expect(recoveredDetail.locator('[data-build-log]')).toContainText('partial-log-start')
    await expect(recoveredDetail.getByText('暂无已确认产物', { exact: true })).toBeVisible()
    // 归档保持部分状态：日志在，不能凭空出现成功结果。
    const archiveDir = join(projectRoot, '.mcu-desktop', 'mcu', 'builds', operationId)
    expect(readFileSync(join(archiveDir, 'build.log'), 'utf8')).toContain('partial-log-start')
    expect(existsSync(join(archiveDir, 'result.json'))).toBe(false)

    // 不自动重放：观察窗口内记录数不变、状态不回退。
    await new Promise(resolve => setTimeout(resolve, 6_000))
    expect(await listOperationIds(restarted)).toEqual([operationId])
    expect((await readOperationById(restarted, operationId)).lifecycle).toBe('result_unknown')
    await recoveredDetail.getByRole('button', { name: /^重新核对(?:释放)?$/u }).click()
    await expect(recoveredDetail.getByText(/Original Job is unavailable/u)).toBeVisible({ timeout: 60_000 })
    const rechecked = await readOperationById(restarted, operationId)
    expect(rechecked.lifecycle).toBe('result_unknown')
    expect(rechecked.release.state).toBe('release_pending')
    expect(rechecked.hexAvailable).toBe(false)
    console.log('MCU_G17_C4_HOST_LOSS_EVIDENCE', JSON.stringify({
      operationId,
      hostPid,
      mainPid,
      lifecycle: recovered.lifecycle,
      release: recovered.release?.state,
      recovery: recovered.recovery?.reason,
      partialLog: true,
    }))
  } finally {
    if (app !== undefined) {
      const closed = await Promise.race([
        app.close().then(() => true).catch(() => true),
        new Promise<boolean>(resolve => setTimeout(() => resolve(false), 8_000)),
      ])
      if (!closed) {
        const pid = app.process().pid
        if (pid !== undefined) spawnSync('taskkill', ['/F', '/T', '/PID', String(pid)], { stdio: 'ignore' })
      }
    }
    killProcessesMatching(profile)
    await new Promise(resolve => setTimeout(resolve, 1_000))
    rmSync(root, { recursive: true, force: true, maxRetries: 40, retryDelay: 250 })
  }
})


/**
 * DSH 会话内的构建入口、结果卡与详情。
 *
 * 结果卡只在发起会话出现，详情按 operationId 在同一窗口打开。
 * 检查 1440/1024 下的详情位置、焦点恢复、A/B 会话与构建历史页签。
 */
test('会话内构建入口、结果卡与详情（1440/1024）', async () => {
  expect(process.platform).toBe('win32')
  const { root, projectRoot } = prepareProject()
  rmSync(join(projectRoot, 'mcustudio.json'))
  writeFileSync(join(projectRoot, 'Makefile'), 'all:\n\t@echo root-entry\n')
  let app: ElectronApplication | undefined
  try {
    app = await electron.launch({
      args: [`--user-data-dir=${join(root, 'profile')}`, join(repo, 'apps', 'desktop'), '--dsh-local-host'],
      cwd: repo,
      env: {
        ...inheritedEnv(),
        MCU_WORKSPACE_ROOT: projectRoot,
        MCU_MODEL_PROVIDER: modelProvider,
        MCU_MODEL_ID: modelId,
        MCU_BUILD_MAKE: makePath,
        GCC_PATH: gccPath,
        MCU_BUILD_EXTERNAL_ROOTS: join(root, 'sdk'),
      },
    })
    const shell = await app.firstWindow()
    await shell.waitForLoadState('domcontentloaded')
    await waitForReadySession(shell)
    await expect(shell.locator('[data-conversation-session]')).toBeVisible()
    const sessionA = await readCodingSession(shell)
    const resize = async (width: number, height: number): Promise<void> => {
      await app?.evaluate(({ BrowserWindow }, size) => {
        for (const window of BrowserWindow.getAllWindows()) if (!window.isDestroyed()) window.setContentSize(size.width, size.height)
      }, { width, height })
    }

    await resize(1440, 900)
    const build = await openBuildTab(shell)
    await expect(shell.locator('[data-composer-seat] [data-session-build-view]')).toHaveCount(0)
    await expect(build.getByText(/mcustudio\.json/u)).toHaveCount(0)
    const { operationId, detail: detailPanel } = await pendingBuild(shell, build, 'GCC/Make · EIDE/Makefile · all')
    const pending = await readOperationById(shell, operationId)
    expect(pending.pendingPlan?.argv.slice(0, 2)).toEqual(['-f', 'Makefile'])
    expect(pending.pendingPlan?.cwd).toBe(join(projectRoot, 'EIDE'))
    expect(existsSync(join(projectRoot, 'mcustudio.json'))).toBe(false)
    expect(app.windows()).toEqual([shell])
    const rightColumnDetail = shell.locator('[data-rightbar-col] [data-build-detail-panel]')
    await expect(rightColumnDetail).toBeVisible()
    await expect(build).toBeVisible()
    await expect.poll(async () => {
      const panel = await detailPanel.boundingBox()
      const composer = await build.boundingBox()
      return panel !== null && composer !== null && panel.width < 700 && composer.x + composer.width <= panel.x + 1
    }).toBe(true)
    await detailPanel.getByRole('button', { name: '确认并派发', exact: true }).click()
    await expect.poll(async () => await detailPanel.locator('[data-build-detail-status]').innerText(), {
      timeout: 240_000, intervals: [500, 1000, 2000],
    }).toContain('构建成功')
    await detailPanel.getByRole('button', { name: '关闭' }).click()
    await expect(detailPanel).toBeHidden()

    const card = buildCard(build, operationId)
    await expect(card.getByText('构建成功', { exact: true })).toBeVisible({ timeout: 60_000 })
    await expect(card.getByText('可用 HEX', { exact: true })).toBeVisible()

    // 1024：会话入口与卡片仍可见，主视图无横向溢出。
    await resize(1024, 800)
    await expect(build).toBeVisible()
    expect(await shell.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(1)

    // 查看详情：同一 operationId；关闭详情后焦点与页面滚动回到原处。
    const detailButton = card.getByRole('button', { name: '查看详情', exact: true })
    await detailButton.focus()
    const scrollport = shell.locator('[data-conversation-scroll]').filter({
      has: shell.locator('[data-session-build-view]'),
    })
    const scrollBefore = await scrollport.evaluate(view => view.scrollTop)
    await detailButton.click()
    await expect(detailPanel).toBeVisible({ timeout: 30_000 })
    await expect(detailPanel.getByText(operationId, { exact: true })).toBeVisible({ timeout: 30_000 })
    const mainDetail = shell.locator('[data-build-detail-in-main] [data-build-detail-panel]')
    await expect(mainDetail).toBeVisible()
    await expect(build).toBeHidden()
    await expect.poll(async () => await mainDetail.evaluate(panel => {
      const { left, right } = panel.getBoundingClientRect()
      return left >= 56 && Math.abs(right - window.innerWidth) <= 2
    })).toBe(true)
    await mainDetail.getByRole('button', { name: '返回会话' }).click()
    await expect(detailPanel).toBeHidden()
    await expect.poll(async () => await scrollport.evaluate(view => view.scrollTop)).toBe(scrollBefore)
    await expect(detailButton).toBeFocused()

    // B 会话不显示 A 的结果卡；切回 A 后同一 operationId 恢复。
    const sessionB = await createDesktopSession(shell)
    await expect.poll(async () => await readCodingSession(shell)).toBe(sessionB)
    await waitForReadySession(shell)
    const buildB = await openBuildTab(shell)
    await expect(buildB.getByText('此会话暂无通过「构建」发起的记录。', { exact: true })).toBeVisible({ timeout: 30_000 })
    await expect(buildB.locator(buildCards)).toHaveCount(0)
    const context = await readCodingContext(shell)
    await shell.evaluate(async input => {
      const api = (window as unknown as { localDshHost: { codingAction(value: unknown): Promise<unknown> } }).localDshHost
      await api.codingAction({ kind: 'switchSession', context: input.context, targetSessionId: input.target })
    }, {
      context: { hostInstanceId: context.hostInstanceId, workspaceId: context.workspaceId, sessionId: context.sessionId },
      target: sessionA,
    })
    await expect.poll(async () => await readCodingSession(shell)).toBe(sessionA)
    await waitForReadySession(shell)
    const buildA = await openBuildTab(shell)
    await expect(buildCard(buildA, operationId)).toBeVisible({ timeout: 60_000 })
    expect(app.windows()).toEqual([shell])
    console.log('MCU_SESSION_BUILD_EVIDENCE', JSON.stringify({
      operationId,
      sessionA,
      sessionB,
      widths: [1440, 1024],
    }))
  } finally {
    if (app !== undefined) {
      const closed = await Promise.race([
        app.close().then(() => true).catch(() => true),
        new Promise<boolean>(resolve => setTimeout(() => resolve(false), 8_000)),
      ])
      if (!closed) {
        const pid = app.process().pid
        if (pid !== undefined) spawnSync('taskkill', ['/F', '/T', '/PID', String(pid)], { stdio: 'ignore' })
      }
    }
    rmSync(root, { recursive: true, force: true, maxRetries: 40, retryDelay: 250 })
  }
})


test('DSH 工作区在同一窗口切换对话、工程、知识库和构建，并核对退出', async () => {
  expect(process.platform).toBe('win32')
  const { root, projectRoot } = prepareProject()
  let app: ElectronApplication | undefined
  try {
    app = await electron.launch({
      args: [`--user-data-dir=${join(root, 'profile')}`, join(repo, 'apps', 'desktop'), '--dsh-local-host'],
      cwd: repo,
      env: { ...inheritedEnv(), MCU_WORKSPACE_ROOT: projectRoot, MCU_BUILD_MAKE: makePath,
        GCC_PATH: gccPath, MCU_BUILD_EXTERNAL_ROOTS: join(root, 'sdk') },
    })
    const page = await app.firstWindow()
    await waitForReadySession(page)
    const session = await readCodingContext(page)
    const conversation = page.locator('[data-conversation-content]')
    const sessionId = dshSessionId(session.workspaceId, session.sessionId)
    await expect(conversation).toHaveAttribute('data-conversation-session', sessionId)
    await expect(page).toHaveURL('dsh-local://app/index.html')
    await expect(page.locator('[data-row-key^="workspace:"]').first()).toBeVisible()
    await page.getByRole('tab', { name: '工程', exact: true }).click()
    const project = page.getByRole('region', { name: '工程', exact: true })
    await expect(project.getByText(projectRoot, { exact: true })).toBeVisible()
    await expect(project.getByRole('heading', { name: '构建配置' })).toBeVisible()
    await expect(project.getByRole('heading', { name: '硬件目标' })).toBeVisible()
    await expect(project.getByRole('heading', { name: 'SDK / Pack 声明' })).toBeVisible()
    const browse = project.getByRole('button', { name: '浏览知识库', exact: true })
    await browse.click()
    await expect(project.getByRole('heading', { name: '知识库', exact: true })).toBeVisible()
    expect(app.windows()).toEqual([page])
    await project.getByRole('button', { name: /返回工程/u }).click()
    await expect(browse).toBeFocused()
    await page.getByRole('tab', { name: /^(对话|Chat)$/u }).click()
    await expect(conversation).toHaveAttribute('data-conversation-session', sessionId)
    await expect(project).toHaveCount(0)
    await expect(page).toHaveURL('dsh-local://app/index.html')
    expect(app.windows()).toEqual([page])

    const build = await openBuildTab(page)
    const { operationId, detail } = await pendingBuild(page, build)
    expect(app.windows()).toEqual([page])
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.close())
    const review = page.locator('[data-quit-review]')
    await review.getByRole('button', { name: '查看原操作' }).click()
    await expect(review.getByText(operationId, { exact: true })).toBeVisible()
    expect(app.windows()).toEqual([page])
    await review.getByRole('button', { name: '返回退出核对' }).click()
    await review.getByRole('button', { name: '返回等待' }).click()
    await expect(review).toHaveCount(0)
    expect((await readOperationById(page, operationId)).lifecycle).toBe('awaiting_confirmation')
    await detail.getByRole('button', { name: '取消构建', exact: true }).click()
    await expect.poll(async () => (await readOperationById(page, operationId)).lifecycle).toBe('cancelled')
  } finally {
    await app?.close().catch(() => undefined)
    rmSync(root, { recursive: true, force: true, maxRetries: 40, retryDelay: 250 })
  }
})


/**
 * G17-C5：在另一目录顺序打开工程副本，再切回原工程。
 *
 * 验收点：有未完成待确认构建时 DSH 切换被拒；取消待确认后可以
 * 切换到副本，A 的已结束历史在 B 不可见，副本重新登记并成功构建；切回后 A
 * 的历史与已取消记录仍可读，B 的记录不串入。
 */
test('G17-C5 页面：未完成构建阻止切换，取消后副本隔离且原工程历史仍可查', async () => {
  expect(process.platform).toBe('win32')
  const a = prepareProject()
  const b = prepareProject()
  const profile = join(a.root, 'profile')
  mkdirSync(profile, { recursive: true })
  writeFileSync(join(profile, 'workspaces.json'), JSON.stringify([
    { path: a.projectRoot, title: 'EXTI_A' },
    { path: b.projectRoot, title: 'EXTI_B' },
  ]))
  let app: ElectronApplication | undefined
  try {
    app = await electron.launch({
      args: [`--user-data-dir=${profile}`, join(repo, 'apps', 'desktop'), '--dsh-local-host'],
      cwd: repo,
      env: {
        ...inheritedEnv(),
        MCU_WORKSPACE_ROOT: a.projectRoot,
        MCU_MODEL_PROVIDER: modelProvider,
        MCU_MODEL_ID: modelId,
        MCU_BUILD_MAKE: makePath,
        GCC_PATH: gccPath,
        MCU_BUILD_EXTERNAL_ROOTS: `${join(a.root, 'sdk')};${join(b.root, 'sdk')}`,
      },
    })
    const shell = await app.firstWindow()
    await shell.waitForLoadState('domcontentloaded')
    await waitForReadySession(shell)
    const sessionA = await readCodingSession(shell)

    // 1) 原工程 A：成功构建一次留下历史，再提交一份待确认计划。
    const build = await openBuildTab(shell)
    const first = await pendingBuild(shell, build)
    const buildA1 = await readOperationById(shell, first.operationId)
    expect(buildA1.sessionId).toBe(sessionA)
    expect(buildA1.lifecycle).toBe('awaiting_confirmation')
    await first.detail.getByRole('button', { name: '确认并派发', exact: true }).click()
    await expect.poll(async () => (await readOperationById(shell, buildA1.operationId)).lifecycle, {
      timeout: 240_000, intervals: [500, 1000, 2000],
    }).toBe('ended')
    const doneA1 = await readOperationById(shell, buildA1.operationId)
    expect(doneA1.outcome).toBe('succeeded')
    expect(doneA1.hexAvailable).toBe(true)
    expect(doneA1.artifacts[0]?.sha256).toBe(HEX_SHA256)
    const archiveA1 = JSON.parse(readFileSync(join(a.projectRoot, '.mcu-desktop', 'mcu', 'builds', buildA1.operationId, 'result.json'), 'utf8'))
    expect(archiveA1.outcome).toBe('succeeded')

    await closeBuildDetail(first.detail)
    const second = await pendingBuild(shell, build)
    const pendingA2 = await readOperationById(shell, second.operationId)
    expect(pendingA2.sessionId).toBe(sessionA)
    expect(pendingA2.lifecycle).toBe('awaiting_confirmation')
    const digestA2 = pendingA2.pendingPlan?.planDigest
    expect(digestA2).toBeTruthy()

    const workspaces = await shell.evaluate(async () => {
      const host = (window as unknown as { localDshHost: { listWorkspaces(): Promise<Array<{ workspaceId: string; path: string }>> } }).localDshHost
      return await host.listWorkspaces()
    })
    const entryA = workspaces.find(entry => entry.path.toLowerCase() === a.projectRoot.toLowerCase())
    const entryB = workspaces.find(entry => entry.path.toLowerCase() === b.projectRoot.toLowerCase())
    expect(entryA).toBeTruthy()
    expect(entryB).toBeTruthy()

    // 2) 待确认计划阻止切换；取消后方可继续。
    const blockedByPending = await openWorkspaceError(shell, entryB?.workspaceId as string)
    expect(blockedByPending).toContain('未完成的构建')
    expect(await readCodingWorkspaceRoot(shell)).toBe(a.projectRoot.toLowerCase())
    expect(await readCodingSession(shell)).toBe(sessionA)
    await second.detail.getByRole('button', { name: '取消构建', exact: true }).click()
    await expect.poll(async () => (await readOperationById(shell, pendingA2.operationId)).lifecycle, {
      timeout: 60_000, intervals: [500, 1000, 2000],
    }).toBe('cancelled')
    await closeBuildDetail(second.detail)

    await openWorkspaceById(shell, entryB?.workspaceId as string)
    await expect.poll(async () => await readCodingWorkspaceRoot(shell), {
      timeout: 180_000, intervals: [500, 1000, 2000],
    }).toBe(b.projectRoot.toLowerCase())
    await waitForReadySession(shell)

    // 3) 工程 B 的整个工程范围也没有 A 的记录。
    const buildViewB = await openProjectBuildHistory(shell)
    await buildViewB.getByRole('button', { name: '刷新', exact: true }).click()
    await expect(buildViewB.getByText('此工程暂无通过「构建」发起的记录。', { exact: true })).toBeVisible({ timeout: 60_000 })
    await expect(buildViewB.locator(buildCards)).toHaveCount(0)
    expect(await listOperationIds(shell)).toEqual([])
    await expect(readOperationById(shell, buildA1.operationId)).rejects.toThrow()
    await expect(readOperationById(shell, pendingA2.operationId)).rejects.toThrow()

    // 4) 在 B 的当前会话中提交并确认真实构建。
    const sessionB = await readCodingSession(shell)
    const submittedB = await pendingBuild(shell, buildViewB)
    const buildB = await readOperationById(shell, submittedB.operationId)
    expect(buildB.sessionId).toBe(sessionB)
    expect(buildB.lifecycle).toBe('awaiting_confirmation')
    // 不同工程可以有同名初始会话；工程身份比会话 id 更可靠。
    expect(buildB.projectId).toBeTruthy()
    expect(buildB.projectId).not.toBe(buildA1.projectId)
    await submittedB.detail.getByRole('button', { name: '确认并派发', exact: true }).click()
    await expect.poll(async () => (await readOperationById(shell, buildB.operationId)).lifecycle, {
      timeout: 240_000, intervals: [500, 1000, 2000],
    }).toBe('ended')
    const doneB = await readOperationById(shell, buildB.operationId)
    expect(doneB.outcome).toBe('succeeded')
    expect(doneB.hexAvailable).toBe(true)
    expect(doneB.artifacts[0]?.sha256).toBe(HEX_SHA256)
    await closeBuildDetail(submittedB.detail)

    // 5) 切回 A：已结束历史与已取消记录都还在，B 的记录不串入。
    await openWorkspaceById(shell, entryA?.workspaceId as string)
    await expect.poll(async () => await readCodingWorkspaceRoot(shell), {
      timeout: 180_000, intervals: [500, 1000, 2000],
    }).toBe(a.projectRoot.toLowerCase())
    await waitForReadySession(shell)
    expect(await readCodingSession(shell)).toBe(sessionA)

    const backToA = await openProjectBuildHistory(shell)
    await backToA.getByRole('button', { name: '刷新', exact: true }).click()
    await expect(buildCard(backToA, buildA1.operationId)).toBeVisible({ timeout: 60_000 })
    await expect(buildCard(backToA, pendingA2.operationId)).toBeVisible()
    await expect(backToA.locator(buildCards)).toHaveCount(2)
    expect((await listOperationIds(shell)).sort()).toEqual([buildA1.operationId, pendingA2.operationId].sort())
    await expect(readOperationById(shell, buildB.operationId)).rejects.toThrow()
    expect(app.windows()).toEqual([shell])

    const backA1 = await readOperationById(shell, buildA1.operationId)
    expect(backA1.lifecycle).toBe('ended')
    expect(backA1.outcome).toBe('succeeded')
    expect(backA1.hexAvailable).toBe(true)
    expect(backA1.artifacts[0]?.sha256).toBe(HEX_SHA256)
    const backA2 = await readOperationById(shell, pendingA2.operationId)
    expect(backA2.lifecycle).toBe('cancelled')
    expect(backA2.canConfirm).toBe(false)
    console.log('MCU_G17_C5_EVIDENCE', JSON.stringify({
      sessionA,
      aHistory: buildA1.operationId,
      aCancelled: pendingA2.operationId,
      bBuild: buildB.operationId,
      aOutcome: backA1.outcome,
      bOutcome: doneB.outcome,
    }))
  } finally {
    if (app !== undefined) {
      const closed = await Promise.race([
        app.close().then(() => true).catch(() => true),
        new Promise<boolean>(resolve => setTimeout(() => resolve(false), 8_000)),
      ])
      if (!closed) {
        const pid = app.process().pid
        if (pid !== undefined) spawnSync('taskkill', ['/F', '/T', '/PID', String(pid)], { stdio: 'ignore' })
      }
    }
    rmSync(a.root, { recursive: true, force: true, maxRetries: 40, retryDelay: 250 })
    rmSync(b.root, { recursive: true, force: true, maxRetries: 40, retryDelay: 250 })
  }
})


type BuildToolBlock = Extract<CodingMessageBlock, { type: 'tool-call' }>

async function liveBuildConversation(page: Page) {
  return page.evaluate(async () => {
    const host = (window as unknown as { localDshHost: { getView(): Promise<{ snapshot?: SnapshotV1 }> } }).localDshHost
    const coding = (await host.getView()).snapshot?.coding
    return {
      model: coding?.model?.modelId,
      permissionMode: coding?.permissionMode,
      active: coding?.activeTurnId !== undefined,
      answer: coding?.messages.filter(message => message.role === 'assistant').at(-1)?.blocks
        .flatMap(block => block.type === 'text' ? [block.text] : []).join('\n'),
      tools: coding?.messages.flatMap(message => message.blocks).filter((block): block is BuildToolBlock => block.type === 'tool-call') ?? [],
    }
  })
}

async function askLiveBuildAgent(page: Page, prompt: string): Promise<void> {
  const composer = page.locator('[data-composer-input][contenteditable="true"]:visible')
  await composer.fill(prompt)
  await composer.press('Enter')
}

function prepareCMakeProject(projectRoot: string, configureFails: boolean): string {
  const toolchain = join(projectRoot, 'arm-gcc.cmake')
  const gcc = join(gccPath, 'arm-none-eabi-gcc.exe').replaceAll('\\', '/')
  const objcopy = join(gccPath, 'arm-none-eabi-objcopy.exe').replaceAll('\\', '/')
  writeFileSync(toolchain, [
    'set(CMAKE_SYSTEM_NAME Generic)',
    'set(CMAKE_SYSTEM_PROCESSOR arm)',
    'set(CMAKE_TRY_COMPILE_TARGET_TYPE STATIC_LIBRARY)',
    `set(CMAKE_C_COMPILER "${gcc}")`,
    `set(CMAKE_OBJCOPY "${objcopy}")`,
    'set(CMAKE_C_FLAGS_INIT "-mcpu=cortex-m0 -mthumb")',
  ].join('\n'))
  writeFileSync(join(projectRoot, 'CMakePresets.json'), JSON.stringify({
    version: 6,
    configurePresets: [{
      name: 'ConfigureArm', generator: 'MSYS Makefiles', binaryDir: '${sourceDir}/cmake-out', toolchainFile: 'arm-gcc.cmake',
      cacheVariables: { CMAKE_MAKE_PROGRAM: makePath.replaceAll('\\', '/') },
    }],
    buildPresets: [{
      name: 'BuildArm', configurePreset: 'ConfigureArm', verbose: true,
    }],
  }))
  writeFileSync(join(projectRoot, 'firmware.ld'), 'ENTRY(main)\nSECTIONS { . = 0x08000000; .text : { *(.text*) *(.rodata*) } }\n')
  writeFileSync(join(projectRoot, 'CMakeLists.txt'), [
    'cmake_minimum_required(VERSION 3.25)',
    'project(ManagedArm C)',
    ...(configureFails ? ['message(FATAL_ERROR "MCU_STUDIO_CONFIGURE_PROBE")'] : []),
    'add_executable(firmware.elf cmake-main.c)',
    'target_link_options(firmware.elf PRIVATE -nostartfiles -nostdlib -T "${CMAKE_CURRENT_SOURCE_DIR}/firmware.ld")',
    'add_custom_command(TARGET firmware.elf POST_BUILD COMMAND "${CMAKE_OBJCOPY}" -O ihex "$<TARGET_FILE:firmware.elf>" firmware.hex VERBATIM)',
  ].join('\n'))
  const main = join(projectRoot, 'cmake-main.c')
  writeFileSync(main, 'int main(void) { for (;;) {} }\n')
  return main
}

async function launchLiveBuildApp(root: string, projectRoot: string): Promise<ElectronApplication> {
  const profile = join(root, 'profile')
  mkdirSync(profile)
  writeFileSync(join(profile, 'preferences.json'), JSON.stringify({ defaultPermissionMode: 'danger-full-access' }))
  return electron.launch({
    args: ['--user-data-dir=' + profile, join(repo, 'apps', 'desktop'), '--dsh-local-host'],
    cwd: repo,
    env: {
      ...inheritedEnv(), MCU_WORKSPACE_ROOT: projectRoot, MCU_MODEL_PROVIDER: modelProvider,
      MCU_MODEL_ID: modelId, MCU_BUILD_MAKE: makePath, GCC_PATH: gccPath, MCU_BUILD_EXTERNAL_ROOTS: join(root, 'sdk'),
      ...(process.env.MCU_D04_UV4 === undefined ? {} : { MCU_BUILD_UV4: process.env.MCU_D04_UV4 }),
      ...(cmakePath === undefined ? {} : { MCU_BUILD_CMAKE: cmakePath }),
      ...(iarPath === undefined ? {} : { MCU_BUILD_IAR: iarPath }),
    },
  })
}

async function closeLiveBuildApp(app: ElectronApplication | undefined, mainPid: number | undefined): Promise<void> {
  if (app === undefined) return
  const closed = await Promise.race([
    app.close().then(() => true, () => false),
    new Promise<boolean>(resolve => setTimeout(() => resolve(false), 8_000)),
  ])
  if (!closed && mainPid !== undefined) spawnSync('taskkill', ['/F', '/T', '/PID', String(mainPid)], { stdio: 'ignore' })
}

test('真实窗口四类构建候选与取消确认', async () => {
  test.skip(!cmakePath || !iarPath, '需要本机 MCU_D04_CMAKE 和 MCU_D04_IAR')
  const { root, projectRoot } = prepareProject()
  let app: ElectronApplication | undefined
  let mainPid: number | undefined
  try {
    rmSync(join(projectRoot, 'mcustudio.json'))
    for (const entry of ['MDK-ARM', 'EWARM']) {
      cpSync(join(sdkRoot, relativeProject, entry), join(projectRoot, entry), { recursive: true })
    }
    prepareCMakeProject(projectRoot, false)
    // A generated Makefile is part of the CMake candidate.
    const out = join(projectRoot, 'cmake-out')
    mkdirSync(join(out, 'CMakeFiles'), { recursive: true })
    writeFileSync(join(out, 'Makefile'), '# CMAKE generated file\n')
    writeFileSync(join(out, 'CMakeCache.txt'), '# generated fixture\n')

    app = await launchLiveBuildApp(root, projectRoot)
    mainPid = await app.evaluate(() => process.pid)
    const page = await app.firstWindow()
    await waitForReadySession(page)
    const build = await openBuildTab(page)
    const sessionId = await readCodingSession(page)
    const choices = build.getByRole('group', { name: '选择构建入口' })
    const recorded: string[] = []
    for (const { label, toolchain, executable } of [
      { label: /^GCC\/Make · EIDE\/Makefile · all$/u, toolchain: 'gcc', executable: /[\\/]make\.exe$/iu },
      { label: /^Keil MDK · MDK-ARM\/Project\.uvprojx · Project$/u, toolchain: 'keil-mdk', executable: /[\\/]uv4\.exe$/iu },
      { label: /^CMake · CMakeLists\.txt · BuildArm$/u, toolchain: 'cmake-gcc', executable: /[\\/]cmake\.exe$/iu },
      { label: /^IAR EWARM · EWARM\/Project\.ewp · Project · .+ · .+iarbuild\.exe$/iu, toolchain: 'iar-ewarm', executable: /[\\/]iarbuild\.exe$/iu },
    ]) {
      if (!await choices.isVisible()) await build.getByRole('button', { name: '构建', exact: true }).click()
      await expect(choices.getByRole('button')).toHaveCount(4)
      expect((await listOperationIds(page)).sort()).toEqual([...recorded].sort())
      await choices.getByRole('button', { name: label }).click()
      const detail = page.locator(`${detailPanels}:visible`)
      await expect(detail.getByRole('heading', { name: '待确认的执行计划' })).toBeVisible()
      const operationId = await detail.getAttribute('data-operation-id')
      if (!operationId) throw new Error('missing operation ID')
      recorded.push(operationId)
      const view = await readOperationById(page, operationId)
      expect(view).toMatchObject({ sessionId, toolchain, lifecycle: 'awaiting_confirmation',
        release: { state: 'none' }, logs: [], pendingPlan: { executable: expect.stringMatching(executable) } })
      if (toolchain === 'cmake-gcc') {
        expect(view.pendingPlan).toMatchObject({ configureArgv: ['--preset', 'ConfigureArm'], argv: ['--build', '--preset', 'BuildArm'] })
      }
      await detail.getByRole('button', { name: '取消构建', exact: true }).click()
      await expect.poll(async () => (await readOperationById(page, operationId)).lifecycle).toBe('cancelled')
      expect(existsSync(join(projectRoot, '.mcu-desktop', 'mcu', 'builds', operationId, 'build.log'))).toBe(false)
      await closeBuildDetail(detail)
    }
  } finally {
    await closeLiveBuildApp(app, mainPid)
    rmSync(root, { recursive: true, force: true, maxRetries: 40, retryDelay: 250 })
  }
})

const liveCases = [
  { backend: 'makefile', mode: 'success', name: 'Makefile', toolchain: 'gcc', executable: 'make' },
  { backend: 'makefile', mode: 'compile-failure', name: 'Makefile', toolchain: 'gcc', executable: 'make' },
  { backend: 'keil', mode: 'native-success', name: 'Keil', toolchain: 'keil-mdk', executable: 'uv4' },
  { backend: 'keil', mode: 'compile-failure', name: 'Keil', toolchain: 'keil-mdk', executable: 'uv4' },
  { backend: 'cmake', mode: 'success', name: 'CMake', toolchain: 'cmake-gcc', executable: 'cmake' },
  { backend: 'cmake', mode: 'configure-failure', name: 'CMake', toolchain: 'cmake-gcc', executable: 'cmake' },
  { backend: 'cmake', mode: 'compile-failure', name: 'CMake', toolchain: 'cmake-gcc', executable: 'cmake' },
  { backend: 'iar', mode: 'compile-failure', name: 'IAR', toolchain: 'iar-ewarm', executable: 'iarbuild' },
] as const

for (const { backend, mode, toolchain, executable } of liveCases) {
  test('桌面构建与会话历史回查 ' + backend + ' ' + mode, async () => {
    test.skip(backend === 'cmake' && !cmakePath, '需要本机 MCU_D04_CMAKE')
    test.skip(backend === 'iar' && !iarPath, '需要已安装并可用的 MCU_D04_IAR')
    const info = test.info()
    const { root, projectRoot } = prepareProject()
    const cmake = backend === 'cmake'
    const failed = mode === 'configure-failure' || mode === 'compile-failure'
    const nativeSuccess = mode === 'native-success'
    const originalMdk = join(sdkRoot, relativeProject, 'MDK-ARM')
    rmSync(join(projectRoot, 'mcustudio.json'))
    cpSync(originalMdk, join(projectRoot, 'MDK-ARM'), { recursive: true })
    if (backend === 'iar') cpSync(join(sdkRoot, relativeProject, 'EWARM'), join(projectRoot, 'EWARM'), { recursive: true })
    const injectedError = mode === 'configure-failure' ? 'MCU_STUDIO_CONFIGURE_PROBE' : 'MCU_STUDIO_COMPILE_PROBE'
    const main = cmake ? prepareCMakeProject(projectRoot, mode === 'configure-failure') : join(projectRoot, 'Src', 'main.c')
    const originalSource = readFileSync(main, 'utf8')
    const source = mode === 'compile-failure' ? '#error ' + injectedError + '\n' + originalSource : originalSource
    if (mode === 'compile-failure') writeFileSync(main, source)

    let app: ElectronApplication | undefined
    let mainPid: number | undefined
    try {
      app = await launchLiveBuildApp(root, projectRoot)
      mainPid = await app.evaluate(() => process.pid)
      const page = await app.firstWindow()
      await waitForReadySession(page)
      const sessionId = await readCodingSession(page)
      expect(await liveBuildConversation(page)).toMatchObject({ model: modelId, permissionMode: 'danger-full-access' })
      expect(await listOperationIds(page)).toEqual([])
      const build = await openBuildTab(page)
      await build.getByRole('button', { name: '构建', exact: true }).click()
      const labels = { makefile: /^GCC\/Make · EIDE\/Makefile · all$/u,
        keil: /^Keil MDK · MDK-ARM\/Project\.uvprojx · Project$/u,
        cmake: /^CMake · CMakeLists\.txt · BuildArm$/u,
        iar: /^IAR EWARM · EWARM\/Project\.ewp · Project · .+ · .+iarbuild\.exe$/iu }
      await build.getByRole('group', { name: '选择构建入口' }).getByRole('button', { name: labels[backend] }).click()
      const detail = page.locator(detailPanels + ':visible')
      await expect(detail.getByRole('heading', { name: '待确认的执行计划' })).toBeVisible()
      const operationId = await detail.getAttribute('data-operation-id')
      if (!operationId) throw new Error('missing operation ID')
      const pending = await readOperationById(page, operationId)
      expect(pending).toMatchObject({ sessionId, toolchain, lifecycle: 'awaiting_confirmation', release: { state: 'none' }, logs: [] })
      expect(pending.pendingPlan?.executable.toLowerCase().endsWith('/' + executable + '.exe')
        || pending.pendingPlan?.executable.toLowerCase().endsWith('\\' + executable + '.exe')).toBe(true)
      if (cmake) {
        expect(pending.pendingPlan).toMatchObject({ configureArgv: ['--preset', 'ConfigureArm'], argv: ['--build', '--preset', 'BuildArm'] })
        await expect(detail.getByText(/配置命令/u)).toBeVisible()
        await expect(detail.getByText(/编译命令/u)).toBeVisible()
      }
      const archive = join(projectRoot, '.mcu-desktop', 'mcu', 'builds', operationId)
      expect(existsSync(join(archive, 'build.log'))).toBe(false)
      await detail.getByRole('button', { name: '确认并派发', exact: true }).click()
      await expect.poll(async () => (await readOperationById(page, operationId)).lifecycle, { timeout: 150_000 }).toBe('ended')

      const done = await readOperationById(page, operationId)
      const buildLog = readFileSync(join(archive, 'build.log'), 'utf8')
      for (const file of ['build.log', 'configure.log', 'result.json']) {
        const path = join(archive, file)
        if (existsSync(path)) await info.attach(file, { path })
      }
      if (failed) {
        expect(done).toMatchObject({ sessionId, outcome: cmake && mode === 'compile-failure' ? 'partial_success' : 'failed', hexAvailable: false, diagnostics: {
          first: { severity: 'error', message: expect.stringContaining(injectedError) },
        } })
        expect(buildLog).toContain(injectedError)
        await expect(detail.getByText(done.diagnostics!.first!.message).first()).toBeVisible()
      } else if (nativeSuccess) {
        expect(done).toMatchObject({ sessionId, outcome: 'unverified', hexAvailable: false, artifacts: [],
          diagnostics: { phase: 'build', errors: 0 } })
        expect(buildLog).toContain('FromELF: creating hex file')
        expect(buildLog).toMatch(/0 Error\(s\), 0 Warning\(s\)/u)
        expect(JSON.parse(readFileSync(join(archive, 'result.json'), 'utf8'))).toMatchObject({ processExit: { exitCode: 0 } })
      } else if (cmake) {
        expect(done).toMatchObject({ sessionId, outcome: 'succeeded', hexAvailable: true,
          artifacts: [expect.objectContaining({ sha256: expect.stringMatching(/^[a-f0-9]{64}$/u), size: expect.any(Number) })] })
        expect(buildLog).toContain('arm-none-eabi-gcc')
      } else {
        expect(done).toMatchObject({ sessionId, outcome: 'succeeded', hexAvailable: true,
          artifacts: [expect.objectContaining({ sha256: HEX_SHA256, size: HEX_BYTES })] })
        expect(buildLog).toContain('arm-none-eabi-gcc')
      }
      if (cmake) {
        expect(done.phases).toEqual([
          { phase: 'configure', status: mode === 'configure-failure' ? 'failed' : 'succeeded' },
          { phase: 'build', status: mode === 'configure-failure' ? 'not_started' : mode === 'compile-failure' ? 'failed' : 'succeeded' },
        ])
      }
      await closeBuildDetail(detail)
      await page.getByRole('tab', { name: /^(对话|Chat)$/u }).click()
      const previousToolIds = new Set((await liveBuildConversation(page)).tools.map(call => call.toolCallId))
      await askLiveBuildAgent(page, failed
        ? '帮我看一下刚才那条构建记录（' + operationId + '），哪个阶段失败了，报的是什么错？'
        : '帮我看一下刚才那条构建记录（' + operationId + '），编译成功了吗，固件产物能用吗？')

      let results: BuildToolBlock | undefined
      await expect.poll(async () => {
        const conversation = await liveBuildConversation(page)
        results = conversation.tools.findLast(call => !previousToolIds.has(call.toolCallId)
          && call.name === 'mcu_build_results' && call.status === 'completed'
          && JSON.parse(call.args ?? '{}').operationId === operationId)
        return !conversation.active && results !== undefined
      }, { timeout: 90_000 }).toBe(true)
      const record = JSON.parse(results?.result ?? '')
      expect(record).toMatchObject({ scope: 'session', records: [
        expect.objectContaining({ operationId, outcome: done.outcome, hexAvailable: done.hexAvailable }),
      ] })
      if (failed || nativeSuccess) expect(record.records[0].diagnostics).toEqual(done.diagnostics)
      else expect(record.records[0].artifacts).toEqual(done.artifacts)
      if (cmake) expect(record.records[0].phases).toEqual(done.phases)
      expect(JSON.parse(results?.args ?? '{}')).toMatchObject({ operationId })
      const conversation = await liveBuildConversation(page)
      const followupTools = conversation.tools.filter(call => !previousToolIds.has(call.toolCallId)).map(call => call.name)
      expect(followupTools).not.toContain('mcu_build')
      expect(readFileSync(main, 'utf8')).toBe(source)
      if (failed) {
        expect(conversation.answer).toContain(injectedError)
      } else if (nativeSuccess) {
        expect(conversation.answer).toMatch(/未确认|未核验|unverified/iu)
      } else {
        expect(conversation.answer).toMatch(/成功|succeeded/iu)
        expect(conversation.answer).toMatch(/可用|能用|可以使用/iu)
        expect(conversation.answer).toMatch(/HEX/iu)
      }
      expect(await listOperationIds(page)).toEqual([operationId])
      const evidence = {
        model: modelProvider + '/' + modelId, permissionMode: conversation.permissionMode,
        backend, mode, sessionId, operationId, lifecycle: done.lifecycle, phases: done.phases,
        outcome: done.outcome, hexAvailable: done.hexAvailable, artifacts: done.artifacts,
        executedTool: pending.pendingPlan?.executable, diagnostics: done.diagnostics,
        agentLookup: { args: JSON.parse(results?.args ?? '{}'), result: record, tools: followupTools, answer: conversation.answer },
      }
      const evidencePath = info.outputPath('build-session-receipt.json')
      writeFileSync(evidencePath, JSON.stringify(evidence, null, 2))
      console.log('MCU_LIVE_BUILD', JSON.stringify({ ...evidence, evidencePath }))
    } finally {
      await closeLiveBuildApp(app, mainPid)
      rmSync(root, { recursive: true, force: true, maxRetries: 40, retryDelay: 250 })
    }
  })
}
