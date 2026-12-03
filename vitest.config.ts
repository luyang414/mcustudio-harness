import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vitest/config'

const here = dirname(fileURLToPath(import.meta.url))

/** 测试直接跑 packages 源码，不依赖先执行 tsc -b。 */
const workspaceAliases = [
  'runtime-contracts',
  'desktop-protocol',
  'runtime-pi',
  'verifier',
  'event-store',
  'proposal-store',
  'tool-registry',
  'policy-engine',
  'approval-service',
  'sandbox',
  'agent-host',
  'context-engine',
  'mcp-client',
].map((name) => ({
  find: `@agent-desktop/${name}`,
  replacement: join(here, 'packages', name, 'src/index.ts'),
}))

export default defineConfig({
  resolve: {
    alias: [
      { find: '@agent-desktop/agent-host/workspace-path', replacement: join(here, 'packages/agent-host/src/workspace-path.ts') },
      { find: '@agent-desktop/agent-host/workspace-identity', replacement: join(here, 'packages/agent-host/src/workspace-identity.ts') },
      { find: '@agent-desktop/agent-host/path-safety', replacement: join(here, 'packages/agent-host/src/path-safety.ts') },
      { find: '@agent-desktop/desktop-host/knowledge', replacement: join(here, 'apps/agent-host/src/knowledge/index.ts') },
      { find: '@agent-desktop/desktop-host/project-hooks', replacement: join(here, 'apps/agent-host/src/project-hooks.ts') },
      ...workspaceAliases,
    ],
  },
  // renderer components use the automatic JSX runtime (same as vite.config.ts).
  esbuild: { jsx: 'automatic' },
  test: {
    include: [
      'tests/**/*.test.ts',
      'packages/*/tests/**/*.test.ts',
      'apps/*/tests/**/*.test.ts',
      'apps/*/renderer/src/**/*.test.ts',
      'apps/*/renderer/tests/**/*.test.{ts,tsx}',
    ],
    environment: 'node',
    passWithNoTests: false,
    // 真实 Pi 会话/受限子进程测试在 16 核并发下会触发 worker 启动超时；限制并发并放宽单测超时。
    maxWorkers: 6,
    testTimeout: 30_000,
    coverage: {
      provider: 'v8',
      include: ['packages/*/src/**/*.ts'],
      exclude: ['**/index.ts', '**/types.ts'],
      reporter: ['text-summary'],
      thresholds: { lines: 75, functions: 75, statements: 75, branches: 65 },
    },
  },
})
