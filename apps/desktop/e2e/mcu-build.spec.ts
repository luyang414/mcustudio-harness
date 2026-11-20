import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { execFileSync, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { expect, test } from '@playwright/test'
import { _electron as electron, type ElectronApplication, type Page } from 'playwright'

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
const relativeProject = 'Projects/PY32F072-STK/Example/EXTI/EXTI_ToggleLed_IT'

test.describe.configure({ timeout: 300_000 })

function inheritedEnv(useDefaultStartup = false): Record<string, string> {
  const inherited = Object.fromEntries(
    Object.entries(process.env).filter(
      (entry): entry is [string, string] => entry[1] !== undefined && !/^(?:ELECTRON_RUN_AS_NODE|MCU_|COMMAND_GO_)/u.test(entry[0]),
    ),
  )
  // 这些用例从 DSH 会话开始；平台启动页单独由后面的用例验证。
  return useDefaultStartup ? inherited : { ...inherited, MCU_PLATFORM_START: '0' }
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

interface BuildView {
  operationId: string
  projectId?: string
  sessionId?: string
  lifecycle: string
  outcome?: string
  failureCode?: string
  failureLabel?: string
  executionState?: string
  replacedBy?: string
  hexAvailable: boolean
  artifacts: Array<{ sha256: string; size: number }>
  logs?: Array<{ seq: number; text: string; createdAt: string }>
  canConfirm: boolean
  release?: { state?: string; evidence?: string }
  recovery?: { reason?: string; conclusion?: string }
  pendingPlan?: {
    planDigest?: string
    executable: string
    argv: string[]
    cwd: string
    writeScopes: string[]
    outputScope: string
    requiredConfirmation: string
  }
}

interface ReadResult { view: BuildView }

async function readFirstOperation(page: Page): Promise<BuildView> {
  return await page.evaluate(async () => {
    const api = (window as unknown as { mcuDesktop: { mcu: {
      listOperations(input: { limit: number }): Promise<{ records: Array<{ operationId: string }> }>
      getOperation(input: { operationId: string }): Promise<unknown>
    } } }).mcuDesktop.mcu
    const listed = await api.listOperations({ limit: 5 })
    const first = listed.records[0]
    if (first === undefined) throw new Error('no build record')
    const read = await api.getOperation({ operationId: first.operationId }) as ReadResult
    return read.view
  }) as BuildView
}

async function readOperationById(page: Page, operationId: string): Promise<BuildView> {
  return await page.evaluate(async id => {
    const api = (window as unknown as { mcuDesktop: { mcu: {
      getOperation(input: { operationId: string }): Promise<unknown>
    } } }).mcuDesktop.mcu
    const read = await api.getOperation({ operationId: id }) as ReadResult
    return read.view
  }, operationId) as BuildView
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

function shortIdOf(operationId: string): string {
  return `#${operationId.replace(/^op-/u, '').slice(0, 8)}`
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
    await expect.poll(async () => await shell.evaluate(async () => {
      const view = await (window as unknown as { localDshHost: { getView(): Promise<{ snapshot?: { session?: { status?: string } } }> } }).localDshHost.getView()
      return view.snapshot?.session?.status ?? 'none'
    }), { timeout: 120_000, intervals: [500, 1000, 2000] }).toBe('ready')

    const buildWindowPromise = app.waitForEvent('window')
    await shell.evaluate(async () => {
      await (window as unknown as { localDshHost: { openBuildWindow(): Promise<boolean> } }).localDshHost.openBuildWindow()
    })
    const build = await buildWindowPromise
    await build.waitForLoadState('domcontentloaded')
    await expect(build.locator('.brand')).toContainText('构建记录')

    const submit = build.getByRole('button', { name: '提交构建' })
    await expect(submit).toBeEnabled({ timeout: 60_000 })
    await submit.click()

    // 1) 必须先停在待确认，并把实际命令与范围交给页面。
    await expect(build.getByText('待确认的执行计划')).toBeVisible({ timeout: 90_000 })
    const awaiting = await readFirstOperation(build)
    expect(awaiting.lifecycle).toBe('awaiting_confirmation')
    expect(awaiting.canConfirm).toBe(true)
    expect(awaiting.pendingPlan?.executable.toLowerCase()).toContain('make.exe')
    expect(awaiting.pendingPlan?.argv.some(arg => arg.startsWith('BUILD_DIR='))).toBe(true)
    expect(awaiting.pendingPlan?.cwd.toLowerCase()).toBe(join(projectRoot, 'EIDE').toLowerCase())
    expect(awaiting.pendingPlan?.writeScopes).toContain(projectRoot)
    expect(awaiting.pendingPlan?.outputScope.startsWith(projectRoot)).toBe(true)
    // 确认计划时必须能看到实际隔离等级；partial 必须在页面上显式出现。
    expect(['acl', 'acl-partial']).toContain(awaiting.pendingPlan?.isolation?.level)
    await expect(build.getByText(/隔离：/u).first()).toBeVisible()
    expect(awaiting.executionState).toBeUndefined()
    expect(awaiting.artifacts).toEqual([])

    // 2) 用户确认后才派发。
    await build.getByRole('button', { name: '确认并派发' }).click()
    // 用记录轮询判定终态，再核对页面显示；避免文本同时出现在列表与详情里造成歧义。
    await expect.poll(async () => (await readFirstOperation(build)).lifecycle, { timeout: 240_000, intervals: [500, 1000, 2000] }).toBe('ended')
    await expect(build.getByText(/已结束/u).first()).toBeVisible()
    const finished = await readFirstOperation(build)
    expect(finished.lifecycle).toBe('ended')
    expect(finished.executionState).toBe('started')
    // 成功路径是本次切片的验收对象：退化回「产物未确认」必须让用例失败。
    expect(finished.outcome).toBe('succeeded')
    expect(finished.hexAvailable).toBe(true)
    expect(finished.artifacts).toHaveLength(1)
    expect(finished.artifacts[0]?.sha256).toBe(HEX_SHA256)
    await expect(build.getByText('产物未确认', { exact: false })).toHaveCount(0)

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
        changes: (archiveResult.monitor?.changes ?? []).map(change => ({ path: change.relativePath, at: change.at, root: change.root })),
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
    await expect.poll(async () => await shell.evaluate(async () => {
      const view = await (window as unknown as { localDshHost: { getView(): Promise<{ snapshot?: { session?: { status?: string } } }> } }).localDshHost.getView()
      return view.snapshot?.session?.status ?? 'none'
    }), { timeout: 120_000, intervals: [500, 1000, 2000] }).toBe('ready')
    const buildWindowPromise = app.waitForEvent('window')
    await shell.evaluate(async () => {
      await (window as unknown as { localDshHost: { openBuildWindow(): Promise<boolean> } }).localDshHost.openBuildWindow()
    })
    const build = await buildWindowPromise
    await build.waitForLoadState('domcontentloaded')
    await expect(build.getByRole('button', { name: '提交构建' })).toBeEnabled({ timeout: 60_000 })
    await build.getByRole('button', { name: '提交构建' }).click()
    await expect(build.getByText('待确认的执行计划')).toBeVisible({ timeout: 90_000 })
    const awaiting = await readFirstOperation(build)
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

    await build.getByRole('button', { name: '确认并派发' }).click()
    // 页面必须显示未派发与实际原因，而不是“已确认并派发”。
    await expect(build.getByText(/未派发：被阻塞（工程配置或构建失败）：build config revision is no longer current/u).first())
      .toBeVisible({ timeout: 60_000 })
    await expect(build.getByText(/已确认并派发/u)).toHaveCount(0)
    const blocked = await readFirstOperation(build)
    expect(blocked.lifecycle).toBe('ended')
    expect(blocked.outcome).toBe('blocked')
    expect(blocked.hexAvailable).toBe(false)

    // 用新修订重新提交后再确认，才可能真正构建。
    await expect(build.getByText(/配置：.*@2/u).first()).toBeVisible({ timeout: 60_000 })
    await expect(build.getByRole('button', { name: '提交构建' })).toBeEnabled({ timeout: 60_000 })
    await build.getByRole('button', { name: '提交构建' }).click()
    await expect(build.getByText('待确认的执行计划')).toBeVisible({ timeout: 90_000 })
    await build.getByRole('button', { name: '确认并派发' }).click()
    await expect.poll(async () => (await readFirstOperation(build)).lifecycle, { timeout: 240_000, intervals: [500, 1000, 2000] }).toBe('ended')
    const finished = await readFirstOperation(build)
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
    await expect.poll(async () => await shell.evaluate(async () => {
      const view = await (window as unknown as { localDshHost: { getView(): Promise<{ snapshot?: { session?: { status?: string } } }> } }).localDshHost.getView()
      return view.snapshot?.session?.status ?? 'none'
    }), { timeout: 120_000, intervals: [500, 1000, 2000] }).toBe('ready')
    const buildWindowPromise = app.waitForEvent('window')
    await shell.evaluate(async () => {
      await (window as unknown as { localDshHost: { openBuildWindow(): Promise<boolean> } }).localDshHost.openBuildWindow()
    })
    const build = await buildWindowPromise
    await build.waitForLoadState('domcontentloaded')
    await expect(build.getByRole('button', { name: '提交构建' })).toBeEnabled({ timeout: 60_000 })
    await build.getByRole('button', { name: '提交构建' }).click()
    await expect(build.getByText('待确认的执行计划')).toBeVisible({ timeout: 90_000 })
    await build.getByRole('button', { name: '确认并派发' }).click()
    await expect.poll(async () => (await readFirstOperation(build)).lifecycle, { timeout: 60_000, intervals: [200, 500, 1000] }).toBe('running')
    await build.getByRole('button', { name: '停止运行' }).click()
    await expect.poll(async () => (await readFirstOperation(build)).lifecycle, { timeout: 120_000, intervals: [500, 1000, 2000] }).toBe('stopped')
    const stopped = await readFirstOperation(build)
    expect(stopped.lifecycle).toBe('stopped')
    expect(stopped.hexAvailable).toBe(false)
    expect(stopped.artifacts).toEqual([])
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
    await expect.poll(async () => await shell.evaluate(async () => {
      const view = await (window as unknown as { localDshHost: { getView(): Promise<{ snapshot?: { session?: { status?: string } } }> } }).localDshHost.getView()
      return view.snapshot?.session?.status ?? 'none'
    }), { timeout: 120_000, intervals: [500, 1000, 2000] }).toBe('ready')
    const buildWindowPromise = app.waitForEvent('window')
    await shell.evaluate(async () => {
      await (window as unknown as { localDshHost: { openBuildWindow(): Promise<boolean> } }).localDshHost.openBuildWindow()
    })
    const build = await buildWindowPromise
    await build.waitForLoadState('domcontentloaded')
    await expect(build.getByRole('button', { name: '提交构建' })).toBeEnabled({ timeout: 60_000 })
    await build.getByRole('button', { name: '提交构建' }).click()
    await expect(build.getByText('待确认的执行计划')).toBeVisible({ timeout: 90_000 })
    await build.getByRole('button', { name: '确认并派发' }).click()
    await expect.poll(async () => (await readFirstOperation(build)).lifecycle, { timeout: 120_000, intervals: [500, 1000, 2000] }).toBe('ended')
    const failed = await readFirstOperation(build)
    expect(failed.outcome).toBe('failed')
    expect(failed.hexAvailable).toBe(false)
    expect(failed.artifacts).toEqual([])
    await expect(build.getByText('构建失败').first()).toBeVisible()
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
    const next = app.waitForEvent('window')
    await shell.evaluate(async () => {
      await (window as unknown as { localDshHost: { openBuildWindow(): Promise<boolean> } }).localDshHost.openBuildWindow()
    })
    const build = await next
    await build.waitForLoadState('domcontentloaded')
    await expect(build.getByRole('button', { name: '提交构建' })).toBeEnabled({ timeout: 60_000 })

    // 第一轮：成功并留下可用 HEX。
    await build.getByRole('button', { name: '提交构建' }).click()
    await expect(build.getByText('待确认的执行计划')).toBeVisible({ timeout: 90_000 })
    const first = await readFirstOperation(build)
    await build.getByRole('button', { name: '确认并派发' }).click()
    await expect.poll(async () => (await readOperationById(build, first.operationId)).lifecycle, {
      timeout: 240_000, intervals: [500, 1000, 2000],
    }).toBe('ended')
    const succeeded = await readOperationById(build, first.operationId)
    expect(succeeded.outcome).toBe('succeeded')
    expect(succeeded.hexAvailable).toBe(true)

    // 第二轮：构建入口改为非零退出；上一轮的 HEX 仍在磁盘上。
    writeFileSync(join(projectRoot, 'EIDE', 'Makefile'), 'all:\n\t@exit 2\n')
    await build.getByRole('button', { name: '提交构建' }).click()
    await expect(build.getByText('待确认的执行计划')).toBeVisible({ timeout: 90_000 })
    const second = await readFirstOperation(build)
    expect(second.operationId).not.toBe(first.operationId)
    await build.getByRole('button', { name: '确认并派发' }).click()
    await expect.poll(async () => (await readOperationById(build, second.operationId)).lifecycle, {
      timeout: 120_000, intervals: [500, 1000, 2000],
    }).toBe('ended')
    const failed = await readOperationById(build, second.operationId)
    expect(failed.outcome).toBe('failed')
    expect(failed.hexAvailable).toBe(false)
    expect(failed.artifacts).toEqual([])
    // 上一轮记录仍可用；失败记录自己的输出目录里没有 HEX。
    expect((await readOperationById(build, first.operationId)).hexAvailable).toBe(true)
    const hexes = readdirSync(join(projectRoot, '.mcu-desktop', 'mcu', 'builds', second.operationId, 'output'))
      .filter(name => name.toLowerCase().endsWith('.hex'))
    expect(hexes).toEqual([])

    await build.getByRole('button', { name: new RegExp(shortIdOf(second.operationId), 'u') }).click()
    await expect(build.getByText('构建失败').first()).toBeVisible({ timeout: 30_000 })
    await expect(build.getByText('本次产物')).toHaveCount(0)
    await build.getByRole('button', { name: new RegExp(shortIdOf(first.operationId), 'u') }).click()
    await expect(build.getByText('本次产物')).toBeVisible({ timeout: 30_000 })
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

    const buildWindowPromise = app.waitForEvent('window')
    await shell.evaluate(async () => {
      await (window as unknown as { localDshHost: { openBuildWindow(): Promise<boolean> } }).localDshHost.openBuildWindow()
    })
    const build = await buildWindowPromise
    await build.waitForLoadState('domcontentloaded')

    // 1) A 会话提交并派发到运行中。
    await expect(build.getByRole('button', { name: '提交构建' })).toBeEnabled({ timeout: 60_000 })
    await build.getByRole('button', { name: '提交构建' }).click()
    await expect(build.getByText('待确认的执行计划')).toBeVisible({ timeout: 90_000 })
    const awaitingA = await readFirstOperation(build)
    expect(awaitingA.lifecycle).toBe('awaiting_confirmation')
    expect(awaitingA.sessionId).toBe(sessionA)
    await build.getByRole('button', { name: '确认并派发' }).click()
    await expect.poll(async () => (await readOperationById(build, awaitingA.operationId)).lifecycle, {
      timeout: 60_000, intervals: [200, 500, 1000],
    }).toBe('running')
    console.log('[C2] A running', awaitingA.operationId, 'session', sessionA)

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

    await build.getByRole('button', { name: '提交构建' }).click()
    await expect.poll(async () => (await readFirstOperation(build)).lifecycle, {
      timeout: 90_000, intervals: [500, 1000, 2000],
    }).toBe('waiting')
    const queued = await readFirstOperation(build)
    expect(queued.operationId).not.toBe(awaitingA.operationId)
    expect(queued.sessionId).toBe(sessionB)
    await expect(build.getByText('等待派发').first()).toBeVisible({ timeout: 30_000 })
    console.log('[C2] B queued', queued.operationId, queued.lifecycle)

    // 3) 运行窗口内写入一个输入文件：make 仍以 0 正常退出，但输入证据已变化，
    //    因此只能是「产物未确认」，不能因为退出 0 就给出可用 HEX。
    writeFileSync(join(projectRoot, 'Src', 'c2-input-change.c'), '/* changed while A was running */\n')
    await expect.poll(async () => (await readOperationById(build, awaitingA.operationId)).lifecycle, {
      timeout: 120_000, intervals: [500, 1000, 2000],
    }).toBe('ended')
    const unverified = await readOperationById(build, awaitingA.operationId)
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

    await build.getByRole('button', { name: new RegExp(shortIdOf(awaitingA.operationId), 'u') }).click()
    await expect(build.getByText('产物未确认：不提供可用 HEX，请查看证据与失败原因。')).toBeVisible({ timeout: 30_000 })
    await expect(build.getByText('产物缺失或归属不明（artifact_missing）').first()).toBeVisible()

    // 4) A 释放工程后 B 才能进入待确认；排在后面的操作没有提前拿到计划。
    await expect.poll(async () => (await readOperationById(build, queued.operationId)).lifecycle, {
      timeout: 120_000, intervals: [500, 1000, 2000],
    }).toBe('awaiting_confirmation')
    const awaitingB = await readOperationById(build, queued.operationId)
    expect(awaitingB.sessionId).toBe(sessionB)
    expect(awaitingB.canConfirm).toBe(true)
    await build.getByRole('button', { name: new RegExp(shortIdOf(queued.operationId), 'u') }).click()
    await expect(build.getByText('待确认的执行计划')).toBeVisible({ timeout: 30_000 })

    // 5) B 重提：生成新操作，旧项转 cancelled 并记录替代关系。
    await build.getByRole('button', { name: '提交构建' }).click()
    await expect.poll(async () => ((await readOperationById(build, queued.operationId)).replacedBy ?? '').startsWith('op-'), {
      timeout: 90_000, intervals: [300, 500, 1000],
    }).toBe(true)
    const replaced = await readOperationById(build, queued.operationId)
    expect(replaced.lifecycle).toBe('cancelled')
    expect(replaced.outcome).toBe('not_evaluated')
    const replacementId = replaced.replacedBy
    expect(replacementId).toBeTruthy()
    expect(replacementId).not.toBe(queued.operationId)

    await expect.poll(async () => (await readOperationById(build, replacementId as string)).lifecycle, {
      timeout: 120_000, intervals: [500, 1000, 2000],
    }).toBe('awaiting_confirmation')
    const replacement = await readOperationById(build, replacementId as string)
    expect(replacement.operationId).not.toBe(queued.operationId)
    expect(replacement.sessionId).toBe(sessionB)

    // 页面必须显示替代提示，而不是继续展示旧计划；记录总数不因重提而膨胀。
    await build.getByRole('button', { name: new RegExp(shortIdOf(queued.operationId), 'u') }).click()
    await expect(build.getByText(`已被新提交替代（${replacementId}），旧计划不再生效。`)).toBeVisible({ timeout: 30_000 })
    await expect(build.getByText('已取消').first()).toBeVisible()
    await expect(build.getByText('3 条')).toBeVisible({ timeout: 30_000 })

    // 6) 新计划仍是可取消的待确认项：页面取消后不再拦退出。
    await build.getByRole('button', { name: new RegExp(shortIdOf(replacementId as string), 'u') }).click()
    await expect(build.getByText('待确认的执行计划')).toBeVisible({ timeout: 30_000 })
    await build.getByRole('button', { name: '取消等待' }).click()
    await expect.poll(async () => (await readOperationById(build, replacementId as string)).lifecycle, {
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
    await expect.poll(async () => await shell.evaluate(async () => {
      const view = await (window as unknown as { localDshHost: { getView(): Promise<{ snapshot?: { session?: { status?: string } } }> } }).localDshHost.getView()
      return view.snapshot?.session?.status ?? 'none'
    }), { timeout: 120_000, intervals: [500, 1000, 2000] }).toBe('ready')
    const buildWindowPromise = app.waitForEvent('window')
    await shell.evaluate(async () => {
      await (window as unknown as { localDshHost: { openBuildWindow(): Promise<boolean> } }).localDshHost.openBuildWindow()
    })
    const build = await buildWindowPromise
    await build.waitForLoadState('domcontentloaded')
    await expect(build.getByRole('button', { name: '提交构建' })).toBeEnabled({ timeout: 60_000 })
    await build.getByRole('button', { name: '提交构建' }).click()
    await expect(build.getByText('待确认的执行计划')).toBeVisible({ timeout: 90_000 })
    await build.getByRole('button', { name: '确认并派发' }).click()
    await expect.poll(async () => (await readFirstOperation(build)).lifecycle, { timeout: 240_000, intervals: [500, 1000, 2000] }).toBe('ended')
    const before = await readFirstOperation(build)
    expect(before.outcome).toBe('succeeded')
    expect(typeof before.sessionId).toBe('string')

    // 切到真实的新会话：构建记录归属原会话，但跨会话仍必须可查。
    const sessionB = await createDesktopSession(shell)
    expect(sessionB).toBeTruthy()
    expect(sessionB).not.toBe(before.sessionId)
    await expect.poll(async () => await readCodingSession(shell), {
      timeout: 120_000, intervals: [500, 1000, 2000],
    }).toBe(sessionB)
    await waitForReadySession(shell)
    expect(await readCodingSession(shell)).toBe(sessionB)

    const after = await readFirstOperation(build)
    expect(after.operationId).toBe(before.operationId)
    expect(after.sessionId).toBe(before.sessionId)
    expect(after.outcome).toBe('succeeded')
    expect(after.hexAvailable).toBe(true)
    expect((after.logs ?? []).length).toBeGreaterThan(0)

    // 关闭工程窗与构建窗后由任务主页按同一 operationId 找回记录。
    const homePromise = app.waitForEvent('window')
    await app.evaluate(({ BrowserWindow }) => {
      for (const window of BrowserWindow.getAllWindows()) window.close()
    })
    const home = await homePromise
    await home.waitForLoadState('domcontentloaded')
    const shortId = before.operationId.replace(/^op-/u, '').slice(0, 8)
    await expect(home.getByText(new RegExp(shortId, 'u')).first()).toBeVisible({ timeout: 60_000 })

    // 同路径重开：关闭应用后以同一 profile 和同一工程路径重启。
    // 工程身份与记录必须沿用，不能因为重开生成第二个工程或丢掉历史。
    await app.close()
    app = await launch()
    const reopenedShell = await app.firstWindow()
    await reopenedShell.waitForLoadState('domcontentloaded')
    await waitForReadySession(reopenedShell)
    const reopenedWindow = app.waitForEvent('window')
    await reopenedShell.evaluate(async () => {
      await (window as unknown as { localDshHost: { openBuildWindow(): Promise<boolean> } }).localDshHost.openBuildWindow()
    })
    const reopenedBuild = await reopenedWindow
    await reopenedBuild.waitForLoadState('domcontentloaded')
    const reopened = await readOperationById(reopenedBuild, before.operationId)
    expect(reopened.projectId).toBe(before.projectId)
    expect(reopened.sessionId).toBe(before.sessionId)
    expect(reopened.outcome).toBe('succeeded')
    expect(reopened.hexAvailable).toBe(true)
    expect((reopened.logs ?? []).length).toBeGreaterThan(0)
    const reopenedCount = await reopenedBuild.evaluate(async () => {
      const api = (window as unknown as { mcuDesktop: { mcu: { listOperations(input: { limit: number }): Promise<{ records: unknown[] }> } } }).mcuDesktop.mcu
      return (await api.listOperations({ limit: 20 })).records.length
    })
    expect(reopenedCount).toBe(1)
    console.log('MCU_G17_C1_REOPEN_EVIDENCE', JSON.stringify({
      operationId: before.operationId,
      projectId: before.projectId,
      lifecycle: reopened.lifecycle,
      hexAvailable: reopened.hexAvailable,
      records: reopenedCount,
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
    const next = app.waitForEvent('window')
    await shell.evaluate(async () => {
      await (window as unknown as { localDshHost: { openBuildWindow(): Promise<boolean> } }).localDshHost.openBuildWindow()
    })
    const build = await next
    await build.waitForLoadState('domcontentloaded')
    await expect(build.getByRole('button', { name: '提交构建' })).toBeEnabled({ timeout: 60_000 })
    await build.getByRole('button', { name: '提交构建' }).click()
    await expect(build.getByText('待确认的执行计划')).toBeVisible({ timeout: 90_000 })
    const awaiting = await readFirstOperation(build)
    await build.getByRole('button', { name: '确认并派发' }).click()
    await expect.poll(async () => (await readOperationById(build, awaiting.operationId)).lifecycle, {
      timeout: 120_000, intervals: [500, 1000, 2000],
    }).toBe('ended')

    const view = await readOperationById(build, awaiting.operationId)
    expect(view.outcome).toBe('unverified')
    expect(view.failureCode).toBe('artifact_missing')
    expect(view.hexAvailable).toBe(false)
    expect(view.artifacts).toEqual([])
    const archive = JSON.parse(readFileSync(join(projectRoot, '.mcu-desktop', 'mcu', 'builds', awaiting.operationId, 'result.json'), 'utf8'))
    expect(archive.outcome).toBe('unverified')
    expect(archive.monitor?.overflow).toBe(true)
    expect(archive.monitor?.changed).toBe(true)

    await build.getByRole('button', { name: new RegExp(shortIdOf(awaiting.operationId), 'u') }).click()
    await expect(build.getByText('产物未确认：不提供可用 HEX，请查看证据与失败原因。')).toBeVisible({ timeout: 30_000 })
    await expect(build.getByText('本次产物')).toHaveCount(0)
    await expect(build.getByText('构建成功')).toHaveCount(0)
    console.log('MCU_G17_C3_OVERFLOW_EVIDENCE', JSON.stringify({
      operationId: awaiting.operationId,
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
    const next = app.waitForEvent('window')
    await shell.evaluate(async () => {
      await (window as unknown as { localDshHost: { openBuildWindow(): Promise<boolean> } }).localDshHost.openBuildWindow()
    })
    const build = await next
    await build.waitForLoadState('domcontentloaded')
    await expect(build.getByRole('button', { name: '提交构建' })).toBeEnabled({ timeout: 60_000 })
    await build.getByRole('button', { name: '提交构建' }).click()
    await expect(build.getByText('待确认的执行计划')).toBeVisible({ timeout: 90_000 })
    operationId = (await readFirstOperation(build)).operationId
    await build.getByRole('button', { name: '确认并派发' }).click()
    await expect.poll(async () => (await readOperationById(build, operationId)).lifecycle, {
      timeout: 60_000, intervals: [200, 500, 1000],
    }).toBe('running')
    // 先确认部分日志已写入，再让 Host 消失。
    await expect.poll(async () => ((await readOperationById(build, operationId)).logs ?? []).some(line => line.text.includes('partial-log-start')), {
      timeout: 60_000, intervals: [300, 500, 1000],
    }).toBe(true)

    const mainPid = await app.evaluate(() => process.pid)
    const hostPid = operationHostPid(mainPid)
    expect(hostPid).toBeTruthy()
    spawnSync('taskkill', ['/F', '/PID', String(hostPid)], { stdio: 'ignore' })

    // Host 不在：页面只能报不可用，不能显示成功或可用 HEX。
    await expect(build.getByText(/operation host is not running/u).first()).toBeVisible({ timeout: 60_000 })
    await expect(build.getByText('本次产物')).toHaveCount(0)
    await expect(build.getByText('构建成功')).toHaveCount(0)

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
    const nextBuild = app.waitForEvent('window')
    await restarted.evaluate(async () => {
      await (window as unknown as { localDshHost: { openBuildWindow(): Promise<boolean> } }).localDshHost.openBuildWindow()
    })
    const buildAgain = await nextBuild
    await buildAgain.waitForLoadState('domcontentloaded')
    await expect.poll(async () => (await readOperationById(buildAgain, operationId)).lifecycle, {
      timeout: 120_000, intervals: [500, 1000, 2000],
    }).toBe('result_unknown')
    const recovered = await readOperationById(buildAgain, operationId)
    expect(recovered.outcome).toBeUndefined()
    expect(recovered.hexAvailable).toBe(false)
    expect(recovered.artifacts).toEqual([])
    expect(recovered.release?.state).toBe('release_pending')
    expect(recovered.recovery?.reason).toBe('host_restart')
    expect((recovered.logs ?? []).some(line => line.text.includes('partial-log-start'))).toBe(true)
    // 归档保持部分状态：日志在，不能凭空出现成功结果。
    const archiveDir = join(projectRoot, '.mcu-desktop', 'mcu', 'builds', operationId)
    expect(readFileSync(join(archiveDir, 'build.log'), 'utf8')).toContain('partial-log-start')
    expect(existsSync(join(archiveDir, 'result.json'))).toBe(false)

    // 不自动重放：观察窗口内记录数不变、状态不回退。
    await new Promise(resolve => setTimeout(resolve, 6_000))
    const count = await buildAgain.evaluate(async () => {
      const api = (window as unknown as { mcuDesktop: { mcu: { listOperations(input: { limit: number }): Promise<{ records: unknown[] }> } } }).mcuDesktop.mcu
      const listed = await api.listOperations({ limit: 20 })
      return listed.records.length
    })
    expect(count).toBe(1)
    expect((await readOperationById(buildAgain, operationId)).lifecycle).toBe('result_unknown')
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
 * 入口沿用页面构建的配置/提交/确认流程；结果卡只在发起会话出现，详情复用同一
 * 构建记录页并按 operationId 选中。覆盖 1440/1024、A/B 会话与关窗后主页找回。
 */
test('会话内构建入口、结果卡与详情（1440/1024）', async () => {
  expect(process.platform).toBe('win32')
  const { root, projectRoot } = prepareProject()
  let app: ElectronApplication | undefined
  try {
    app = await electron.launch({
      args: [`--user-data-dir=${join(root, 'profile')}`, join(repo, 'apps', 'desktop'), '--dsh-local-host'],
      cwd: repo,
      env: {
        ...inheritedEnv(true),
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
    await shell.getByRole('complementary', { name: '主导航' })
      .getByRole('button', { name: '开发会话', exact: true }).click()
    await shell.getByRole('group', { name: '当前工程会话' }).locator('[data-studio-session]').first().click()
    await expect(shell.locator('[data-studio-page="session"]')).toBeAttached()
    const sessionA = await readCodingSession(shell)
    const resize = async (width: number, height: number): Promise<void> => {
      await app?.evaluate(({ BrowserWindow }, size) => {
        for (const window of BrowserWindow.getAllWindows()) if (!window.isDestroyed()) window.setContentSize(size.width, size.height)
      }, { width, height })
    }

    await resize(1440, 900)
    const dock = shell.locator('[data-local-build-dock]')
    await expect(dock).toBeVisible({ timeout: 60_000 })
    await expect(shell.locator('[data-composer-seat] [data-local-build-dock]')).toHaveCount(0)
    const buildButton = dock.getByRole('button', { name: '构建' })
    await expect(buildButton).toBeEnabled({ timeout: 60_000 })

    const detailPanel = shell.locator('[data-build-detail-panel]')
    await buildButton.click()
    await expect(detailPanel).toBeVisible({ timeout: 90_000 })
    expect(app.windows()).toEqual([shell])
    const rightColumnDetail = shell.locator('[data-rightbar-col] [data-build-detail-panel]')
    await expect(rightColumnDetail).toBeVisible()
    await expect(dock).toBeVisible()
    await expect.poll(async () => {
      const panel = await detailPanel.boundingBox()
      const composer = await dock.boundingBox()
      return panel !== null && composer !== null && panel.width < 700 && composer.x + composer.width <= panel.x + 1
    }).toBe(true)
    await expect(detailPanel.getByText('待确认的执行计划')).toBeVisible({ timeout: 90_000 })
    const operationId = await detailPanel.getAttribute('data-operation-id')
    if (operationId === null) throw new Error('missing operation id in build detail')
    await detailPanel.getByRole('button', { name: '确认并派发' }).click()
    await expect.poll(async () => await detailPanel.locator('[data-build-detail-status]').innerText(), {
      timeout: 240_000, intervals: [500, 1000, 2000],
    }).toContain('构建成功')
    await detailPanel.getByRole('button', { name: '关闭' }).click()
    await expect(detailPanel).toBeHidden()

    const card = dock.locator('[data-build-card]')
    await expect(card).toHaveAttribute('data-operation-id', operationId, { timeout: 60_000 })
    await expect(dock.getByText('构建成功').first()).toBeVisible()
    await expect(dock.getByText(/可用 HEX/u).first()).toBeVisible()

    // 1024：平台侧栏、会话入口与卡片仍可见，主视图无横向溢出。
    await resize(1024, 800)
    await expect(dock).toBeVisible()
    expect(await shell.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(1)

    // 查看详情：同一 operationId；关闭详情后焦点与页面滚动回到原处。
    const detailButton = dock.getByRole('button', { name: '查看详情' })
    await detailButton.focus()
    const scrollBefore = await shell.evaluate(() => document.querySelector<HTMLElement>('[data-conversation-scroll]')?.scrollTop ?? window.scrollY)
    await detailButton.click()
    await expect(detailPanel).toBeVisible({ timeout: 30_000 })
    await expect(detailPanel.getByText(operationId, { exact: true })).toBeVisible({ timeout: 30_000 })
    const mainDetail = shell.locator('[data-build-detail-in-main] [data-build-detail-panel]')
    await expect(mainDetail).toBeVisible()
    await expect(dock).toBeHidden()
    await expect(shell.getByRole('complementary', { name: '主导航' })).toBeVisible()
    await expect.poll(async () => await mainDetail.evaluate(panel => {
      const { left, right } = panel.getBoundingClientRect()
      return left >= 56 && Math.abs(right - window.innerWidth) <= 2
    })).toBe(true)
    await mainDetail.getByRole('button', { name: '返回会话' }).click()
    await expect(detailPanel).toBeHidden()
    await expect.poll(async () => await shell.evaluate(() => document.querySelector<HTMLElement>('[data-conversation-scroll]')?.scrollTop ?? window.scrollY)).toBe(scrollBefore)
    await expect.poll(async () => await shell.evaluate(() => document.activeElement?.textContent ?? '')).toContain('查看详情')

    // B 会话不显示 A 的结果卡；切回 A 后同一 operationId 恢复。
    const sessionB = await createDesktopSession(shell)
    await expect.poll(async () => await readCodingSession(shell)).toBe(sessionB)
    await waitForReadySession(shell)
    await expect(dock.locator('[data-build-card]')).toHaveCount(0, { timeout: 30_000 })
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
    await expect(dock.locator('[data-build-card]')).toHaveAttribute('data-operation-id', operationId, { timeout: 60_000 })

    // 关窗后任务主页按同一 operationId 找回。
    const homePromise = app.waitForEvent('window')
    await app.evaluate(({ BrowserWindow }) => {
      for (const window of BrowserWindow.getAllWindows()) window.close()
    })
    const home = await homePromise
    await home.waitForLoadState('domcontentloaded')
    await expect(home.getByText(new RegExp(shortIdOf(operationId), 'u')).first()).toBeVisible({ timeout: 60_000 })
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

test('工程概览独立入口与通用 Coding 并存', async () => {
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
    const dock = shell.locator('[data-local-build-dock]')
    await expect(dock).toBeVisible({ timeout: 60_000 })

    const overviewPromise = app.waitForEvent('window')
    await dock.getByRole('button', { name: '工程概览' }).click()
    const overview = await overviewPromise
    await overview.waitForLoadState('domcontentloaded')
    const page = overview.locator('[data-project-overview]')
    await expect(page).toBeVisible({ timeout: 30_000 })
    await expect(overview.getByText(projectRoot, { exact: true })).toBeVisible({ timeout: 30_000 })
    await expect(overview.getByText('GCC / Make（EIDE）').first()).toBeVisible()
    await expect(overview.locator('[data-overview-config="gcc-make"]')).toContainText('EIDE')
    await expect(overview.locator('[data-overview-tool]')).toContainText(/GNU Make/u)
    await expect(overview.getByText('还没有构建记录。')).toBeVisible()
    await overview.getByRole('button', { name: '进入开发会话' }).click()
    await expect(overview.getByText('已聚焦当前工程窗口。')).toBeVisible({ timeout: 30_000 })
    // 通用 Coding 会话和旧首页未被替换。
    await expect(dock.getByRole('button', { name: '构建' })).toBeVisible()

    await app.evaluate(({ BrowserWindow }) => {
      for (const window of BrowserWindow.getAllWindows()) if (!window.isDestroyed()) window.setContentSize(1024, 700)
    })
    expect(await overview.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(1)

    const buildWindowPromise = app.waitForEvent('window')
    await overview.getByRole('button', { name: '构建记录' }).click()
    const build = await buildWindowPromise
    await build.waitForLoadState('domcontentloaded')
    await expect(build.locator('.brand')).toContainText('构建记录')
    await build.close()
    await overview.close()
    await expect(shell.locator('[data-local-build-dock]')).toBeVisible()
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

test('平台主页列出工程并可进入工程概览', async () => {
  expect(process.platform).toBe('win32')
  const { root, projectRoot } = prepareProject()
  let app: ElectronApplication | undefined
  try {
    const sessionIds = ['fixture-session-a', 'fixture-session-b']
    const agentSessions = join(projectRoot, '.mcu-desktop', 'agent', 'sessions')
    const sessionIndex = join(projectRoot, '.mcu-desktop', 'config')
    mkdirSync(agentSessions, { recursive: true })
    mkdirSync(sessionIndex, { recursive: true })
    writeFileSync(join(sessionIndex, 'sessions.json'), JSON.stringify(sessionIds.map((id, i) => ({
      id, name: `构建验收会话 ${i + 1}`, blank: false, titleSource: 'user',
    }))))
    for (const [i, id] of sessionIds.entries()) {
      const timestamp = new Date(Date.now() - 60_000 + i * 1000).toISOString()
      const file = `${createHash('sha256').update(id).digest('hex').slice(0, 16)}.jsonl`
      writeFileSync(join(agentSessions, file), [
        { type: 'session', version: 3, id, timestamp, cwd: projectRoot },
        { type: 'message', id: 'fixture-user', parentId: null, timestamp, message: {
          role: 'user', content: [{ type: 'text', text: `会话 ${i + 1} 的历史消息` }], timestamp: Date.parse(timestamp),
        } },
      ].map(line => JSON.stringify(line)).join('\n') + '\n')
    }
    app = await electron.launch({
      args: [`--user-data-dir=${join(root, 'profile')}`, join(repo, 'apps', 'desktop'), '--dsh-local-host'],
      cwd: repo,
      env: {
        ...inheritedEnv(true),
        MCU_WORKSPACE_ROOT: projectRoot,
        MCU_MODEL_PROVIDER: modelProvider,
        MCU_MODEL_ID: modelId,
        MCU_BUILD_MAKE: makePath,
        GCC_PATH: gccPath,
        MCU_BUILD_EXTERNAL_ROOTS: join(root, 'sdk'),
      },
    })
    const platform = await app.firstWindow()
    await platform.waitForLoadState('domcontentloaded')
    await expect(platform.locator('[data-platform-home]')).toBeVisible({ timeout: 30_000 })
    await expect(platform.locator('[data-studio-page="home"]')).toBeVisible()
    await expect(platform.locator('[data-windows-menu]')).toBeVisible()
    await expect(platform.getByRole('complementary', { name: '主导航' })).toBeVisible()
    await expect(platform.getByRole('tree', { includeHidden: true })).toHaveCount(0)
    const card = platform.locator('[data-platform-project]').filter({ hasText: 'EXTI_ToggleLed_IT' }).first()
    await expect(card).toBeVisible({ timeout: 30_000 })
    await expect(card).toContainText(projectRoot)
    await expect(card).toContainText('GCC / Make（EIDE）@1')
    await expect(card.locator('[data-platform-recent]')).toContainText('最近构建：无记录或未取得')

    const makefile = join(projectRoot, 'EIDE', 'Makefile')
    await app.evaluate(({ dialog }, path) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path] })
    }, makefile)
    await platform.getByRole('button', { name: '打开工程文件' }).click()
    await expect(card).toContainText(makefile)
    const otherRoot = join(root, 'project-B')
    mkdirSync(otherRoot)
    await app.evaluate(({ dialog }, path) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path] })
    }, otherRoot)
    await platform.getByRole('button', { name: '打开工程目录' }).click()
    await expect(platform.getByRole('heading', { name: 'project-B', exact: true })).toBeVisible()
    await app.evaluate(({ dialog }, path) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path] })
    }, projectRoot)
    await platform.getByRole('button', { name: '打开工程目录' }).click()
    await expect(card).toContainText('从工程目录进入')

    const openHardware = platform.getByRole('button', { name: '核对目标信息' })
    await openHardware.click()
    const hardwareDialog = platform.locator('[data-hardware-dialog]')
    await expect(hardwareDialog).toBeVisible()
    await expect(hardwareDialog.getByLabel('完整料号')).toBeFocused()
    await hardwareDialog.getByLabel('完整料号').fill('PY32F072ER1BT7')
    await hardwareDialog.getByRole('checkbox').first().check()
    await hardwareDialog.getByRole('button', { name: '保存到工程' }).click()
    await expect(hardwareDialog).toBeHidden()
    await expect(openHardware).toBeFocused()
    await expect(platform.getByText('PY32F072ER1BT7').first()).toBeVisible()

    await platform.getByRole('button', { name: '工程资料' }).click()
    await expect(platform.getByRole('heading', { name: '工程资料' })).toBeVisible()
    await expect(platform.getByText('SDK / Pack 声明')).toBeVisible()
    await platform.getByRole('button', { name: '登记声明' }).click()
    const declarationDialog = platform.locator('[data-declaration-dialog]')
    await expect(declarationDialog).toBeVisible()
    await declarationDialog.getByLabel('SDK 发布版').fill('Firmware V1.1.4')
    await declarationDialog.getByRole('button', { name: '保存到工程' }).click()
    await expect(declarationDialog).toBeHidden()
    await expect(platform.getByText('Firmware V1.1.4')).toBeVisible()
    await platform.getByRole('button', { name: /返回工程概览/u }).click()
    await expect(platform.getByRole('heading', { name: 'EXTI_ToggleLed_IT' })).toBeVisible()
    await platform.reload()
    await expect(platform.getByText('PY32F072ER1BT7').first()).toBeVisible()
    await expect(platform.getByText('Firmware V1.1.4').first()).toBeVisible()

    await platform.getByRole('button', { name: '平台首页' }).click()
    await expect(platform.getByRole('heading', { name: '平台首页' })).toBeVisible()
    await expect(platform.getByRole('heading', { name: '已登记工程', exact: true })).toBeVisible()
    await platform.locator('[data-platform-project-card]').filter({ hasText: 'EXTI_ToggleLed_IT' })
      .getByRole('button', { name: '切换为当前工程' }).click()
    await expect(platform.getByRole('heading', { name: 'EXTI_ToggleLed_IT' })).toBeVisible()

    const navigation = platform.getByRole('complementary', { name: '主导航' })
    const disclosure = navigation.getByRole('button', { name: '开发会话', exact: true })
    const group = navigation.getByRole('group', { name: '当前工程会话' })
    const conversation = platform.locator('[data-studio-page="session"] [data-conversation-content]')
    await expect(disclosure).toHaveAttribute('aria-expanded', 'false')
    await disclosure.press('Enter')
    await expect(disclosure).toHaveAttribute('aria-expanded', 'true')
    await expect(card).toBeVisible()
    for (const [i, id] of sessionIds.entries()) {
      const row = group.locator(`[data-studio-session$=":${id}"]`)
      await row.click()
      await expect(row).toHaveAttribute('aria-current', 'page')
      await expect(conversation.getByText(`会话 ${i + 1} 的历史消息`, { exact: true })).toBeVisible()
    }
    await disclosure.click()
    await expect(disclosure).toHaveAttribute('aria-expanded', 'false')
    await expect(group).toBeHidden()
    await expect(conversation).toBeVisible()
    await expect(navigation).toBeVisible()
    await expect(platform.locator('[data-windows-menu]')).toBeVisible()
    await expect(platform.locator('[data-local-build-dock]')).toContainText('GCC / Make（EIDE）')
    expect(app.windows()).toEqual([platform])
    await navigation.getByRole('button', { name: '工程概览', exact: true }).click()

    await expect(platform.locator('[data-platform-in-window]')).toBeVisible()
    await expect(conversation).toBeHidden()
    await expect(platform.getByRole('tree', { includeHidden: true })).toHaveCount(0)
    await platform.getByRole('button', { name: '构建与设备' }).click()
    await platform.getByRole('button', { name: '发起构建' }).click({ timeout: 15_000 })
    await expect(platform.getByText(/已提交 op-/u)).toBeVisible({ timeout: 30_000 })
    const build = platform.locator('[data-build-records]')
    await expect(build.getByText('待确认的执行计划')).toBeVisible()
    expect(app.windows()).toEqual([platform])
    await build.getByRole('button', { name: '返回', exact: true }).click()
    await expect(platform.locator('[data-platform-operation]').first()).toBeVisible({ timeout: 30_000 })
    await navigation.getByRole('button', { name: '工程概览', exact: true }).click()

    await card.getByRole('button', { name: '工程概览' }).click()
    await expect(card.getByText(projectRoot, { exact: true })).toBeVisible()
    await expect(platform.getByText('PY32F072ER1BT7').first()).toBeVisible()
    await expect(platform.getByText('Firmware V1.1.4').first()).toBeVisible()

    const recordLink = platform.locator('[data-platform-operation]').first()
    const operationId = await recordLink.getAttribute('data-platform-operation')
    if (operationId === null) throw new Error('构建记录未提供操作编号')
    await recordLink.getByRole('button', { name: '查看详情' }).click()
    await expect(build.locator('[data-build-record-id]')).toHaveAttribute('data-build-record-id', operationId)
    expect(app.windows()).toEqual([platform])
    await build.getByRole('button', { name: '返回', exact: true }).click()
    const exit = platform.getByRole('button', { name: '退出应用' })
    await exit.click()
    const review = platform.locator('[data-platform-quit]')
    await expect(review).toHaveAttribute('data-platform-quit', 'confirm')
    await review.getByRole('button', { name: '查看原操作' }).click()
    await expect(review.getByText(operationId, { exact: true })).toBeVisible()
    await review.getByRole('button', { name: '返回退出核对' }).click()
    await expect(review.getByRole('button', { name: '查看原操作' })).toBeFocused()
    await review.getByRole('button', { name: '返回等待' }).click()
    await expect(exit).toBeFocused()
    expect((await readOperationById(platform, operationId)).lifecycle).toBe('awaiting_confirmation')

    await exit.click()
    await review.getByRole('button', { name: '停止操作后退出' }).click()
    await expect(review).toHaveAttribute('data-platform-quit', 'ready')
    expect((await readOperationById(platform, operationId)).lifecycle).toBe('cancelled')
    await review.getByRole('button', { name: '返回任务' }).click()
    await expect(review).toBeHidden()

    // Re-enter with an active operation and let the normal app quit path finish.
    await platform.getByRole('button', { name: '构建与设备' }).click()
    await platform.getByRole('button', { name: '发起构建' }).click()
    await expect(platform.getByText(/已提交 op-/u)).toBeVisible()
    await expect(build.getByText('待确认的执行计划')).toBeVisible()
    expect(app.windows()).toEqual([platform])
    await exit.click()
    await review.getByRole('button', { name: '停止操作后退出' }).click()
    await expect(review).toHaveAttribute('data-platform-quit', 'ready')
    await Promise.all([
      app.waitForEvent('close'),
      review.getByRole('button', { name: '继续退出' }).click(),
    ])
    app = undefined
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
 * G17-C5：在另一目录顺序打开工程副本，再切回原工程。
 *
 * 验收点：有构建记录窗或未完成待确认构建时 DSH 切换被拒；取消待确认后可以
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

    let build: Page | undefined
    let pageA: Page
    const ensureBuildWindow = async (): Promise<Page> => {
      if (build !== undefined) {
        await shell.evaluate(async () => {
          await (window as unknown as { localDshHost: { openBuildWindow(): Promise<boolean> } }).localDshHost.openBuildWindow()
        })
        pageA = build
        return build
      }
      const next = app?.waitForEvent('window')
      await shell.evaluate(async () => {
        await (window as unknown as { localDshHost: { openBuildWindow(): Promise<boolean> } }).localDshHost.openBuildWindow()
      })
      build = await next
      await build.waitForLoadState('domcontentloaded')
      pageA = build
      return build
    }
    const listOperationIds = async (page: Page): Promise<string[]> => await page.evaluate(async () => {
      const api = (window as unknown as { mcuDesktop: { mcu: { listOperations(input: { limit: number }): Promise<{ records: Array<{ operationId: string }> }> } } }).mcuDesktop.mcu
      const listed = await api.listOperations({ limit: 20 })
      return listed.records.map(record => record.operationId)
    })

    // 1) 原工程 A：成功构建一次留下历史，再提交一份待确认计划。
    await ensureBuildWindow()
    await expect(pageA.getByRole('button', { name: '提交构建' })).toBeEnabled({ timeout: 60_000 })
    await pageA.getByRole('button', { name: '提交构建' }).click()
    await expect(pageA.getByText('待确认的执行计划')).toBeVisible({ timeout: 90_000 })
    const buildA1 = await readFirstOperation(pageA)
    expect(buildA1.lifecycle).toBe('awaiting_confirmation')
    await pageA.getByRole('button', { name: '确认并派发' }).click()
    await expect.poll(async () => (await readOperationById(pageA, buildA1.operationId)).lifecycle, {
      timeout: 240_000, intervals: [500, 1000, 2000],
    }).toBe('ended')
    const doneA1 = await readOperationById(pageA, buildA1.operationId)
    expect(doneA1.outcome).toBe('succeeded')
    expect(doneA1.hexAvailable).toBe(true)
    expect(doneA1.artifacts[0]?.sha256).toBe(HEX_SHA256)
    const archiveA1 = JSON.parse(readFileSync(join(a.projectRoot, '.mcu-desktop', 'mcu', 'builds', buildA1.operationId, 'result.json'), 'utf8'))
    expect(archiveA1.outcome).toBe('succeeded')

    await pageA.getByRole('button', { name: '提交构建' }).click()
    await expect(pageA.getByText('待确认的执行计划')).toBeVisible({ timeout: 90_000 })
    const pendingA2 = await readFirstOperation(pageA)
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

    // 2) 有构建记录窗或未完成待确认构建时，DSH 工作区切换必须被拒绝。
    const blockedByWindow = await openWorkspaceError(shell, entryB?.workspaceId as string)
    expect(blockedByWindow).toContain('请先关闭构建记录窗口')
    await build?.close()
    build = undefined
    const blockedByPending = await openWorkspaceError(shell, entryB?.workspaceId as string)
    expect(blockedByPending).toContain('未完成的构建')

    // 取消 A 的待确认计划后，才允许切换。
    build = await ensureBuildWindow()
    await pageA.getByRole('button', { name: new RegExp(shortIdOf(pendingA2.operationId), 'u') }).click()
    await expect(pageA.getByText('待确认的执行计划')).toBeVisible({ timeout: 30_000 })
    await pageA.getByRole('button', { name: '取消等待' }).click()
    await expect.poll(async () => (await readOperationById(pageA, pendingA2.operationId)).lifecycle, {
      timeout: 60_000, intervals: [500, 1000, 2000],
    }).toBe('cancelled')
    await build.close()
    build = undefined

    await openWorkspaceById(shell, entryB?.workspaceId as string)
    await expect.poll(async () => await readCodingWorkspaceRoot(shell), {
      timeout: 180_000, intervals: [500, 1000, 2000],
    }).toBe(b.projectRoot.toLowerCase())
    await waitForReadySession(shell)

    // 3) B 窗口看不到 A 的历史或已取消记录。
    build = await ensureBuildWindow()
    await pageA.getByRole('button', { name: '刷新' }).click()
    await expect(pageA.getByText('还没有构建记录。')).toBeVisible({ timeout: 60_000 })
    expect(await listOperationIds(pageA)).toEqual([])

    // 4) 副本重新登记配置并核对工具后真实构建成功。
    await pageA.getByRole('button', { name: '提交构建' }).click()
    await expect(pageA.getByText('待确认的执行计划')).toBeVisible({ timeout: 90_000 })
    const buildB = await readFirstOperation(pageA)
    expect(buildB.lifecycle).toBe('awaiting_confirmation')
    // 不同工程可以有同名初始会话；工程身份比会话 id 更可靠。
    expect(buildB.projectId).toBeTruthy()
    expect(buildB.projectId).not.toBe(buildA1.projectId)
    await pageA.getByRole('button', { name: '确认并派发' }).click()
    await expect.poll(async () => (await readOperationById(pageA, buildB.operationId)).lifecycle, {
      timeout: 240_000, intervals: [500, 1000, 2000],
    }).toBe('ended')
    const doneB = await readOperationById(pageA, buildB.operationId)
    expect(doneB.outcome).toBe('succeeded')
    expect(doneB.hexAvailable).toBe(true)
    expect(doneB.artifacts[0]?.sha256).toBe(HEX_SHA256)
    await build.close()
    build = undefined

    // 5) 切回 A：已结束历史与已取消记录都还在，B 的记录不串入。
    await openWorkspaceById(shell, entryA?.workspaceId as string)
    await expect.poll(async () => await readCodingWorkspaceRoot(shell), {
      timeout: 180_000, intervals: [500, 1000, 2000],
    }).toBe(a.projectRoot.toLowerCase())
    await waitForReadySession(shell)
    expect(await readCodingSession(shell)).toBe(sessionA)

    build = await ensureBuildWindow()
    await pageA.getByRole('button', { name: '刷新' }).click()
    await expect(pageA.getByText('2 条')).toBeVisible({ timeout: 60_000 })
    expect((await listOperationIds(pageA)).sort()).toEqual([buildA1.operationId, pendingA2.operationId].sort())

    const backA1 = await readOperationById(pageA, buildA1.operationId)
    expect(backA1.lifecycle).toBe('ended')
    expect(backA1.outcome).toBe('succeeded')
    expect(backA1.hexAvailable).toBe(true)
    expect(backA1.artifacts[0]?.sha256).toBe(HEX_SHA256)
    const backA2 = await readOperationById(pageA, pendingA2.operationId)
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
