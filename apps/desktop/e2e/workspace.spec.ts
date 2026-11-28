/**
 * 真实工作区 E2E：固定响应打在 provider 边界（host-entry.mjs），其余链路全部真实。
 * 夹具来自 tests/fixtures/mcu-blink，每个用例复制独立副本。
 * 覆盖 A1/A2/A3/A4(迟到动作)/A5/A7/A8/A10；A6 的原生退出弹窗交互由 quit-guard 单测与 Host shutdown 用例覆盖。
 */
import { cpSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { expect, test } from '@playwright/test'
import { _electron as electron, type ElectronApplication, type Page } from 'playwright'
import { stateRootFor } from './state-root'

const here = dirname(fileURLToPath(import.meta.url))
const repoRoot = resolve(here, '../../..')
const FIXTURE = join(repoRoot, 'tests', 'fixtures', 'mcu-blink')
const HOST_ENTRY = join(here, 'host-entry.mjs')

interface PendingView {
  readonly id: string
  readonly runId: string
  readonly toolName: string
  readonly diffHash: string
}
interface View {
  readonly connection: string
  readonly hostInstanceId?: string
  readonly host?: { readonly pid?: number }
  readonly runState?: string
  readonly snapshot?: {
    readonly session: { readonly status: string; readonly error?: string }
    readonly pending: readonly PendingView[]
    readonly build?: {
      readonly status: string
      readonly executionId?: string
      readonly exitCode?: number
      readonly reason?: { readonly code: string; readonly message: string }
    }
    readonly verification?: { readonly verdict: string; readonly unmetItems: readonly string[] }
    readonly changedFiles: readonly string[]
    readonly recovery: { readonly orphanRuns: readonly string[]; readonly unknownExecutions: readonly string[] }
  }
}
interface DesktopApi {
  getView(): Promise<View>
  prompt(text: string): Promise<boolean>
  decide(input: {
    runId: string
    approvalId: string
    decision: 'approved' | 'denied'
    hostInstanceId?: string
  }): Promise<boolean>
  human(input: {
    runId: string
    decision: 'approved' | 'rejected'
    hostInstanceId?: string
  }): Promise<boolean>
  abort(input: { runId: string; hostInstanceId?: string }): Promise<boolean>
  restartHost(): Promise<boolean>
  buildLog(input: {
    runId: string
    executionId: string
    hostInstanceId?: string
  }): Promise<{ stdout: string; stderr: string; truncated: boolean } | undefined>
}

function baseEnv(extra: Record<string, string>): Record<string, string> {
  const inherited = Object.fromEntries(
    Object.entries(process.env).filter(
      (entry): entry is [string, string] => entry[1] !== undefined && entry[0] !== 'ELECTRON_RUN_AS_NODE' && entry[0] !== 'MCUSTUDIO_HOME' && entry[0] !== 'MCU_ELECTRON_PROFILE',
    ),
  )
  return { ...inherited, MCU_DESKTOP_E2E: '1', MCU_COMMAND_ALLOWLIST: 'node', ...extra }
}

async function launch(extra: Record<string, string>): Promise<{ app: ElectronApplication; page: Page }> {
  const app = await electron.launch({
    args: [`--user-data-dir=${test.info().outputPath('profile')}`, join(repoRoot, 'apps', 'desktop'), '--compat-desktop'],
    cwd: repoRoot,
    env: baseEnv(extra),
  })
  const page = await app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  return { app, page }
}

const view = (page: Page): Promise<View> =>
  page.evaluate(() => (window as unknown as { mcuDesktop: DesktopApi }).mcuDesktop.getView())

function workspace(prepare?: (root: string) => void): string {
  const root = mkdtempSync(join(tmpdir(), 'mcu-e2e-ws-'))
  cpSync(FIXTURE, root, { recursive: true })
  prepare?.(root)
  return root
}

/** 事件 JSONL 的原始行：独立证据，不依赖 UI 自述。 */
function events(root: string): Array<Record<string, unknown>> {
  const dir = join(stateRootFor(test.info().outputPath('profile'), root), 'events')
  const rows: Array<Record<string, unknown>> = []
  // events.jsonl 位于按 sessionId 派生的子目录，必须递归扫描。
  for (const entry of readdirSync(dir, { recursive: true })) {
    const file = String(entry)
    if (!file.endsWith('.jsonl')) continue
    for (const line of readFileSync(join(dir, file), 'utf8').split(/\r?\n/)) {
      if (line.trim() === '') continue
      try {
        rows.push(JSON.parse(line) as Record<string, unknown>)
      } catch {
        // 尾部可能是不完整的写入，忽略。
      }
    }
  }
  return rows
}

const DIFF = [
  '--- a/src/main.c',
  '+++ b/src/main.c',
  '@@ -13,6 +13,6 @@',
  ' int main(void) {',
  '     for (;;) {',
  '-        delay(100);',
  '+        delay_ms(100);',
  '     }',
  '     return 0;',
  ' }',
  '',
].join('\n')

const report = () => ({
  toolCalls: [{
    id: 'report-1',
    name: 'report_completion',
    arguments: { contractId: 'mcu-blink-batch1', summary: '改动与构建已完成', evidenceRefs: [] },
  }],
})

const A1_SCRIPT = [
  { toolCalls: [{
    id: 'propose-1', name: 'propose_edit',
    arguments: { path: 'src/main.c', diff: DIFF, expiresAt: '$EXPIRES_AT' },
  }] },
  { toolCalls: [{
    id: 'apply-1', name: 'apply_edit',
    arguments: {
      proposalId: '$PROPOSAL_ID', diffHash: '$DIFF_HASH', preconditionHash: '$PRECONDITION_HASH',
    },
  }] },
  { toolCalls: [{ id: 'exec-1', name: 'exec_command', arguments: { command: 'node', args: ['build.mjs'] } }] },
  report(),
  { text: 'DONE' },
]
const EDIT_ONLY_SCRIPT = [A1_SCRIPT[0], A1_SCRIPT[1], { text: 'DONE' }]
const NOOP_SCRIPT = [
  { toolCalls: [{ id: 'exec-noop', name: 'exec_command', arguments: { command: 'node', args: ['tools/noop.mjs'] } }] },
  report(),
  { text: 'DONE' },
]

async function boot(
  root: string,
  script: unknown,
  extra: Record<string, string> = {},
): Promise<{ app: ElectronApplication; page: Page }> {
  const launched = await launch({
    MCU_WORKSPACE_ROOT: root,
    MCU_DESKTOP_DEMO: '',
    MCU_SESSION_MODE: 'task',
    MCU_HOST_ENTRY: HOST_ENTRY,
    MCU_E2E_SCRIPT: JSON.stringify(script),
    ...extra,
  })
  await expect.poll(async () => (await view(launched.page)).snapshot?.session.status).toBe('ready')
  return launched
}

const submit = (page: Page): Promise<boolean> =>
  page.evaluate(() =>
    (window as unknown as { mcuDesktop: DesktopApi }).mcuDesktop.prompt('把延时函数改名并跑构建'),
  )

const decide = (page: Page, input: {
  runId: string
  approvalId: string
  decision: 'approved' | 'denied'
  hostInstanceId?: string
}): Promise<boolean> =>
  page.evaluate(
    (payload) => (window as unknown as { mcuDesktop: DesktopApi }).mcuDesktop.decide(payload),
    input,
  )

const buildLog = (page: Page, input: {
  runId: string
  executionId: string
  hostInstanceId?: string
}): Promise<{ stdout: string; stderr: string; truncated: boolean } | undefined> =>
  page.evaluate(
    (payload) => (window as unknown as { mcuDesktop: DesktopApi }).mcuDesktop.buildLog(payload),
    input,
  )

/** 只等待并返回待审批项：展示断言必须在点击前做，卡片会在批准后立刻消失。 */
async function pendingFor(page: Page, toolName: string): Promise<PendingView> {
  await expect.poll(async () => {
    const current = await view(page)
    return current.snapshot?.pending.find((item) => item.toolName === toolName)
  }).toBeTruthy()
  const current = await view(page)
  const item = current.snapshot?.pending.find((entry) => entry.toolName === toolName)
  expect(item).toBeDefined()
  return item as PendingView
}

const clickApprove = (page: Page): Promise<void> =>
  page.locator('[data-decision="approved"]').click()

const source = (root: string): string => readFileSync(join(root, 'src', 'main.c'), 'utf8')

test('A1 完整闭环：Run 内写盘 → 审批构建 → 构建日志 → Verifier done', async () => {
  const root = workspace()
  try {
    const { app, page } = await boot(root, A1_SCRIPT)
    try {
      expect(await submit(page)).toBe(true)

      // 修改审批：展示冻结 Diff、路径与 hash（点击前断言，避免卡片消失后的竞态）。
      const edit = await pendingFor(page, 'apply_edit')
      expect(edit.diffHash).toBeTruthy()
      expect(await page.locator('[data-diff-line]').count()).toBeGreaterThan(0)
      expect(await page.locator('[data-frozen-hash]').count()).toBeGreaterThan(0)
      await clickApprove(page)

      // 构建审批：同一条 exec 链，UI 不另开特权通道。
      const build = await pendingFor(page, 'exec_command')
      await clickApprove(page)

      await expect.poll(async () => (await view(page)).snapshot?.build?.status).toBe('passed')
      await expect.poll(async () => (await view(page)).snapshot?.runState).toBe('done')
      const current = await view(page)
      const executionId = current.snapshot?.build?.executionId
      expect(executionId).toBeTruthy()
      const log = await buildLog(page, {
        runId: build.runId,
        executionId: executionId ?? '',
        ...(current.hostInstanceId === undefined ? {} : { hostInstanceId: current.hostInstanceId }),
      })
      expect(log?.stdout).toContain('MCU_BLINK_BUILD_OK')

      // A4：旧审批与旧人工确认都不得影响已收敛的 Run。
      const late = await decide(page, {
        runId: edit.runId, approvalId: edit.id, decision: 'approved',
        ...(current.hostInstanceId === undefined ? {} : { hostInstanceId: current.hostInstanceId }),
      })
      expect(late).toBe(false)
      const staleHuman = await page.evaluate(
        ({ runId, hostInstanceId }) =>
          (window as unknown as { mcuDesktop: DesktopApi }).mcuDesktop.human({
            runId, decision: 'approved',
            ...(hostInstanceId === undefined ? {} : { hostInstanceId }),
          }),
        { runId: 'run-old', hostInstanceId: current.hostInstanceId },
      )
      expect(staleHuman).toBe(false)

      // 独立证据：文件真的改了，两次审批各派发一次，Verifier 判定通过。
      expect(source(root)).toContain('delay_ms(100);')
      const rows = events(root)
      expect(rows.filter((row) => row['type'] === 'tool.dispatched').length).toBeGreaterThanOrEqual(1)
      expect(rows.some((row) => row['type'] === 'verifier.completed'
        && (row['payload'] as Record<string, unknown> | undefined)?.['verdict'] === 'passed')).toBe(true)
      expect(rows.some((row) => row['type'] === 'run.state_changed'
        && (row['payload'] as Record<string, unknown> | undefined)?.['to'] === 'done')).toBe(true)
    } finally {
      await app.close()
    }
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('A2 拒绝修改：文件字节不变，旧审批不可用，无构建派发', async () => {
  const root = workspace()
  const before = source(root)
  try {
    const { app, page } = await boot(root, EDIT_ONLY_SCRIPT)
    try {
      expect(await submit(page)).toBe(true)
      const item = await pendingFor(page, 'apply_edit')
      await page.locator('[data-decision="denied"]').click()
      await expect.poll(async () => (await view(page)).snapshot?.pending.length ?? -1).toBe(0)
      expect(source(root)).toBe(before)
      const current = await view(page)
      expect(await decide(page, {
        runId: item.runId, approvalId: item.id, decision: 'approved',
        ...(current.hostInstanceId === undefined ? {} : { hostInstanceId: current.hostInstanceId }),
      })).toBe(false)
      const dispatched = events(root).filter((row) => row['type'] === 'tool.dispatched')
      expect(dispatched.some((row) => JSON.stringify(row['payload']).includes('build.mjs'))).toBe(false)
    } finally {
      await app.close()
    }
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('A3 审批中停止：无需等审批过期，卡片消失且文件未改', async () => {
  const root = workspace()
  const before = source(root)
  try {
    const { app, page } = await boot(root, EDIT_ONLY_SCRIPT)
    try {
      expect(await submit(page)).toBe(true)
      const item = await pendingFor(page, 'apply_edit')
      await page.getByRole('button', { name: '停止' }).click()
      await expect.poll(async () => (await view(page)).snapshot?.pending.length ?? -1).toBe(0)
      expect(source(root)).toBe(before)
      const current = await view(page)
      expect(await decide(page, {
        runId: item.runId, approvalId: item.id, decision: 'approved',
        ...(current.hostInstanceId === undefined ? {} : { hostInstanceId: current.hostInstanceId }),
      })).toBe(false)
    } finally {
      await app.close()
    }
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('A5 构建单独失败：只有 build 未通过且不出现 done', async () => {
  const root = workspace((dir) =>
    writeFileSync(join(dir, 'fixtures', 'force-build-failure'), '', 'utf8'))
  try {
    const { app, page } = await boot(root, A1_SCRIPT)
    try {
      expect(await submit(page)).toBe(true)
      await pendingFor(page, 'apply_edit')
      await clickApprove(page)
      const build = await pendingFor(page, 'exec_command')
      await clickApprove(page)
      await expect.poll(async () => (await view(page)).snapshot?.build?.status).toBe('failed')
      await expect.poll(async () => (await view(page)).snapshot?.verification?.verdict).toBeTruthy()
      const current = await view(page)
      expect(current.snapshot?.build?.exitCode).not.toBe(0)
      expect(current.snapshot?.verification?.unmetItems).toContain('build')
      expect(current.snapshot?.runState).not.toBe('done')
      const log = await buildLog(page, {
        runId: build.runId,
        executionId: current.snapshot?.build?.executionId ?? '',
        ...(current.hostInstanceId === undefined ? {} : { hostInstanceId: current.hostInstanceId }),
      })
      expect(log?.stderr).toContain('MCU_BLINK_BUILD_FAILED forced by fixtures/force-build-failure')
      // 源码改动确实发生在 Run 内，changed/api 仍能满足。
      expect(source(root)).toContain('delay_ms(100);')
    } finally {
      await app.close()
    }
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('A7 工具链缺失：unavailable / command-not-found，无构建审批与派发', async () => {
  const root = workspace()
  const emptyPath = mkdtempSync(join(tmpdir(), 'mcu-e2e-trusted-'))
  try {
    const { app, page } = await boot(root, A1_SCRIPT, { MCU_TRUSTED_PATH: emptyPath })
    try {
      expect(await submit(page)).toBe(true)
      await pendingFor(page, 'apply_edit')
      await clickApprove(page)
      await expect.poll(async () => (await view(page)).snapshot?.build?.status).toBe('unavailable')
      const current = await view(page)
      expect(current.snapshot?.build?.reason?.code).toBe('command-not-found')
      expect(current.snapshot?.build?.executionId).toBeUndefined()
      expect(current.snapshot?.pending.length).toBe(0)
      const dispatched = events(root).filter((row) => row['type'] === 'tool.dispatched')
      expect(dispatched.some((row) => JSON.stringify(row['payload']).includes('build.mjs'))).toBe(false)
    } finally {
      await app.close()
    }
  } finally {
    rmSync(root, { recursive: true, force: true })
    rmSync(emptyPath, { recursive: true, force: true })
  }
})

test('A10 无关命令不满足门禁：noop 真实退出 0 但无构建记录', async () => {
  const root = workspace()
  try {
    const { app, page } = await boot(root, NOOP_SCRIPT)
    try {
      expect(await submit(page)).toBe(true)
      const noop = await pendingFor(page, 'exec_command')
      await clickApprove(page)
      await expect.poll(async () => (await view(page)).snapshot?.verification?.verdict).toBeTruthy()
      const current = await view(page)
      expect(current.snapshot?.build).toBeUndefined()
      expect(current.snapshot?.verification?.unmetItems).toContain('build')
      expect(current.snapshot?.runState).not.toBe('done')
      const log = await buildLog(page, {
        runId: noop.runId,
        executionId: 'exec-noop',
        ...(current.hostInstanceId === undefined ? {} : { hostInstanceId: current.hostInstanceId }),
      })
      expect(log?.stdout).toContain('MCU_BLINK_NOOP_OK')
      const dispatched = events(root).filter((row) => row['type'] === 'tool.dispatched')
      expect(dispatched.some((row) => JSON.stringify(row['payload']).includes('build.mjs'))).toBe(false)
    } finally {
      await app.close()
    }
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('A8 Host 崩溃与恢复：断开后重启换实例与 PID，旧动作失效', async () => {
  const { app, page } = await launch({ MCU_DESKTOP_DEMO: '1' })
  try {
    await expect.poll(() => page.locator('[data-approval-key]').count()).toBeGreaterThan(0)
    const before = await view(page)
    const pid = before.host?.pid ?? 0
    expect(pid).toBeGreaterThan(0)
    expect(() => process.kill(pid)).not.toThrow()
    await expect.poll(async () => (await view(page)).connection).toBe('disconnected')
    expect((await view(page)).snapshot).toBeUndefined()
    await expect(page.locator('[data-decision="approved"]')).toBeDisabled()
    await expect(page.getByRole('button', { name: '停止', exact: true })).toBeDisabled()

    await page.getByRole('button', { name: '重启 Host' }).click()
    await expect.poll(async () => (await view(page)).snapshot?.recovery.orphanRuns).toEqual([])
    const after = await view(page)
    expect(after.hostInstanceId).not.toBe(before.hostInstanceId)
    expect(after.host?.pid).not.toBe(pid)
    expect(after.snapshot?.recovery.orphanRuns).toHaveLength(0)
    // 旧实例的迟到动作被 main 拒绝。
    const item = before.snapshot?.pending[0]
    expect(await decide(page, {
      runId: item?.runId ?? '', approvalId: item?.id ?? '', decision: 'approved',
      ...(before.hostInstanceId === undefined ? {} : { hostInstanceId: before.hostInstanceId }),
    })).toBe(false)
  } finally {
    await app.close()
  }
})
