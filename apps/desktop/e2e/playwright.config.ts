import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { defineConfig } from '@playwright/test'

/**
 * 桌面 E2E 是独立门禁（`pnpm test:e2e`），不并入 `pnpm test`：
 * 它启动真实 Electron + utilityProcess Host，需要图形会话与已构建产物。
 * 每次用独立的临时输出目录，避免清理上一轮 trace/screenshot 时误触批量删除保护。
 */
export default defineConfig({
  testDir: '.',
  testMatch: '**/*.spec.ts',
  testIgnore: '**/packaged.spec.ts',
  timeout: 90_000,
  expect: { timeout: 20_000 },
  workers: 1,
  fullyParallel: false,
  reporter: [['list']],
  outputDir: join(tmpdir(), `mcu-playwright-${process.pid}`),
  use: { trace: 'retain-on-failure', screenshot: 'only-on-failure' },
})
