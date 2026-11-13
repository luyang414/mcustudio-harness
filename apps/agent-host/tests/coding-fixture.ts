import { createModelBinding, defaultEffortOf, thinkingLevelsOf } from '@agent-desktop/runtime-pi'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach } from 'vitest'
import { createCodingService } from '../src/coding-service.ts'
import { createFakeModel, type FakeModelHandle, type FakeTurn } from '../../../packages/runtime-pi/tests/fake-provider.ts'

export function codingFixture() {
  const roots: string[] = []
  const models: FakeModelHandle[] = []
  const services: ReturnType<typeof createCodingService>[] = []
  afterEach(async () => {
    try {
      for (const service of services.splice(0)) await service.dispose()
    } finally {
      for (const model of models.splice(0)) model.dispose()
      for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
    }
  })
  return {
    temp() {
      const root = mkdtempSync(join(tmpdir(), 'agent-coding-test-'))
      roots.push(root)
      return root
    },
    async open(root: string, turns: readonly FakeTurn[] = [{ text: 'ok' }], options: { sessionId?: string; env?: NodeJS.ProcessEnv; vision?: boolean; reasoning?: boolean; contextWindow?: number; model?: 'injected' | null; realModelBinding?: boolean } = {}) {
      const fake = await createFakeModel(turns, options)
      models.push(fake)
      const injected = options.model !== null
      const config = { providerId: 'fake-provider', modelId: 'fake-model', api: 'anthropic-messages' } as const
      const dependencies = options.realModelBinding
        ? { createModel: (modelConfig: Parameters<typeof createModelBinding>[0]) => createModelBinding(modelConfig,
          options.env?.MCU_PI_AGENT_DIR === undefined ? {} : { agentDir: options.env.MCU_PI_AGENT_DIR }) }
        : { createModel: async () => {
          const thinkingLevels = thinkingLevelsOf(fake.model)
          return { runtime: fake.runtime, model: fake.model, config, costKnown: true, thinkingLevels,
            ...(defaultEffortOf(thinkingLevels) === undefined ? {} : { defaultEffort: defaultEffortOf(thinkingLevels)! }), dispose: () => undefined }
        } }
      const service = createCodingService({ workspaceRoot: root, sessionId: options.sessionId ?? 'test-session', runId: 'test-run', ...(injected ? { model: config } : {}) }, options.env ?? {}, dependencies)
      services.push(service)
      return service
    },
  }
}
