import { execFileSync, spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { expect, test } from '@playwright/test'
import { _electron as electron, type ElectronApplication, type Locator, type Page } from 'playwright'

/**
 * G15-C2：整应用主进程被独立进程强制结束后的恢复。
 *
 * 构造一个持续运行的构建（Makefile 里等待两分钟），确认 make 已在运行后，用
 * `taskkill /F` 只结束 Electron 主进程（不杀进程树）。期望：
 * - 主进程退出后，Job 的 kill-on-close 让执行子进程收敛，不残留 make/ping；
 * - 重启同一 userData 后，同一操作保持 `result_unknown`、占用 `release_pending`、
 *   有 `host_restart` 恢复投影、没有可用 HEX；
 * - 不自动重放构建，记录在观察窗口内不再变化。
 */
const here = dirname(fileURLToPath(import.meta.url))
const repo = resolve(here, '../../..')
const makePath = process.env.MCU_D04_MAKE ?? join(process.env.USERPROFILE ?? '', '.eide', 'bin', 'builder', 'msys', 'bin', 'make.exe')
const gccPath = process.env.MCU_D04_GCC ?? join(process.env.USERPROFILE ?? '', '.eide', 'tools', 'gcc_arm', 'bin')
const relativeProject = 'Projects/PY32F072-STK/Example/EXTI/EXTI_ToggleLed_IT'

test.describe.configure({ timeout: 360_000 })

function inheritedEnv(): Record<string, string> {
  return Object.fromEntries(
    Object.entries(process.env).filter(
      (entry): entry is [string, string] => entry[1] !== undefined && !/^(?:ELECTRON_RUN_AS_NODE|MCU_|COMMAND_GO_)/u.test(entry[0]),
    ),
  )
}

/** 持续运行的工程副本：只保留构建入口和最小输入，Makefile 在构建中等待。 */
function prepareSlowProject(): { root: string; projectRoot: string } {
  const root = mkdtempSync(join(tmpdir(), 'mcu-e2e-crash-'))
  const projectRoot = join(root, 'sdk', relativeProject)
  mkdirSync(join(projectRoot, 'EIDE'), { recursive: true })
  writeFileSync(join(projectRoot, 'EIDE', 'Makefile'), [
    'all:',
    '\t@echo slow-build-start',
    '\t@ping -n 120 127.0.0.1 > /dev/null 2>&1',
    '\t@echo slow-build-end',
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

interface BuildView {
  operationId: string
  sessionId: string
  lifecycle: string
  outcome?: string
  hexAvailable: boolean
  artifacts: unknown[]
  canRecheckRelease?: boolean
  release?: { state?: string; evidence?: string }
  recovery?: { reason?: string; conclusion?: string }
}

async function readOperation(page: Page, operationId: string): Promise<BuildView> {
  return await page.evaluate(async id => {
    const api = (window as unknown as { localDshHost: {
      getOperation(input: { operationId: string }): Promise<{ view: BuildView }>
    } }).localDshHost
    return (await api.getOperation({ operationId: id })).view
  }, operationId)
}

async function countOperations(page: Page): Promise<number> {
  return await page.evaluate(async () => {
    const api = (window as unknown as { localDshHost: {
      listOperations(input: { limit: number }): Promise<{ records: unknown[] }>
    } }).localDshHost
    const listed = await api.listOperations({ limit: 20 })
    return listed.records.length
  })
}

function launchStudio(root: string, projectRoot: string, profile: string): Promise<ElectronApplication> {
  return electron.launch({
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
}

async function readyStudioWindow(app: ElectronApplication): Promise<Page> {
  const page = await app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  await expect.poll(async () => await page.evaluate(async () => {
    const view = await (window as unknown as { localDshHost: {
      getView(): Promise<{ snapshot?: { session?: { status?: string } } }>
    } }).localDshHost.getView()
    return view.snapshot?.session?.status ?? 'none'
  }), { timeout: 120_000, intervals: [500, 1000, 2000] }).toBe('ready')
  expect(app.windows()).toEqual([page])
  return page
}

async function openBuildHistory(page: Page): Promise<Locator> {
  const tab = page.getByRole('tab', { name: '构建', exact: true })
  await tab.click({ timeout: 60_000 })
  const history = page.locator('[data-session-build-view]')
  await expect(history).toBeVisible()
  return history
}

function buildDetail(page: Page, operationId: string): Locator {
  return page.locator(`[data-build-detail-panel][data-operation-id=${JSON.stringify(operationId)}]`)
}

async function submitBuild(page: Page): Promise<string> {
  const history = await openBuildHistory(page)
  const submit = history.getByRole('button', { name: '构建', exact: true })
  await expect(submit).toBeEnabled({ timeout: 60_000 })
  await submit.click()
  const detail = page.locator('[data-build-detail-panel][data-operation-id]')
  await expect(detail).toBeVisible({ timeout: 90_000 })
  const operationId = await detail.getAttribute('data-operation-id')
  if (!operationId) throw new Error('missing operation ID in build details')
  return operationId
}

async function openRecoveredBuild(page: Page, record: BuildView): Promise<void> {
  await page.getByRole('tab', { name: '工程', exact: true }).click({ timeout: 60_000 })
  const project = page.locator('[data-project-workspace]:visible')
  await project.locator('summary').filter({ hasText: /^构建历史$/u }).click()
  const history = project.locator('[data-project-build-history]')
  const card = history.locator(`[data-build-card][data-operation-id=${JSON.stringify(record.operationId)}]`)
  await card.getByRole('button', { name: '查看详情', exact: true }).click({ timeout: 60_000 })
  const detail = buildDetail(page, record.operationId)
  await expect(detail.getByText(record.operationId, { exact: true })).toBeVisible({ timeout: 60_000 })

  const currentSessionId = await page.evaluate(async () => {
    const view = await (window as unknown as { localDshHost: {
      getView(): Promise<{ snapshot?: { coding?: { sessionId?: string } } }>
    } }).localDshHost.getView()
    return view.snapshot?.coding?.sessionId
  })
  expect(currentSessionId).toBeTruthy()
  if (currentSessionId !== record.sessionId) {
    const actions = detail.getByRole('button', { name: /^(?:确认并派发|取消构建|停止(?:运行|构建)|重新核对(?:释放)?)$/u })
    await expect(actions.and(detail.locator('button:enabled'))).toHaveCount(0)
  }
}

const POWERSHELL_FILTER = "$_.Name -ne 'powershell.exe' -and $_.Name -ne 'pwsh.exe'"

/** 用独立控制进程列出命令行含指定标记的进程数（不结束它们）。 */
function processesMatching(token: string): number {
  try {
    const escaped = token.replace(/'/gu, "''")
    const output = execFileSync('powershell.exe', [
      '-NoProfile',
      '-NonInteractive',
      '-Command',
      `@(Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -like '*${escaped}*' -and ${POWERSHELL_FILTER} }).Count`,
    ], { encoding: 'utf8', timeout: 30_000 })
    return Number(output.trim())
  } catch {
    return -1
  }
}

function killProcessesMatching(token: string): void {
  try {
    const escaped = token.replace(/'/gu, "''")
    execFileSync('powershell.exe', [
      '-NoProfile',
      '-NonInteractive',
      '-Command',
      `Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -like '*${escaped}*' -and ${POWERSHELL_FILTER} } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }`,
    ], { encoding: 'utf8', timeout: 30_000 })
  } catch {
    // 清理失败不掩盖原始断言。
  }
}

/** 轮询到满足条件；超时时把最后一次探测值带进错误，避免只看到“超时”。 */
async function waitFor<T>(label: string, probe: () => Promise<T> | T, accept: (value: T) => boolean, timeoutMs: number, intervalMs = 500): Promise<T> {
  const started = Date.now()
  let last: T | string = 'not-called'
  while (Date.now() - started < timeoutMs) {
    try {
      last = await probe()
      if (accept(last as T)) return last as T
    } catch (error) {
      last = `error: ${error instanceof Error ? error.message.split('\n')[0] : 'unknown'}`
    }
    await new Promise(resolve => setTimeout(resolve, intervalMs))
  }
  throw new Error(`${label} did not settle in ${timeoutMs}ms; last=${JSON.stringify(last)}`)
}

test('G17-C4 待确认期间主进程退出，重启后记录为 cancelled 且不自动派发', async () => {
  expect(process.platform).toBe('win32')
  const { root, projectRoot } = prepareSlowProject()
  const profile = join(root, 'profile')
  let app: ElectronApplication | undefined
  let killedPid: number | undefined
  let operationId = ''
  try {
    app = await launchStudio(root, projectRoot, profile)
    const shell = await readyStudioWindow(app)
    operationId = await submitBuild(shell)
    const detail = buildDetail(shell, operationId)
    await expect(detail.getByText('待确认的执行计划', { exact: true })).toBeVisible({ timeout: 90_000 })
    await expect(detail.getByRole('button', { name: '取消构建', exact: true })).toBeEnabled()
    expect(app.windows()).toEqual([shell])

    const launcher = app.process()
    killedPid = await app.evaluate(() => process.pid)
    spawnSync('taskkill', ['/F', '/PID', String(killedPid)], { stdio: 'ignore' })
    await new Promise<void>(resolve => {
      const timer = setTimeout(resolve, 20_000)
      launcher.once('exit', () => { clearTimeout(timer); resolve() })
    })
    app = undefined

    app = await launchStudio(root, projectRoot, profile)
    const restarted = await readyStudioWindow(app)
    const record = await waitFor('cancelled record', () => readOperation(restarted, operationId),
      value => value.lifecycle === 'cancelled', 120_000)
    expect(record.lifecycle).toBe('cancelled')
    expect(record.hexAvailable).toBe(false)
    expect(record.artifacts).toEqual([])
    await openRecoveredBuild(restarted, record)
    expect(app.windows()).toEqual([restarted])
  } finally {
    if (operationId !== '') killProcessesMatching(operationId)
    if (killedPid !== undefined) spawnSync('taskkill', ['/F', '/T', '/PID', String(killedPid)], { stdio: 'ignore' })
    await app?.close().catch(() => undefined)
    killProcessesMatching(profile)
    await new Promise(resolve => setTimeout(resolve, 1_000))
    rmSync(root, { recursive: true, force: true, maxRetries: 40, retryDelay: 250 })
  }
})

test('G15-C2 主进程被强制结束后执行子进程收敛，重启保持结果未知且不重放', async () => {
  expect(process.platform).toBe('win32')
  const { root, projectRoot } = prepareSlowProject()
  const profile = join(root, 'profile')

    let app: ElectronApplication | undefined
    let killedPid: number | undefined
    let operationId = ''
    try {
      app = await launchStudio(root, projectRoot, profile)
      const shell = await readyStudioWindow(app)
      console.log('[G15] first app ready')
      operationId = await submitBuild(shell)
      const detail = buildDetail(shell, operationId)
      await expect(detail.getByText('待确认的执行计划', { exact: true })).toBeVisible({ timeout: 90_000 })
      expect(app.windows()).toEqual([shell])
      await detail.getByRole('button', { name: '确认并派发', exact: true }).click()
      await waitFor('build running', async () => (await readOperation(shell, operationId)).lifecycle, lifecycle => lifecycle === 'running', 60_000)
      console.log('[G15] build running', operationId)

      // 配方确实在运行：make 的命令行里有本次操作的 BUILD_DIR。
      await waitFor('make process visible', () => processesMatching(operationId), count => count > 0, 60_000, 1000)
      console.log('[G15] make process observed')

      // 独立控制进程只结束 Electron 主进程，不杀进程树。
      // `app.process()` 是 Playwright 拉起的 node 启动器，真正的主进程 PID 要从主进程里读。
      const launcher = app.process()
      killedPid = await app.evaluate(() => process.pid)
      expect(killedPid).toBeTruthy()
      console.log('[G15] killing main pid', killedPid, 'launcher', launcher.pid)
      spawnSync('taskkill', ['/F', '/PID', String(killedPid)], { stdio: 'ignore' })
      await new Promise<void>(resolve => {
        const timer = setTimeout(resolve, 20_000)
        launcher.once('exit', () => { clearTimeout(timer); resolve() })
      })
      app = undefined
      console.log('[G15] main exited')

      // kill-on-close 必须让执行链收敛，不留下 make/ping。
      await waitFor('make process exited', () => processesMatching(operationId), count => count === 0, 90_000, 1000)
      console.log('[G15] execution processes converged')

      // 重启同一 userData 与工程：旧操作必须按 host_restart 恢复，而不是自动重放。
      app = await launchStudio(root, projectRoot, profile)
      const restarted = await readyStudioWindow(app)
      console.log('[G15] restarted')
      const view = await waitFor(
        'recovered record',
        () => readOperation(restarted, operationId),
        record => record.lifecycle === 'result_unknown',
        120_000,
        1000,
      )
      console.log('[G15] recovered', view.lifecycle)

      expect(view.lifecycle).toBe('result_unknown')
      expect(view.outcome).toBeUndefined()
      expect(view.hexAvailable).toBe(false)
      expect(view.artifacts).toEqual([])
      expect(view.release?.state).toBe('release_pending')
      expect(view.recovery?.reason).toBe('host_restart')
      expect(view.canRecheckRelease).toBe(true)
      await openRecoveredBuild(restarted, view)
      expect(app.windows()).toEqual([restarted])
      // 恢复后不能自动重放：等待一段可观察窗口，记录数不变且状态不回退。
      await new Promise(resolve => setTimeout(resolve, 8_000))
      expect(await countOperations(restarted)).toBe(1)
      const stable = await readOperation(restarted, operationId)
      expect(stable.lifecycle).toBe('result_unknown')
      expect(stable.release?.state).toBe('release_pending')

      await app.evaluate(({ BrowserWindow }) => {
        BrowserWindow.getAllWindows().find(window => window.webContents.getURL().startsWith('dsh-local:'))?.close()
      })
      const review = restarted.locator('[data-quit-review]')
      await review.getByRole('button', { name: '停止操作后退出', exact: true }).click()
      await expect(review).toHaveAttribute('data-quit-review', 'blocked')
      await expect(review.getByRole('button', { name: '继续退出', exact: true })).toHaveCount(0)
      await review.getByRole('button', { name: '查看原操作', exact: true }).click()
      await expect(review.getByText(operationId, { exact: true })).toBeVisible()
      await review.getByRole('button', { name: '重新核对', exact: true }).click()
      await expect(review.getByText(/Original Job is unavailable/u)).toBeVisible()
      await expect(review).toHaveAttribute('data-quit-review', 'blocked')
      const rechecked = await readOperation(restarted, operationId)
      expect(rechecked.lifecycle).toBe('result_unknown')
      expect(rechecked.release?.state).toBe('release_pending')
      expect(rechecked.hexAvailable).toBe(false)
      await review.getByRole('button', { name: '返回任务', exact: true }).click()
      await expect(review).toBeHidden()
    } finally {
      if (operationId !== '') killProcessesMatching(operationId)
      if (app !== undefined) {
        try {
          const pid = app.process().pid
          if (pid !== undefined) spawnSync('taskkill', ['/F', '/T', '/PID', String(pid)], { stdio: 'ignore' })
        } catch {
          // 主进程已经被强杀时拿不到 pid。
        }
        app = undefined
      }
      // 强制结束主进程后，渲染/工具子进程可能仍持有临时 profile；按 profile 路径清掉再删目录。
      killProcessesMatching(profile)
      if (killedPid !== undefined) {
        spawnSync('taskkill', ['/F', '/T', '/PID', String(killedPid)], { stdio: 'ignore' })
      }
      await new Promise(resolve => setTimeout(resolve, 1_000))
      rmSync(root, { recursive: true, force: true, maxRetries: 40, retryDelay: 250 })
    }
  })
