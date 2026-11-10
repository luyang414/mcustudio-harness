import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import {
  createAgentSessionFromServices,
  createAgentSessionRuntime,
  createAgentSessionServices,
  SessionManager,
} from '@earendil-works/pi-coding-agent'
import type { CreateAgentSessionRuntimeFactory } from '@earendil-works/pi-coding-agent'
import { assert, report, step } from '../harness/assert.ts'
import { repoRoot } from '../harness/env.ts'
import { createCommandGoProvider } from '../harness/provider.ts'
import { Recorder } from '../harness/recorder.ts'
import { prepareAgentDir, runtimeRoot } from '../harness/session.ts'

const cwd = join(runtimeRoot, 'work-m0-06')
mkdirSync(cwd, { recursive: true })
const agentDir = prepareAgentDir('m0-06')
const recorder = new Recorder(join(repoRoot, 'poc/m0/m0-06/evidence/events.jsonl'))
const { runtime: modelRuntime, model } = await createCommandGoProvider()

const factory: CreateAgentSessionRuntimeFactory = async ({ cwd: sessionCwd, sessionManager, sessionStartEvent }) => {
  const services = await createAgentSessionServices({
    cwd: sessionCwd,
    agentDir,
    modelRuntime,
    resourceLoaderOptions: {
      noExtensions: true,
      noSkills: true,
      noPromptTemplates: true,
      noThemes: true,
      noContextFiles: true,
    },
  })
  return {
    ...(await createAgentSessionFromServices({
      services,
      sessionManager,
      sessionStartEvent,
      model,
      thinkingLevel: 'off',
      tools: ['read'],
    })),
    services,
    diagnostics: services.diagnostics,
  }
}

let oldEvents = 0
let newEvents = 0
let bindGeneration = 0

const runtime = await createAgentSessionRuntime(factory, {
  cwd,
  agentDir,
  sessionManager: SessionManager.inMemory(cwd),
})

function bindToCurrent(session: { subscribe: (fn: (event: { type: string }) => void) => () => void }, generation: number) {
  return session.subscribe((event) => {
    recorder.record(event.type, { generation })
    if (generation === bindGeneration) newEvents += 1
    else oldEvents += 1
  })
}

let unbind = bindToCurrent(runtime.session, bindGeneration)

try {
  await step('fork replaces session; rebinding restores event delivery', async () => {
    const previousSession = runtime.session
    let staleCount = 0
    const staleUnsub = previousSession.subscribe(() => {
      staleCount += 1
    })
    await runtime.session.prompt('Answer with one short sentence about boot sequences.')
    const userEntry = runtime.session.sessionManager
      .getEntries()
      .find((entry) => entry.type === 'message' && entry.message.role === 'user')
    assert(userEntry, 'no user entry to fork from')

    const beforeForkEvents = newEvents
    bindGeneration = 1
    const unsubscribeOld = unbind
    await runtime.fork(userEntry.id, { position: 'at' })
    unsubscribeOld()
    unbind = bindToCurrent(runtime.session, bindGeneration)
    const staleBaseline = staleCount

    const eventsAfterFork = newEvents - beforeForkEvents
    assert(eventsAfterFork <= 0, `old subscription leaked ${eventsAfterFork} events after fork`)

    await runtime.session.prompt('Continue with one short sentence.')
    const newSessionEvents = newEvents - beforeForkEvents
    assert(newSessionEvents >= 3, `rebound subscription received too few events: ${newSessionEvents}`)

    // 负向对照：仍挂在旧 AgentSession 上的订阅在 fork 后收不到任何事件
    assert(staleCount === staleBaseline, `stale subscription received ${staleCount - staleBaseline} events after fork`)
    staleUnsub()

    const seqs = recorder.events.map((event) => event.seq)
    for (let index = 1; index < seqs.length; index += 1) {
      assert(seqs[index] === seqs[index - 1] + 1, 'recorder seq gap detected')
    }
  })

  console.log(`events total=${recorder.events.length} old=${oldEvents} new=${newEvents}`)
  report(true)
} catch (error) {
  console.error(error)
  report(false)
} finally {
  unbind()
  await runtime.dispose()
}
