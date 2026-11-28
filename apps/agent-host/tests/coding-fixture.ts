import { createModelBinding, defaultEffortOf, thinkingLevelsOf } from '@agent-desktop/runtime-pi'
import { createHash } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach } from 'vitest'
import { createCodingService } from '../src/coding-service.ts'
import type { CodingServiceDeps } from '../src/coding-service.ts'
import type { KnowledgeRuntimeDeps } from '../src/knowledge/index.ts'
import { createFakeModel, type FakeModelHandle, type FakeTurn } from '../../../packages/runtime-pi/tests/fake-provider.ts'

export function codingFixture() {
  const roots: string[] = []
  const models: FakeModelHandle[] = []
  const services: ReturnType<typeof createCodingService>[] = []
  const preferencesByRoot = new Map<string, string>()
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
    async open(root: string, turns: readonly FakeTurn[] = [{ text: 'ok' }], options: { sessionId?: string; env?: NodeJS.ProcessEnv; vision?: boolean; reasoning?: boolean; contextWindow?: number; model?: 'injected' | null; realModelBinding?: boolean; projectResources?: readonly string[]; requests?: unknown[]; knowledge?: KnowledgeRuntimeDeps; noPreferenceDir?: boolean; failProvider?: string; baseline?: CodingServiceDeps['baseline']; beforeMarkAttempted?: CodingServiceDeps['beforeMarkAttempted'] } = {}) {
      const fake = await createFakeModel(turns, options)
      models.push(fake)
      const injected = options.model !== null
      const config = { providerId: 'fake-provider', modelId: 'fake-model', api: 'anthropic-messages' } as const
      const dependencies = options.realModelBinding
        ? { createModel: (modelConfig: Parameters<typeof createModelBinding>[0]) => createModelBinding(modelConfig,
          options.env?.MCU_PI_AGENT_DIR === undefined ? {} : { agentDir: options.env.MCU_PI_AGENT_DIR }) }
        : { createModel: async (modelConfig: Parameters<typeof createModelBinding>[0]) => {
          if (modelConfig.providerId === options.failProvider) throw new Error('provider binding unavailable')
          const thinkingLevels = thinkingLevelsOf(fake.model)
          return { runtime: fake.runtime, model: fake.model, config, costKnown: true, thinkingLevels,
            ...(defaultEffortOf(thinkingLevels) === undefined ? {} : { defaultEffort: defaultEffortOf(thinkingLevels)! }), dispose: () => undefined }
        } }
      const grants = (options.projectResources ?? []).map(path => ({ path, sha256: createHash('sha256').update(readFileSync(join(root, path))).digest('hex') }))
      // 权限/信任授权必须在工作区外；同一工作区重开复用同一用户目录，模拟 Main 的 userData。
      let preferences = options.env?.MCU_PREFERENCE_DIR
      if (preferences === undefined) {
        preferences = preferencesByRoot.get(root)
        if (preferences === undefined) {
          preferences = mkdtempSync(join(tmpdir(), 'agent-prefs-'))
          preferencesByRoot.set(root, preferences)
          roots.push(preferences)
        }
      }
      // 缺省模拟 Main 注入 userData；`noPreferenceDir` 用于验证无用户级目录时的失败关闭。
      // 单测显式把状态根放在临时工程内，避免派生真实用户 home。
      const stateRootEnv = options.env?.MCU_STATE_ROOT === undefined ? { MCU_STATE_ROOT: join(root, '.mcu-desktop') } : {}
      const env = options.noPreferenceDir === true
        ? { ...options.env, ...stateRootEnv }
        : { ...options.env, ...stateRootEnv, MCU_PREFERENCE_DIR: preferences }
      const service = createCodingService({ workspaceRoot: root, sessionId: options.sessionId ?? 'test-session', runId: 'test-run', ...(injected ? { model: config } : {}) }, env, {
        ...dependencies, ...(options.projectResources === undefined ? {} : { projectResourceGrants: () => grants }),
        ...(options.knowledge === undefined ? {} : { knowledge: options.knowledge }),
        ...(options.baseline === undefined ? {} : { baseline: options.baseline }),
        ...(options.beforeMarkAttempted === undefined ? {} : { beforeMarkAttempted: options.beforeMarkAttempted }),
      })
      services.push(service)
      return service
    },
  }
}
