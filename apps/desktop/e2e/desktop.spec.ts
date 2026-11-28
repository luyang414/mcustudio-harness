import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { expect, test } from '@playwright/test'
import { _electron as electron, type ElectronApplication, type Page } from 'playwright'

const here = dirname(fileURLToPath(import.meta.url))
const repoRoot = resolve(here, '../../..')

interface PendingView {
  readonly id: string
  readonly runId: string
}
interface View {
  readonly connection: string
  readonly hostInstanceId?: string
  readonly snapshot?: {
    readonly session: { readonly status: string; readonly error?: string }
    readonly pending: readonly PendingView[]
  }
}
interface DesktopApi {
  getView(): Promise<View>
  decide(input: {
    runId: string
    approvalId: string
    decision: 'approved' | 'denied'
    hostInstanceId?: string
  }): Promise<boolean>
  prompt(text: string): Promise<boolean>
}

/** page.evaluate 的函数会被序列化，不能引用模块作用域的 helper，类型断言必须内联。 */
function baseEnv(extra: Record<string, string>): Record<string, string> {
  // 宿主可能继承 ELECTRON_RUN_AS_NODE：它会让 electron.exe 退化成 Node 模式，
  // 拒接 Playwright 传入的 --remote-debugging-port。
  const inherited = Object.fromEntries(
    Object.entries(process.env).filter(
      (entry): entry is [string, string] => entry[1] !== undefined && entry[0] !== 'ELECTRON_RUN_AS_NODE' && entry[0] !== 'MCUSTUDIO_HOME' && entry[0] !== 'MCU_ELECTRON_PROFILE',
    ),
  )
  return { ...inherited, MCU_DESKTOP_E2E: '1', ...extra }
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
  page.evaluate(() =>
    (window as unknown as { mcuDesktop: DesktopApi }).mcuDesktop.getView(),
  )

test('A1 前置：真实窗口渲染审批卡与冻结差异，视图来自独立 Host', async () => {
  const { app, page } = await launch({ MCU_DESKTOP_DEMO: '1' })
  try {
    await expect.poll(() => page.locator('[data-approval-key]').count()).toBeGreaterThan(0)
    const current = await view(page)
    expect(current.connection).toBe('connected')
    expect(current.hostInstanceId).toBeTruthy()
    expect(current.snapshot?.pending[0]?.runId).toBe('demo-run')

    const card = page.locator('[data-approval-key]')
    await expect(card).toHaveAttribute('data-run-id', 'demo-run')
    expect(await page.locator('[data-diff-line]').count()).toBe(7)
    expect(await page.locator('[data-decision]').count()).toBe(2)
    expect(await page.locator('[data-approval-warning-trigger]').count()).toBe(1)
  } finally {
    await app.close()
  }
})

test('A2/A4 前置：UI 批准走真实 IPC，卡片消失且旧审批迟到动作无效', async () => {
  const { app, page } = await launch({ MCU_DESKTOP_DEMO: '1' })
  try {
    await expect.poll(() => page.locator('[data-approval-key]').count()).toBeGreaterThan(0)
    const before = await view(page)
    const item = before.snapshot?.pending[0]
    expect(item).toBeDefined()

    await page.locator('[data-decision="approved"]').click()
    await expect.poll(async () => (await view(page)).snapshot?.pending.length ?? -1).toBe(0)
    await expect(page.locator('[data-approval-key]')).toHaveCount(0)

    const late = await page.evaluate(
      ({ runId, approvalId, hostInstanceId }) =>
        (window as unknown as { mcuDesktop: DesktopApi }).mcuDesktop.decide({
          runId, approvalId, decision: 'approved', hostInstanceId,
        }),
      { runId: item?.runId ?? '', approvalId: item?.id ?? '', hostInstanceId: before.hostInstanceId },
    )
    expect(late).toBe(false)
  } finally {
    await app.close()
  }
})

test('CSP：内联脚本不执行、renderer 直连网络被拒绝', async () => {
  const { app, page } = await launch({ MCU_DESKTOP_DEMO: '1' })
  try {
    await expect.poll(() => page.locator('[data-approval-key]').count()).toBeGreaterThan(0)
    const result = await page.evaluate(() => {
      const inline = document.createElement('script')
      inline.textContent = 'window.__CSP_INLINE__ = 1'
      document.body.appendChild(inline)
      const flag = (window as unknown as { __CSP_INLINE__?: number }).__CSP_INLINE__
      return {
        inline: flag,
        csp: document.querySelector('meta[http-equiv="Content-Security-Policy"]')?.getAttribute('content') ?? '',
      }
    })
    expect(result.inline).toBeUndefined()
    expect(result.csp).toContain("default-src 'none'")
    expect(result.csp).toContain("connect-src 'none'")
    const network = await page.evaluate(async () => {
      try {
        await fetch('https://example.invalid/mcu-desktop-csp')
        return 'allowed'
      } catch {
        return 'blocked'
      }
    })
    expect(network).toBe('blocked')
  } finally {
    await app.close()
  }
})

test('A9：契约缺失的工作区显示可操作错误且不能提交任务', async () => {
  const root = mkdtempSync(join(tmpdir(), 'mcu-e2e-ws-'))
  try {
    const { app, page } = await launch({ MCU_WORKSPACE_ROOT: root, MCU_DESKTOP_DEMO: '', MCU_SESSION_MODE: 'task' })
    try {
      await expect.poll(async () => (await view(page)).snapshot?.session.status).toBe('failed')
      const current = await view(page)
      expect(current.snapshot?.session.error).toContain('missing or unreadable')
      expect(current.snapshot?.pending).toHaveLength(0)
      const accepted = await page.evaluate(
        () => (window as unknown as { mcuDesktop: DesktopApi }).mcuDesktop.prompt('不该被受理'),
      )
      expect(accepted).toBe(false)
      await expect(page.locator('textarea')).toBeDisabled()
    } finally {
      await app.close()
    }
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('DSH-B1-03：作用域内 Enter 批准 / Esc 拒绝，重复按键与输入法组合不误批', async () => {
  const pendingCount = async (page: Page): Promise<number> =>
    (await view(page)).snapshot?.pending.length ?? -1

  // 拒绝路径 + 守卫：聚焦审批详情后重复按键 / IME 组合都不得派发决策。
  const first = await launch({ MCU_DESKTOP_DEMO: '1' })
  try {
    await expect.poll(() => first.page.locator('[data-approval-key]').count()).toBeGreaterThan(0)
    await first.page.locator('[data-approval-body]').focus()
    await first.page.evaluate(() => {
      const body = document.querySelector('[data-approval-body]')
      body?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', repeat: true, bubbles: true }))
    })
    await expect.poll(() => pendingCount(first.page)).toBe(1)
    await first.page.evaluate(() => {
      const body = document.querySelector('[data-approval-body]')
      body?.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }))
      body?.dispatchEvent(new KeyboardEvent('keydown', {
        key: 'Enter', isComposing: true, keyCode: 229, bubbles: true,
      }))
      body?.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true }))
      body?.dispatchEvent(new KeyboardEvent('keyup', { key: 'Enter', bubbles: true }))
    })
    await expect.poll(() => pendingCount(first.page)).toBe(1)
    await first.page.keyboard.press('Escape')
    await expect.poll(() => pendingCount(first.page)).toBe(0)
    await expect(first.page.locator('[data-approval-key]')).toHaveCount(0)
  } finally {
    await first.app.close()
  }

  // 批准路径：Enter 在审批详情作用域内只批准一次。
  const second = await launch({ MCU_DESKTOP_DEMO: '1' })
  try {
    await expect.poll(() => second.page.locator('[data-approval-key]').count()).toBeGreaterThan(0)
    await second.page.locator('[data-approval-body]').focus()
    await second.page.keyboard.press('Enter')
    await expect.poll(() => pendingCount(second.page)).toBe(0)
    await expect(second.page.locator('[data-approval-key]')).toHaveCount(0)
  } finally {
    await second.app.close()
  }
})

test('DSH-B1-03：风险提示展开时 Esc 只关提示，审批卡仍在等待', async () => {
  const { app, page } = await launch({ MCU_DESKTOP_DEMO: '1' })
  try {
    await expect.poll(() => page.locator('[data-approval-key]').count()).toBeGreaterThan(0)
    await page.locator('[data-approval-warning-trigger]').click()
    await expect(page.locator('[data-approval-warning-panel]')).toHaveCount(1)
    await page.keyboard.press('Escape')
    await expect(page.locator('[data-approval-warning-panel]')).toHaveCount(0)
    await expect(page.locator('[data-approval-key]')).toHaveCount(1)
    await expect.poll(async () => (await view(page)).snapshot?.pending.length ?? -1).toBe(1)
  } finally {
    await app.close()
  }
})
