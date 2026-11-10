import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vitest/config'

const here = dirname(fileURLToPath(import.meta.url))

/** 测试直接跑 packages 源码，不依赖先执行 tsc -b。 */
const workspaceAliases = [
  'domain',
  'runtime-pi',
  'verifier',
  'event-store',
  'proposal-store',
  'tool-registry',
  'policy-engine',
  'approval-service',
  'sandbox',
  'agent-host',
  'sandbox',
  'agent-host',
].map((name) => ({
  find: `@agent-desktop/${name}`,
  replacement: join(here, 'packages', name, 'src/index.ts'),
}))

export default defineConfig({
  resolve: { alias: workspaceAliases },
  test: {
    include: ['tests/**/*.test.ts', 'packages/*/tests/**/*.test.ts'],
    passWithNoTests: false,
    coverage: {
      provider: 'v8',
      include: ['packages/*/src/**/*.ts'],
      exclude: ['**/index.ts', '**/types.ts'],
      reporter: ['text-summary'],
      thresholds: { lines: 75, functions: 75, statements: 75, branches: 65 },
    },
  },
})
