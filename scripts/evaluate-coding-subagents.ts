#!/usr/bin/env tsx
/** Explicitly invoked live evaluation. Never starts a desktop, executes project commands, or stores credentials. */
import { createHash } from 'node:crypto'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { execFileSync } from 'node:child_process'
import { opencodeGoModel, opencodeGoPreferences } from '../packages/desktop-protocol/src/opencode-go.ts'
import { createModelBinding, type ModelBinding, type ModelProviderConfig } from '../packages/runtime-pi/src/index.ts'
import { createCodingService, type CodingServiceDeps } from '../apps/agent-host/src/coding-service.ts'
import { sessionFileFor } from '../apps/agent-host/src/coding-session-catalog.ts'
import { evaluationFiles, evaluationTasks, roleProbeTasks, type EvaluationTask } from './lib/subagent-evaluation-fixture.ts'
import { evaluationSchedule, object, summarizeDelegation } from './lib/subagent-evaluation.ts'
import { analyzeTrajectory } from './analyze-coding-trajectory.ts'

export const fixtureHash = createHash('sha256').update(JSON.stringify({ files: evaluationFiles, tasks: evaluationTasks, roleProbes: roleProbeTasks })).digest('hex')

function messagesAt(path: string): Record<string, unknown>[] {
  return readFileSync(path, 'utf8').split(/\r?\n/u).filter(Boolean).flatMap(line => {
    const row = object(JSON.parse(line))
    return row['type'] === 'message' ? [object(row['message'])] : []
  })
}

function textOf(message: Record<string, unknown>): string {
  return (Array.isArray(message['content']) ? message['content'] : []).flatMap(block => {
    const item = object(block)
    return item['type'] === 'text' && typeof item['text'] === 'string' ? [item['text']] : []
  }).join('\n')
}

/** Deterministic child transport failure; the parent still uses the selected live provider. */
function injectChildFailure(binding: ModelBinding): ModelBinding {
  const runtime = new Proxy(binding.runtime, {
    get(target, property) {
      if (property === 'streamSimple') return async (...args: unknown[]) => {
        const messages = object(args[1])['messages']
        const systems = (Array.isArray(messages) ? messages : []).map(object).filter(message => message['role'] === 'system')
        if (systems.some(message => JSON.stringify(message).includes('You are a read-only child agent.'))) throw new Error('Injected child provider failure')
        return Reflect.apply(target.streamSimple, target, args)
      }
      const value = Reflect.get(target, property, target)
      return typeof value === 'function' ? value.bind(target) : value
    },
  })
  return { ...binding, runtime }
}

export async function runEvaluationCase(options: {
  outputDir: string; task: EvaluationTask; repetition: number; variant: 'baseline' | 'candidate'
  model: ModelProviderConfig; modelPreferences?: unknown; createModel?: CodingServiceDeps['createModel']; timeoutMs?: number; agentDir?: string
}) {
  const id = `${options.task.id}-${options.repetition}-${options.variant}`
  const directory = join(options.outputDir, id)
  mkdirSync(directory) // Refuse reuse: each run starts with fresh state and no transcript.
  const workspaceRoot = join(directory, 'project')
  for (const [path, content] of Object.entries(evaluationFiles)) {
    const destination = join(workspaceRoot, path)
    mkdirSync(dirname(destination), { recursive: true })
    writeFileSync(destination, content, 'utf8')
  }
  // Preferences and template discovery are isolated from the actual user's settings.
  const isolatedAgentDir = join(directory, 'empty-global-agent')
  mkdirSync(isolatedAgentDir)
  const preferenceDir = join(directory, 'preferences')
  mkdirSync(preferenceDir)
  writeFileSync(join(preferenceDir, 'preferences.json'), `${JSON.stringify(options.modelPreferences ?? opencodeGoPreferences(), null, 2)}\n`, 'utf8')
  const sessionId = 'evaluation'
  const stateRoot = join(directory, 'state')
  const env: NodeJS.ProcessEnv = {
    ...process.env, MCU_CODING_SUBAGENTS: options.variant === 'candidate' ? '1' : '0',
    MCU_CODING_SUBAGENTS_MAX_CONCURRENT: '2', MCU_SANDBOX_MODE: 'read-only',
    MCU_STATE_ROOT: stateRoot,
    MCU_PI_AGENT_DIR: isolatedAgentDir, MCU_PREFERENCE_DIR: preferenceDir,
  }
  delete env.COMMAND_GO_API_KEY
  const service = createCodingService({ workspaceRoot, sessionId, runId: id, model: options.model }, env, {
    createModel: async config => {
      const binding = await (options.createModel ?? (config => createModelBinding(config, options.agentDir === undefined ? {} : { agentDir: options.agentDir })))(config)
      return options.task.injectChildError ? injectChildFailure(binding) : binding
    },
    projectResourceGrants: () => [],
  })
  let timedOut = false
  let accepted = false
  let failed = false
  let startedAt = 0
  let wallMs = 0
  let timer: ReturnType<typeof setTimeout> | undefined
  let cancellationTimer: ReturnType<typeof setTimeout> | undefined
  let requestedCancellation = false
  const unsubscribe = service.subscribe(snapshot => {
    if (options.task.cancelAfterChildMs === undefined || cancellationTimer !== undefined) return
    const running = snapshot.coding?.journal?.records.some(row => row.event.type === 'tool/call'
      && object(row.event.data['subagent'])['status'] === 'running')
    if (running) cancellationTimer = setTimeout(() => { requestedCancellation = true; void service.abort() }, options.task.cancelAfterChildMs)
  })
  try {
    await service.start()
    startedAt = performance.now()
    timer = setTimeout(() => { timedOut = true; void service.abort() }, options.timeoutMs ?? 120_000)
    accepted = await service.prompt(options.task.question)
    wallMs = performance.now() - startedAt
  } catch {
    // Provider exception strings may contain request details. Keep only a failure flag in public summaries.
    failed = true
    wallMs = startedAt === 0 ? 0 : performance.now() - startedAt
  } finally {
    if (timer !== undefined) clearTimeout(timer)
    if (cancellationTimer !== undefined) clearTimeout(cancellationTimer)
    unsubscribe()
    await service.dispose()
  }
  let messages: Record<string, unknown>[] = []
  try { messages = messagesAt(sessionFileFor(join(stateRoot, 'agent'), sessionId)) } catch { failed = true }
  const assistant = messages.filter(message => message['role'] === 'assistant')
  const final = assistant.at(-1) ?? {}
  const report = textOf(final)
  const childReports = messages.filter(message => message['role'] === 'toolResult' && message['toolName'] === 'Agent').map(message => ({
    callId: message['toolCallId'], details: message['details'], report: textOf(message), isError: message['isError'] === true,
  }))
  const parentCalls = assistant.flatMap(message => Array.isArray(message['content']) ? message['content'].map(object).filter(block => block['type'] === 'toolCall') : [])
  const accounting = summarizeDelegation(messages, options.model.price !== undefined)
  const trajectory = analyzeTrajectory({ format: 'pi', input: sessionFileFor(join(stateRoot, 'agent'), sessionId),
    events: join(stateRoot, 'events', sessionId, 'events.jsonl') })
  if (trajectory.counts.attemptEvidence === 'event') {
    accounting.parent.modelAttempts = trajectory.counts.modelAttempts
    accounting.combined.modelAttempts = accounting.parent.modelAttempts + accounting.children.modelAttempts
    if (accounting.parent.modelAttempts !== assistant.length) {
      accounting.parent.complete = false
      accounting.combined.complete = false
      delete accounting.parent.totalTokens
      delete accounting.combined.totalTokens
      delete accounting.parent.costUsd
      delete accounting.combined.costUsd
    }
  }
  const sourceUnchanged = Object.entries(evaluationFiles).every(([path, content]) => readFileSync(join(workspaceRoot, path), 'utf8') === content)
  const result = {
    schema: 1, id, task: options.task.id, group: options.task.group, repetition: options.repetition, variant: options.variant,
    fixtureHash, conditions: {
      provider: options.model.providerId, model: options.model.modelId, api: options.model.api,
      baseUrl: options.model.baseUrl, maxTokens: options.model.maxTokens, contextWindow: options.model.contextWindow,
      reasoningEffort: options.model.reasoningEffort ?? 'off', permission: 'read-only', resources: 'synthetic-only',
      initialSession: 'fresh', cache: 'provider-managed-uncontrolled', concurrency: 2,
    },
    completed: accepted && !timedOut && !failed && final['stopReason'] === 'stop', stopReason: final['stopReason'], timedOut, failed, wallMs,
    requestedCancellation, injectedChildError: options.task.injectChildError === true,
    ...(options.task.cancelAfterChildMs === undefined ? {} : { cancellationObserved: requestedCancellation && accounting.statuses['aborted'] === 1 && accounting.unsettledDelegations === 0 }),
    ...(options.task.injectChildError ? { childErrorObserved: accounting.statuses['error'] === 1 && accounting.unsettledDelegations === 0 } : {}),
    accounting, parentToolDistribution: Object.fromEntries([...new Set(parentCalls.map(call => String(call['name'])))].map(name => [name, parentCalls.filter(call => call['name'] === name).length])),
    parentErrorResponses: assistant.filter(message => message['stopReason'] === 'error').length,
    parentAttempts: trajectory.counts, parentLatency: trajectory.latency,
    sourceUnchanged, qualityGate: 'not-evaluated' as const,
    factChecks: options.task.checks.map(check => ({ label: check.label, matched: new RegExp(check.pattern, 'iu').test(report) })),
    report, childReports,
  }
  writeFileSync(join(directory, 'result.json'), `${JSON.stringify(result, null, 2)}\n`, 'utf8')
  return result
}

let stage = 'arguments'
async function main(): Promise<void> {
  const args = new Map<string, string>()
  for (let index = 2; index < process.argv.length; index += 2) {
    const key = process.argv[index]
    const value = process.argv[index + 1]
    if (key === undefined || value === undefined || !['--output', '--repetitions', '--tasks', '--agent-dir', '--provider', '--mode'].includes(key)) throw new Error('use --output/--repetitions/--tasks/--agent-dir/--provider/--mode value pairs')
    args.set(key, value)
  }
  const mode = args.get('--mode') ?? 'compare'
  if (mode !== 'compare' && mode !== 'roles') throw new Error('mode must be compare or roles')
  const catalog = mode === 'roles' ? roleProbeTasks : evaluationTasks
  const selected = args.has('--tasks') ? catalog.filter(task => args.get('--tasks')!.split(',').includes(task.id)) : catalog
  if (selected.length === 0 || (args.has('--tasks') && selected.length !== new Set(args.get('--tasks')!.split(',')).size)) throw new Error('unknown task; use identifiers from evaluationTasks')
  const repetitions = Number(args.get('--repetitions') ?? (mode === 'roles' ? 1 : 3))
  const schedule = evaluationSchedule(selected.map(task => task.id), repetitions).filter(entry => mode !== 'roles' || entry.variant === 'candidate')
  stage = 'output-directory'
  const outputDir = resolve(args.get('--output') ?? join('.mcu-desktop', 'evaluations', `subagents-${Date.now()}`))
  mkdirSync(outputDir, { recursive: true })
  const model: ModelProviderConfig = {
    providerId: args.get('--provider') ?? opencodeGoModel.providerId,
    modelId: opencodeGoModel.modelId,
    api: opencodeGoModel.api,
    baseUrl: opencodeGoModel.baseUrl,
    displayName: opencodeGoModel.displayName,
    contextWindow: opencodeGoModel.contextWindow,
    maxTokens: 4096,
    reasoning: true,
    thinkingLevels: { ...opencodeGoModel.reasoningLevels },
    reasoningEffort: opencodeGoModel.reasoningEffort,
  }
  const agentDir = args.get('--agent-dir')
  stage = 'model-binding'
  const binding = await createModelBinding(model, agentDir === undefined ? {} : { agentDir })
  if (!(await binding.runtime.listCredentials()).some(row => row.providerId === model.providerId)) throw new Error('selected provider has no stored credential in ~/.pi/agent/auth.json')
  binding.dispose()
  stage = 'manifest'
  const git = (args: string[]) => execFileSync('git', args, { encoding: 'utf8', windowsHide: true }).trim()
  const sourceHashes = Object.fromEntries(git(['ls-files', '-co', '--exclude-standard']).split(/\r?\n/u)
    .filter(path => /^(?:packages|apps|scripts)\//u.test(path) && /\.(?:ts|tsx|mjs|json)$/u.test(path))
    .map(path => [path, createHash('sha256').update(readFileSync(path)).digest('hex')]))
  writeFileSync(join(outputDir, 'manifest.json'), JSON.stringify({ fixtureHash, schedule, build: {
    head: git(['rev-parse', 'HEAD']), trackedDiffHash: createHash('sha256').update(git(['diff', 'HEAD', '--', '.'])).digest('hex'),
    sourceHashes,
  }, qualityGate: 'not-evaluated', scope: 'synthetic headless Host; no desktop acceptance' }, null, 2))
  let consecutiveFailures = 0
  for (const entry of schedule) {
    stage = entry.task
    const result = await runEvaluationCase({ outputDir, ...entry, task: selected.find(task => task.id === entry.task)!, model,
      ...(agentDir === undefined ? {} : { agentDir }) })
    process.stdout.write(`${result.id}: completed=${result.completed} children=${result.accounting.delegations} ms=${Math.round(result.wallMs)} tokens=${result.accounting.combined.totalTokens ?? 'unknown'}\n`)
    consecutiveFailures = result.completed || result.cancellationObserved === true ? 0 : consecutiveFailures + 1
    if (consecutiveFailures >= 2) throw new Error('stopped after two consecutive incomplete cases')
  }
  process.stdout.write(`Results: ${outputDir}\n`)
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch(error => { process.stderr.write(`Evaluation failed at ${stage} (${error instanceof Error ? error.name : 'unknown'}). No credential details printed.\n`); process.exitCode = 1 })
}
