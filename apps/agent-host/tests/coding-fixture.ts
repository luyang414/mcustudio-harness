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
    async open(root: string, turns: readonly FakeTurn[] = [{ text: 'ok' }], options: { sessionId?: string; env?: NodeJS.ProcessEnv; vision?: boolean; reasoning?: boolean } = {}) {
      const fake = await createFakeModel(turns, options)
      models.push(fake)
      const config = { providerId: 'fake-provider', modelId: 'fake-model', api: 'anthropic-messages' } as const
      const service = createCodingService({ workspaceRoot: root, sessionId: options.sessionId ?? 'test-session', runId: 'test-run', model: config }, options.env ?? {}, {
        createModel: async () => ({ runtime: fake.runtime, model: fake.model, config, costKnown: true, dispose: () => undefined }),
      })
      services.push(service)
      return service
    },
  }
}
