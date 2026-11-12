import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { defineConfig } from '@playwright/test'

/** 生产产物冒烟是独立门禁：只跑 packaged.spec.ts，要求 win-unpacked 已构建。 */
export default defineConfig({
  testDir: '.',
  testMatch: '**/packaged.spec.ts',
  timeout: 90_000,
  expect: { timeout: 20_000 },
  workers: 1,
  reporter: [['list']],
  outputDir: join(tmpdir(), `mcu-playwright-packaged-${process.pid}`),
  use: { trace: 'retain-on-failure', screenshot: 'only-on-failure' },
})
