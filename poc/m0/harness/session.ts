import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  createAgentSession,
  DefaultResourceLoader,
  SessionManager,
  SettingsManager,
} from '@earendil-works/pi-coding-agent'
import type { InlineExtension, Model, ModelRuntime, ToolDefinition } from '@earendil-works/pi-coding-agent'
import { repoRoot } from './env.ts'
import type { Recorder } from './recorder.ts'

export type PocSession = Awaited<ReturnType<typeof createAgentSession>>['session']

export interface OpenSessionSpec {
  runtime: ModelRuntime
  model: Model<string>
  cwd: string
  recorder: Recorder
  settings?: Record<string, unknown>
  systemPrompt?: string
  customTools?: ToolDefinition[]
  extensions?: InlineExtension[]
  tools?: string[]
  noTools?: 'all' | 'builtin'
  agentDirName?: string
}

export const runtimeRoot = join(repoRoot, 'poc/m0/.runtime')

/** 建立隔离的 agentDir（settings 写入此处，不污染 ~/.pi）。 */
export function prepareAgentDir(name: string, settings: Record<string, unknown> = {}): string {
  const dir = join(runtimeRoot, name)
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'settings.json'), `${JSON.stringify(settings, null, 2)}\n`, 'utf8')
  return dir
}

export async function openSession(spec: OpenSessionSpec): Promise<PocSession> {
  const agentDir = prepareAgentDir(spec.agentDirName ?? 'default', spec.settings)
  const settingsManager = SettingsManager.create(spec.cwd, agentDir)
  const loader = new DefaultResourceLoader({
    cwd: spec.cwd,
    agentDir,
    settingsManager,
    noExtensions: true,
    noSkills: true,
    noPromptTemplates: true,
    noThemes: true,
    noContextFiles: true,
    extensionFactories: spec.extensions ?? [],
    ...(spec.systemPrompt ? { systemPrompt: spec.systemPrompt } : {}),
  })
  await loader.reload()

  const { session } = await createAgentSession({
    cwd: spec.cwd,
    agentDir,
    modelRuntime: spec.runtime,
    model: spec.model,
    thinkingLevel: 'off',
    ...(spec.tools ? { tools: spec.tools } : {}),
    ...(spec.noTools ? { noTools: spec.noTools } : {}),
    customTools: spec.customTools ?? [],
    resourceLoader: loader,
    settingsManager,
    sessionManager: SessionManager.inMemory(spec.cwd),
  })

  session.subscribe((event) => spec.recorder.record(event.type, event))
  return session
}
