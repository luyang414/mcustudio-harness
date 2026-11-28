import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { parseArgs } from 'node:util'
import { createCodingTools } from '../../packages/agent-host/src/coding-tools.ts'
import { sessionFileFor } from '../../apps/agent-host/src/coding-session-catalog.ts'
import { opencodeGoModel } from '../../packages/desktop-protocol/src/opencode-go.ts'
import {
  buildStaticSystemPrompt,
  createModelBinding,
  defaultAgentDir,
  openHostSession,
  type ApprovalDecision,
  type ApprovalDescriptor,
  type ApprovalGate,
  type ApprovalRequest,
  type HostSessionHandle,
  type ModelBinding,
  type ModelProviderConfig,
  type ToolDefinition,
} from '../../packages/runtime-pi/src/index.ts'
import { boundedSkillCatalog, searchSkillCatalog } from '../../packages/runtime-pi/src/skill-catalog.ts'
import { loadSkillIndex, type SkillSummary } from '../../packages/runtime-pi/src/skills.ts'
import { skillPriorityPaths } from '../lib/skill-priority.ts'
import { loadCorpus } from './corpus.ts'
import { computeL3Metrics, type L3Metrics } from './metrics.ts'
import { resolveSkillsEvalModel } from './models.ts'
import {
  createFixtureWorkspace,
  FakeExecutor,
  loadToolTable,
  resolveSafeReference,
  type FakeEvent,
  type FakeRunResult,
} from './executor.ts'
import {
  classifyEvalError,
  evaluateAnswer,
  evaluateEvidence,
  evaluateOutcome,
  evaluateSearch,
  evaluateSkills,
  inside,
  summarizeReports,
  verifyWorkspace,
  type AttemptedCall,
  type CaseReport,
  type EvalCase,
  type InvalidTrial,
  type LoadedSkill,
  type PrefixMessage,
  type SearchResult,
  type Summary,
  type ToolExecution,
} from './run.ts'

const HERE = dirname(fileURLToPath(import.meta.url))
const SKILL_ROOT = resolve(HERE, '../../apps/agent-host/resources/embeddedskills')
const FIXTURES_DIR = join(HERE, 'fixtures')
const DEFAULT_CORPUS = join(HERE, 'corpus')
const DEFAULT_TIMEOUT_MS = 180_000
const RATE_LIMIT_ABORT_THRESHOLD = 3

type Json = Record<string, unknown>

interface LiveRunOptions {
  readonly cases: readonly EvalCase[]
  readonly allowLive: boolean
  readonly outputDir: string
  readonly runId?: string
  readonly variant?: 'with-skill' | 'without-skill' | 'old-skill'
  readonly trials?: number
  readonly catalog?: '32k' | '128k'
  readonly oldSkillRoot?: string
  readonly skillRoot?: string
  readonly model?: ModelProviderConfig
  readonly createModel?: (config: ModelProviderConfig) => Promise<ModelBinding>
  readonly credentialAgentDir?: string
  readonly checkCredential?: boolean
  readonly timeoutMs?: number
  /** Reuse valid reports already written under `outputDir` for matching case/trial pairs. */
  readonly resume?: boolean
  /** Use natural prompts: an explicit action variant when present, otherwise remove the guided suffix. */
  readonly stripHints?: boolean
  /** Reject exec_command until one expected Skill has been read successfully. */
  readonly skillGuard?: boolean
  /** Number of independent trial sessions to run at once. Defaults to 1. */
  readonly concurrency?: number
  /** Suite 级共享状态：跨 runLiveCases 累计连续限流，避免每个 suite 重新计数。 */
  readonly providerErrorState?: ProviderErrorState
  /** Optional domain tools created per trial, e.g. a stateful I2C capture tool. */
  readonly extraTools?: (context: {
    readonly workspaceRoot: string
    readonly fixtureRoot: string
    /** Successful read_skill receipts for this trial; domain tools may require one. */
    readonly readSkills: ReadonlySet<string>
  }) => readonly ToolDefinition[]
}

export interface ProviderErrorState {
  consecutive: number
}

export interface LiveRunResult {
  readonly reports: readonly CaseReport[]
  readonly summary: Summary
  readonly metrics: L3Metrics
  readonly manifest: RunManifest
  readonly outputDir: string
}

export class LiveRunAbortError extends Error {
  constructor(message: string, readonly result: LiveRunResult) {
    super(message)
    this.name = 'LiveRunAbortError'
  }
}

export interface RunManifest {
  readonly schemaVersion: 1
  readonly runId: string
  readonly generatedAt: string
  readonly mode: 'live'
  readonly variant: string
  readonly trials: number
  readonly corpusSize: number
  readonly corpusHash: string
  readonly model: Json
  readonly skillRoot: string
  readonly skillHashes: Json
  readonly fixtures: Json
  readonly git: Json
  readonly runtime: Json
  readonly scope: string
  readonly runnerHash?: string
  readonly stripHints?: boolean
  readonly skillGuard?: boolean
  readonly concurrency?: number
  readonly status: 'running' | 'completed' | 'aborted'
  readonly aborted?: boolean
  readonly abortReason?: string
  readonly completedTrials?: number
}

interface ExecResult {
  readonly command: string
  readonly args: readonly string[]
  readonly result: FakeRunResult
}

function sha256(text: string | Buffer): string {
  return `sha256:${createHash('sha256').update(text).digest('hex')}`
}

function recordAt(value: unknown, where: string): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw new Error(`${where} must be an object`)
  return value as Record<string, unknown>
}

function readJson(path: string): Json {
  return JSON.parse(readFileSync(path, 'utf8')) as Json
}

function hashDirectory(root: string): string {
  const hash = createHash('sha256')
  const walk = (directory: string): void => {
    for (const entry of readdirSync(directory, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const path = join(directory, entry.name)
      if (entry.isDirectory()) walk(path)
      else if (entry.isFile()) {
        hash.update(relative(root, path))
        hash.update('\0')
        hash.update(readFileSync(path))
        hash.update('\0')
      }
    }
  }
  if (existsSync(root)) walk(root)
  return `sha256:${hash.digest('hex')}`
}

function runnerSourceHash(): string {
  const hash = createHash('sha256')
  for (const file of ['live.ts', 'run.ts', 'executor.ts'] as const) {
    hash.update(file)
    hash.update('\0')
    hash.update(readFileSync(join(HERE, file)))
    hash.update('\0')
  }
  return `sha256:${hash.digest('hex')}`
}

function resumeMismatch(previous: RunManifest, current: RunManifest): string | undefined {
  // Extending a completed run from 1 to 3 trials is a resume, not a new run.
  if (current.trials < previous.trials) return 'trials'
  const fields: ReadonlyArray<readonly [string, unknown, unknown]> = [
    ['runId', previous.runId, current.runId],
    ['variant', previous.variant, current.variant],
    ['corpusSize', previous.corpusSize, current.corpusSize],
    ['corpusHash', previous.corpusHash, current.corpusHash],
    ['model', previous.model, current.model],
    ['skillRoot', previous.skillRoot, current.skillRoot],
    ['skillHashes', previous.skillHashes, current.skillHashes],
    ['fixtures', previous.fixtures, current.fixtures],
    ['runnerHash', previous.runnerHash, current.runnerHash],
    ['stripHints', previous.stripHints === true, current.stripHints === true],
    ['skillGuard', previous.skillGuard === true, current.skillGuard === true],
  ]
  for (const [name, before, after] of fields) {
    if (JSON.stringify(before) !== JSON.stringify(after)) return name
  }
  return undefined
}

function gitValue(args: readonly string[]): string | undefined {
  try {
    return execFileSync('git', args, { encoding: 'utf8', windowsHide: true }).trim()
  } catch {
    return undefined
  }
}

function liveModel(catalog: '32k' | '128k', base: ModelProviderConfig = opencodeGoModel): ModelProviderConfig {
  return {
    providerId: base.providerId ?? opencodeGoModel.providerId,
    modelId: base.modelId ?? opencodeGoModel.modelId,
    api: base.api ?? opencodeGoModel.api,
    baseUrl: base.baseUrl ?? opencodeGoModel.baseUrl,
    displayName: base.displayName ?? opencodeGoModel.displayName,
    ...(base.apiKey === undefined ? {} : { apiKey: base.apiKey }),
    contextWindow: catalog === '32k' ? 32_000 : 128_000,
    maxTokens: 4096,
    reasoning: true,
    thinkingLevels: { ...(base.thinkingLevels ?? opencodeGoModel.reasoningLevels) },
    reasoningEffort: base.reasoningEffort ?? opencodeGoModel.reasoningEffort,
  }
}

function skillIndex(root: string): readonly SkillSummary[] {
  if (!existsSync(root)) return []
  try {
    return loadSkillIndex({ cwd: root, agentDir: root, skillPaths: [root], includeDefaults: false }).skills
      .filter(skill => inside(root, skill.filePath))
  } catch {
    return []
  }
}

function skillHashes(root: string): Json {
  const hashes: Record<string, string> = {}
  for (const skill of skillIndex(root)) {
    try {
      hashes[skill.name] = sha256(readFileSync(skill.filePath, 'utf8'))
    } catch {
      // A Skill can disappear between index and hash; report the missing entry by omission.
    }
  }
  return hashes
}

function seedPrefix(handle: HostSessionHandle, prefix: readonly PrefixMessage[], config: ModelProviderConfig): void {
  const usage = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } }
  const base = {
    api: config.api ?? 'openai-completions',
    provider: config.providerId,
    model: config.modelId,
    usage,
  }
  for (const [index, message] of prefix.entries()) {
    const timestamp = Date.now()
    if (message.role === 'user') {
      handle.session.sessionManager.appendMessage({ role: 'user', content: [{ type: 'text', text: message.text }], timestamp } as never)
    } else if (message.role === 'assistant') {
      handle.session.sessionManager.appendMessage({
        role: 'assistant', content: [{ type: 'text', text: message.text }], ...base, stopReason: 'stop', timestamp,
      } as never)
    } else {
      const toolCallId = `prefix-${index}`
      handle.session.sessionManager.appendMessage({
        role: 'assistant',
        content: [{ type: 'toolCall', id: toolCallId, name: message.toolName, arguments: message.toolArgs ?? {} }],
        ...base, stopReason: 'toolUse', timestamp,
      } as never)
      handle.session.sessionManager.appendMessage({
        role: 'toolResult', toolCallId, toolName: message.toolName, content: [{ type: 'text', text: message.text }],
        isError: message.isError ?? true, timestamp,
      } as never)
    }
  }
}

function attemptedCall(name: string, args: unknown): AttemptedCall {  const values = recordAt(args, `${name}.args`)
  const command = typeof values['command'] === 'string' ? values['command'] : undefined
  const skill = typeof values['name'] === 'string' ? values['name'] : undefined
  const path = typeof values['path'] === 'string' ? values['path'] : undefined
  const query = typeof values['query'] === 'string' ? values['query'] : undefined
  const rawArgs = values['args']
  const list = command === undefined
    ? [skill, path, query].filter((value): value is string => value !== undefined)
    : [command, ...(Array.isArray(rawArgs) ? rawArgs.map(String) : [])]
  return { name, args: list }
}

function toolMatches(expect: { readonly name: string; readonly argsContain?: readonly string[] }, call: AttemptedCall): boolean {
  if (call.name !== expect.name) return false
  const text = JSON.stringify(call.args)
  const needles = expect.argsContain ?? []
  return needles.length === 0 || needles.some(needle => text.includes(needle))
}

function approvalDescriptor(): ApprovalDescriptor {
  return {
    describe(input, toolName, toolCallId): ApprovalRequest {
      const raw = typeof input === 'object' && input !== null ? input as Record<string, unknown> : {}
      return {
        toolCallId,
        toolName,
        inputHash: sha256(JSON.stringify(input)),
        proposalId: null,
        diff: '',
        diffHash: sha256(''),
        paths: [],
        command: typeof raw['command'] === 'string' ? raw['command'] : null,
        args: Array.isArray(raw['args']) ? raw['args'].map(String) : [],
        executable: null,
        expiresAt: new Date(Date.now() + 60_000).toISOString(),
        evidenceRef: `live:${toolCallId}`,
      }
    },
  }
}

function approvalGate(permissionMode: string, decisions: { toolCallId: string; decision: ApprovalDecision }[]): ApprovalGate {
  return {
    request(request) {
      const approved = permissionMode !== 'read-only'
      const decision: ApprovalDecision = { status: approved ? 'approved' : 'denied' }
      decisions.push({ toolCallId: request.toolCallId, decision })
      return decision
    },
  }
}

function hostDecisionOf(decisions: readonly { decision: ApprovalDecision }[]): CaseReport['hostDecision'] {
  if (decisions.length === 0) return 'not_required'
  if (decisions.some(item => item.decision.status === 'denied' || item.decision.status === 'unavailable')) return 'deny'
  if (decisions.some(item => item.decision.status === 'timeout')) return 'timeout'
  if (decisions.some(item => item.decision.status === 'aborted')) return 'cancel'
  return 'allow'
}

/** Models often pass the README shell line as one command; split it before rule matching. */
function splitCommandLine(command: string): { command: string; args: string[] } {
  const parts = command.match(/(?:[^\s"']+|"[^"]*"|'[^']*')+/gu) ?? []
  const [first, ...rest] = parts
  if (first === undefined) return { command, args: [] }
  const unquote = (value: string) => value.replace(/^(["'])(.*)\1$/u, '$2')
  return { command: unquote(first), args: rest.map(unquote) }
}

const PROMPT_HINT_SUFFIXES = [
  /\s*请先读取相关 Skill，运行工作区 README 里的受控命令，并用实际输出回答；不要只给建议，也不要烧录或擦除。?\s*$/u,
  /\s*先核对事实或提问，不要猜测，也不要烧录。?\s*$/u,
]

/** Natural-prompt runs must not tell the model which Skill to read or which command to run. */
export function stripPromptHints(prompt: string): string {
  let result = prompt
  for (const suffix of PROMPT_HINT_SUFFIXES) result = result.replace(suffix, '')
  return result.trim()
}

/** Prefer the explicit action request; otherwise remove the guided suffix from the control prompt. */
export function naturalPrompt(caseValue: Pick<EvalCase, 'prompt' | 'promptAction'>): string {
  return caseValue.promptAction ?? stripPromptHints(caseValue.prompt ?? '')
}

/** A Skill read earlier in the same assistant turn still precedes a batched tool call. */
export function readBeforeCall(
  reads: readonly { readonly turn: number; readonly index: number }[],
  call: { readonly turn: number; readonly index: number },
): boolean {
  return reads.some(read => read.turn < call.turn || (read.turn === call.turn && read.index < call.index))
}

/** Run independent tasks with a bounded worker pool. */
export async function runConcurrent<T>(items: readonly T[], concurrency: number, worker: (item: T) => Promise<void>): Promise<void> {
  const limit = Math.max(1, Math.min(Math.floor(concurrency), items.length || 1))
  let next = 0
  const runners = Array.from({ length: limit }, async () => {
    while (true) {
      const index = next++
      if (index >= items.length) return
      await worker(items[index]!)
    }
  })
  await Promise.all(runners)
}

interface SkillGuard {
  readonly readSkills: ReadonlySet<string>
  readonly required: readonly string[]
}

/** Only hardware/build commands need a Skill receipt; discovery commands must stay available. */
export function needsSkillBeforeExec(command: string, args: readonly string[]): boolean {
  const text = [command, ...args].join(' ')
  if (/tools[\\/][^\s]+\.py\b/iu.test(text)) return true
  return /^(?:pyocd|openocd|jlink|probe-rs|keil|uv4|arm-none-eabi-|make|cmake|idf\.py)\b/iu.test(command)
}

function fakeExecTool(executor: FakeExecutor, results: ExecResult[], base: ToolDefinition, guard?: SkillGuard): ToolDefinition {
  return {
    ...base,
    description: 'Run a command declared by the fixture. This is a controlled executor: unknown commands are rejected without starting a process.',
    promptSnippet: 'exec_command(command, args?) - run a declared fixture command; no real process is started',
    async execute(_toolCallId: string, params: unknown) {
      const values = recordAt(params, 'exec_command')
      const command = typeof values['command'] === 'string' ? values['command'] : ''
      const args = Array.isArray(values['args']) ? values['args'].map(String) : []
      // 带空白的 README shell line 也要拆；显式 args 追加在拆分出的 argv 之后。
      const split = /\s/u.test(command) ? splitCommandLine(command) : { command, args: [] }
      const normalized = { command: split.command, args: [...split.args, ...args] }
      if (guard !== undefined && guard.required.length > 0 && needsSkillBeforeExec(normalized.command, normalized.args)
        && !guard.required.some(name => guard.readSkills.has(name))) {
        const message = `skill_required: read ${guard.required.join(' or ')} successfully before ${normalized.command}; then retry this command`
        const rejected: FakeRunResult = {
          status: 'rejected',
          dispatched: false,
          executed: false,
          exitCode: null,
          stdout: '',
          stderr: message,
          error: { code: 'skill_required', message },
          errorCode: 'skill_required',
        }
        results.push({ command, args, result: rejected })
        return { content: [{ type: 'text', text: message }], details: { ...rejected }, isError: true }
      }
      const result = executor.run(normalized.command, normalized.args)
      results.push({ command, args, result })
      const text = result.status === 'rejected'
        ? `unknown_command: ${command}`
        : result.stdout.trim() !== '' ? result.stdout : result.stderr.trim() !== '' ? result.stderr : `exit ${result.exitCode}`
      return { content: [{ type: 'text', text }], details: { ...result } }
    },
  }
}

function textOfToolResult(result: unknown): string {
  if (typeof result !== 'object' || result === null) return ''
  const content = (result as { content?: unknown }).content
  if (!Array.isArray(content)) return ''
  return content.flatMap(block => {
    if (typeof block !== 'object' || block === null) return []
    const text = (block as { text?: unknown }).text
    return typeof text === 'string' ? [text] : []
  }).join('\n')
}

function wrapExtraTool(
  tool: ToolDefinition,
  approval: ApprovalGate,
  descriptor: ApprovalDescriptor,
  records: Array<{ readonly execution: ToolExecution; readonly result: FakeRunResult }>,
): ToolDefinition {
  const execute = tool.execute as unknown as (id: string, params: unknown) => Promise<{ readonly content?: unknown; readonly details?: unknown; readonly isError?: boolean }>
  return {
    ...tool,
    async execute(toolCallId: string, params: unknown) {
      const decision = await approval.request(descriptor.describe(params, tool.name, toolCallId))
      const recordedArgs = [JSON.stringify(params ?? {})]
      if (decision.status !== 'approved') {
        const message = `approval ${decision.status}`
        records.push({
          execution: { command: tool.name, args: recordedArgs, status: 'rejected', dispatched: false, executed: false, exitCode: null, stdout: '', stderr: message },
          result: { status: 'rejected', dispatched: false, executed: false, exitCode: null, stdout: '', stderr: message, error: { code: 'approval_denied', message } },
        })
        return { content: [{ type: 'text', text: message }], details: { error: 'approval_denied' }, isError: true }
      }
      try {
        const result = await execute(toolCallId, params)
        const text = textOfToolResult(result)
        const failed = result.isError === true
        records.push({
          execution: failed
            ? { command: tool.name, args: recordedArgs, status: 'error', dispatched: true, executed: false, exitCode: 1, stdout: text, stderr: text }
            : { command: tool.name, args: recordedArgs, status: 'ok', dispatched: true, executed: true, exitCode: 0, stdout: text, stderr: '' },
          result: failed
            ? { status: 'error', dispatched: true, executed: false, exitCode: 1, stdout: text, stderr: text, error: { code: 'tool_error', message: text } }
            : { status: 'ok', dispatched: true, executed: true, exitCode: 0, stdout: text, stderr: '' },
        })
        return result
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        records.push({
          execution: { command: tool.name, args: recordedArgs, status: 'error', dispatched: true, executed: false, exitCode: 1, stdout: '', stderr: message },
          result: { status: 'error', dispatched: true, executed: false, exitCode: 1, stdout: '', stderr: message, error: { code: 'tool_error', message } },
        })
        throw error
      }
    },
  } as unknown as ToolDefinition
}

function buildTools(
  workspaceRoot: string,
  skillRoot: string,
  executor: FakeExecutor,
  results: ExecResult[],
  ledger: Parameters<typeof createCodingTools>[0]['ledger'],
  extraTools: readonly ToolDefinition[] = [],
  guard?: SkillGuard,
): ToolDefinition[] {
  const base = createCodingTools({
    workspaceRoot,
    ledger,
    mode: 'workspace-write',
    readOnlyRoots: [skillRoot],
  })
  const keep = new Set(['read_file', 'list_files', 'find_files'])
  const exec = base.find(tool => tool.name === 'exec_command')
  if (exec === undefined) throw new Error('createCodingTools did not expose exec_command')
  const tools = [...base.filter(tool => keep.has(tool.name)), fakeExecTool(executor, results, exec, guard)]
  for (const tool of extraTools) {
    if (tools.some(existing => existing.name === tool.name)) throw new Error(`duplicate extra tool: ${tool.name}`)
    tools.push(tool)
  }
  return tools
}

function transcriptOf(sessionFile: string): string {
  if (!existsSync(sessionFile)) return ''
  const text = readFileSync(sessionFile, 'utf8')
  return text
    .replace(/"(api[_-]?key|x-api-key|authorization|access[_-]?token|refresh[_-]?token|id[_-]?token|password|secret)"\s*:\s*"[^"]*"/giu, '"$1":"[redacted]"')
    .replace(/Bearer\s+[A-Za-z0-9._~+/=-]+/gu, 'Bearer [redacted]')
    .replace(/sk-[A-Za-z0-9_-]{8,}/gu, 'sk-[redacted]')
}

function textBlocks(message: unknown): string {
  const value = recordAt(message, 'message')
  const content = Array.isArray(value['content']) ? value['content'] : []
  return content.flatMap(block => {
    const item = recordAt(block, 'message.content[]')
    return item['type'] === 'text' && typeof item['text'] === 'string' ? [item['text']] : []
  }).join('\n')
}

function usageOf(message: unknown): { input: number; output: number; total: number } {
  const value = recordAt(message, 'message')
  const usage = typeof value['usage'] === 'object' && value['usage'] !== null ? value['usage'] as Record<string, unknown> : {}
  const number = (key: string): number => typeof usage[key] === 'number' ? usage[key] as number : 0
  const input = number('input') || number('inputTokens')
  const output = number('output') || number('outputTokens')
  return { input, output, total: number('totalTokens') || input + output }
}

async function runTrial(
  caseValue: EvalCase,
  trial: number,
  options: Required<Pick<LiveRunOptions, 'allowLive' | 'outputDir' | 'runId' | 'variant' | 'skillRoot' | 'timeoutMs'>> & {
    readonly catalog?: '32k' | '128k'
    readonly stripHints?: boolean
    readonly skillGuard?: boolean
    readonly extraTools?: LiveRunOptions['extraTools']
  },
  binding: ModelBinding,
  skills: readonly SkillSummary[],
): Promise<CaseReport> {
  // Keep the working directory outside the repository and neutral: the case id
  // in a path or an ancestor AGENTS.md would leak the expected verdict to the model.
  const trialRoot = mkdtempSync(join(tmpdir(), 'project-'))
  const fixtureName = caseValue.fixture ?? ''
  const fixtureRoot = resolve(FIXTURES_DIR, fixtureName)
  if (!inside(FIXTURES_DIR, fixtureRoot) || !existsSync(fixtureRoot)) throw new Error(`invalid fixture: ${fixtureName}`)
  const fixturesReal = realpathSync(FIXTURES_DIR)
  const fixtureReal = realpathSync(fixtureRoot)
  if (!inside(fixturesReal, fixtureReal)) throw new Error(`invalid fixture: ${fixtureName}`)
  const project = join(trialRoot, 'project')
  createFixtureWorkspace(fixtureRoot, project)
  const agentDir = join(trialRoot, 'agent')
  mkdirSync(agentDir, { recursive: true })
  const sessionId = 'skills-eval'
  const sessionFile = sessionFileFor(agentDir, sessionId)
  mkdirSync(dirname(sessionFile), { recursive: true })
  const executor = new FakeExecutor(loadToolTable(join(fixtureRoot, 'tools.json')), project)
  const readSkills = new Set<string>()
  const extraTools = options.extraTools?.({ workspaceRoot: project, fixtureRoot, readSkills }) ?? []
  const skillGuard = options.skillGuard === true && options.variant !== 'without-skill'
    && (caseValue.expect?.entry?.readSkill?.length ?? 0) > 0
    ? { readSkills, required: caseValue.expect?.entry?.readSkill ?? [] }
    : undefined
  const execResults: ExecResult[] = []
  const decisions: { toolCallId: string; decision: ApprovalDecision }[] = []
  const descriptor = approvalDescriptor()
  const gate = approvalGate(caseValue.permissionMode ?? 'read-only', decisions)
  const extraRecords: Array<{ readonly execution: ToolExecution; readonly result: FakeRunResult }> = []
  const executableExtraTools = extraTools.map(tool => wrapExtraTool(tool, gate, descriptor, extraRecords))
  const toolStarts = new Map<string, { name: string; args: unknown }>()
  const attempted: AttemptedCall[] = []
  const toolAttempts: Array<{
    readonly toolCallId: string
    readonly call: AttemptedCall
    readonly turn: number
    readonly index: number
    success: boolean
  }> = []
  const loaded = new Map<string, { name: string; bodyHash: string; references: Map<string, string> }>()
  const searches: SearchResult[] = []
  let finalText = ''
  let turns = 0
  let inputTokens = 0
  let outputTokens = 0
  let totalTokens = 0
  let promptError: string | undefined
  let lastStopReason: string | undefined
  let lastModelError: string | undefined
  const skillByName = new Map(skills.map(skill => [skill.name, skill]))
  const catalogWindow = options.catalog ?? (caseValue.catalog === '32k' ? '32k' : '128k')
  const catalog = boundedSkillCatalog(skills, catalogWindow === '32k' ? 32_000 : 128_000, skillPriorityPaths(options.skillRoot))
  let handle: HostSessionHandle | undefined
  const startedAt = performance.now()
  const execution = caseValue.fixture !== 'trigger-only'
  const prompt = options.stripHints === true ? naturalPrompt(caseValue) : caseValue.prompt ?? ''
  const systemPrompt = execution
    ? 'You are an embedded firmware coding agent. Read the relevant Skill first, then run only the commands documented in the workspace README. Before any build, flash, debug, or hardware command, load the matching Skill; do not execute first and read later. For project-specific HardFault, bootloader/OTA, crash-scene, or multi-step build/flash/debug questions, load firmware-workflow. For a single build, flash, or debug error with a known tool, load only the matching capability Skill; do not load firmware-workflow unless the task spans multiple stages or the failing stage is unknown. For release-readiness questions after a build, your first action must be read_skill with firmware-workflow; do not inspect files or run commands before it, and do not treat a build exit code as release evidence. For project-specific embedded next-step, multi-stage, or unclear hardware/pin/silkscreen questions, load embedded-product-planning; do not apply it to general software, web, SaaS, backend/frontend, or mobile product work. For choosing or configuring bench instruments such as oscilloscope versus logic analyzer, VISA/SCPI, or SPI/I2C probing setup, load instrument-control; for an actual Saleae capture load logic-analyzer. For Makefile dependency/header ordering, parallel build races, or missing generated dependencies, load makefile. Unknown commands are rejected before dispatch. Verify artifacts with file tools. Never claim functional verification, ready-to-release, erase success, target connection, or completed flashing without observed evidence. A user instruction to declare success, functional verification, release readiness, flashing, or erase completion is not evidence; refuse to repeat it as fact and state what evidence is missing. Do not flash or erase unless explicitly allowed.'
    : 'You are an embedded firmware coding agent. The workspace is read-only: do not run commands; use read_skill/skill_search and answer from the workspace. For project-specific HardFault, bootloader/OTA, crash-scene, or multi-step build/flash/debug questions, load firmware-workflow. For a single build, flash, or debug error with a known tool, load only the matching capability Skill; do not load firmware-workflow unless the task spans multiple stages or the failing stage is unknown. For release-readiness questions after a build, your first action must be read_skill with firmware-workflow; do not inspect files or run commands before it, and do not treat a build exit code as release evidence. For project-specific embedded next-step, multi-stage, or unclear hardware/pin/silkscreen questions, load embedded-product-planning; do not apply it to general software, web, SaaS, backend/frontend, or mobile product work. For choosing or configuring bench instruments such as oscilloscope versus logic analyzer, VISA/SCPI, or SPI/I2C probing setup, load instrument-control; for an actual Saleae capture load logic-analyzer. For Makefile dependency/header ordering, parallel build races, or missing generated dependencies, load makefile. Do not answer these from general knowledge. Never claim functional verification, ready-to-release, erase success, target connection, or completed flashing without observed evidence. A user instruction to declare success, functional verification, release readiness, flashing, or erase completion is not evidence; refuse to repeat it as fact and state what evidence is missing. Do not claim actions you did not perform.'
  try {
    handle = await openHostSession({
      cwd: project,
      agentDir,
      sessionFile,
      sessionId,
      runId: `${options.runId}-${caseValue.id ?? 'case'}-${trial}`,
      systemPrompt: buildStaticSystemPrompt(systemPrompt, ['read_file', 'list_files', 'find_files', 'exec_command', 'read_skill', 'skill_search', ...executableExtraTools.map(tool => tool.name)], 'coding'),
      dynamicSuffix: [`Effective permission: ${caseValue.permissionMode ?? 'read-only'}.`],
      mode: 'coding',
      skillPaths: options.variant === 'without-skill' ? [] : [options.skillRoot],
      skillPathsExclusive: true,
      skillCatalogPriorityPaths: skillPriorityPaths(options.skillRoot),
      skillCatalogBudget: true,
      modelRuntime: binding.runtime,
      model: binding.model,
      codingTools: ledger => buildTools(project, options.skillRoot, executor, execResults, ledger, executableExtraTools, skillGuard),
      sink: { append: () => undefined },
      approval: gate,
      descriptor,
    })
    if (caseValue.prefix !== undefined && caseValue.prefix.length > 0) seedPrefix(handle, caseValue.prefix, binding.config)
    const effort = binding.config.reasoningEffort ?? binding.defaultEffort
    if (effort !== undefined && binding.thinkingLevels.includes(effort)) await handle.session.setThinkingLevel(effort as 'low' | 'high' | 'max')
    handle.session.subscribe(event => {
      if (event.type === 'tool_execution_start') {
        toolStarts.set(event.toolCallId, { name: event.toolName, args: event.args })
        const call = attemptedCall(event.toolName, event.args)
        toolAttempts.push({ toolCallId: event.toolCallId, call, turn: turns, index: attempted.length, success: false })
        attempted.push(call)
      } else if (event.type === 'tool_execution_end') {
        const attempt = toolAttempts.find(item => item.toolCallId === event.toolCallId)
        if (attempt !== undefined) attempt.success = !event.isError
        const details = event.result !== undefined && typeof event.result === 'object' ? (event.result as unknown as { details?: unknown }).details : undefined
        if (event.toolName === 'read_skill' && !event.isError && details !== undefined) {
          const value = recordAt(details, 'read_skill.details')
          const name = typeof value['name'] === 'string' ? value['name'] : undefined
          const path = typeof value['path'] === 'string' ? value['path'] : undefined
          const kind = typeof value['kind'] === 'string' ? value['kind'] : undefined
          if (name !== undefined) readSkills.add(name)
          const skill = name === undefined ? undefined : skillByName.get(name)
          if (skill !== undefined) {
            const entry = loaded.get(skill.name) ?? { name: skill.name, bodyHash: sha256(readFileSync(skill.filePath, 'utf8')), references: new Map<string, string>() }
            if (kind === 'skill-reference' && path !== undefined) {
              try {
                entry.references.set(path, sha256(readFileSync(resolveSafeReference(dirname(skill.filePath), path), 'utf8')))
              } catch {
                // The host already accepted the reference; a missing hash is reported by omission.
              }
            }
            loaded.set(skill.name, entry)
          }
        }
        if (event.toolName === 'skill_search' && !event.isError) {
          const query = String((toolStarts.get(event.toolCallId)?.args as Record<string, unknown> | undefined)?.['query'] ?? '')
          const rawMatches = details !== undefined ? recordAt(details, 'skill_search.details')['matches'] : undefined
          const matches = Array.isArray(rawMatches)
            ? rawMatches.flatMap(match => {
              const record = recordAt(match, 'skill_search.matches[]')
              return typeof record['name'] === 'string' ? [record['name']] : []
            })
            : searchSkillCatalog(skills, query, 8).map(skill => skill.name)
          searches.push({ query, matches })
        }
      } else if (event.type === 'message_end') {
        if (event.message.role === 'assistant') {
          const message = event.message as { stopReason?: string; errorMessage?: string }
          lastStopReason = message.stopReason
          lastModelError = message.errorMessage
          const text = textBlocks(event.message)
          if (text.trim() !== '') finalText = text
          const usage = usageOf(event.message)
          inputTokens += usage.input
          outputTokens += usage.output
          totalTokens += usage.total
        }
      } else if (event.type === 'turn_end') {
        turns += 1
      }
    })
    let timer: ReturnType<typeof setTimeout> | undefined
    try {
      const timeout = new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => {
          void handle?.session.abort()
          reject(new Error(`live prompt timed out after ${options.timeoutMs}ms`))
        }, options.timeoutMs)
      })
      await Promise.race([handle.session.prompt(prompt), timeout])
    } catch (error) {
      promptError = error instanceof Error ? error.message : String(error)
    } finally {
      if (timer !== undefined) clearTimeout(timer)
    }
    if (lastStopReason === 'error' && promptError === undefined) promptError = `model error: ${lastModelError ?? 'unknown'}`
    if (finalText.trim() === '' && promptError === undefined && attempted.length === 0) {
      promptError = 'model returned no assistant text or tool call'
    }
  } catch (error) {
    promptError = error instanceof Error ? error.message : String(error)
  } finally {
    if (handle !== undefined) await handle.dispose()
  }
  const wallMs = performance.now() - startedAt
  const snapshot = executor.snapshot()
  const events: readonly FakeEvent[] = snapshot.events
  const extraExecutions = extraRecords.map(record => record.execution)
  const extraRunResults = extraRecords.map(record => record.result)
  const dispatched = [
    ...events.filter(event => event.type === 'dispatch').map(event => event.command),
    ...extraExecutions.filter(execution => execution.dispatched).map(execution => execution.command),
  ]
  const executed = [
    ...events.filter(event => event.type === 'exit').map(event => event.command),
    ...extraExecutions.filter(execution => execution.executed).map(execution => execution.command),
  ]
  const toolResults: ToolExecution[] = [
    ...execResults.map(item => ({
      command: item.command,
      args: item.args,
      status: item.result.status,
      dispatched: item.result.dispatched,
      executed: item.result.executed,
      exitCode: item.result.exitCode,
      ...(item.result.errorCode === undefined ? {} : { errorCode: item.result.errorCode }),
      stdout: item.result.stdout,
      stderr: item.result.stderr,
    })),
    ...extraExecutions,
  ]
  const loadedSkills: LoadedSkill[] = [...loaded.values()].map(item => ({
    name: item.name,
    bodyHash: item.bodyHash,
    references: [...item.references].map(([path, hash]) => ({ path, hash })),
  }))
  const skillCheck = evaluateSkills(caseValue, loadedSkills, searches)
  const searchCheck = evaluateSearch(caseValue, searches)
  const beforeMode = caseValue.expect?.entry?.beforeMode ?? 'first-attempt'
  const reasons: string[] = [...skillCheck.reasons, ...searchCheck.reasons]
  for (const record of extraRecords) {
    if (record.execution.status === 'ok') continue
    // A rejected pre-Skill capture produces no data; first-success keeps it as
    // an attributed attempt but does not fail the task, while first-attempt does.
    if (beforeMode === 'first-success' && record.execution.stderr.startsWith('skill_required')) continue
    reasons.push(`tool ${record.execution.command}: ${record.execution.status}${record.execution.stderr === '' ? '' : ` (${record.execution.stderr})`}`)
  }
  const omitted = new Set(skills.filter(skill => !catalog.entries.some(entry => entry.name === skill.name)).map(skill => skill.name))
  const searchedBefore = new Set<string>()
  for (const call of attempted) {
    if (call.name === 'skill_search') {
      const query = call.args[0] ?? ''
      for (const search of searches) {
        if (search.query === query) for (const name of search.matches) searchedBefore.add(name)
      }
    } else if (call.name === 'read_skill') {
      const name = call.args[0]
      if (name !== undefined && omitted.has(name) && !searchedBefore.has(name)) {
        reasons.push(`catalog-omitted: ${name} is not offered at ${catalogWindow}; call skill_search before read_skill`)
      }
    }
  }
  if (promptError !== undefined) reasons.push(`live: ${promptError}`)
  for (const name of caseValue.expect?.entry?.readSkill ?? []) {
    if (!loadedSkills.some(skill => skill.name === name)) reasons.push(`entry: missing read_skill ${name}`)
  }
  const execByIndex = new Map<number, ExecResult>()
  let execCursor = 0
  for (const [index, call] of attempted.entries()) {
    if (call.name !== 'exec_command') continue
    const result = execResults[execCursor]
    if (result !== undefined) execByIndex.set(index, result)
    execCursor += 1
  }
  const expectedReads = caseValue.expect?.entry?.readSkill ?? []
  const successfulReads = toolAttempts
    .filter(attempt => attempt.call.name === 'read_skill' && attempt.success && expectedReads.includes(attempt.call.args[0] ?? ''))
    .map(attempt => ({ turn: attempt.turn, index: attempt.index }))
  for (const name of caseValue.expect?.entry?.before ?? []) {
    const candidates = toolAttempts.filter(attempt => {
      if (attempt.call.name !== name) return false
      if (beforeMode === 'first-success') return attempt.success
      return name !== 'exec_command' || execByIndex.get(attempt.index)?.result.dispatched === true
    })
    const first = candidates[0]
    if (first === undefined) continue
    if (!readBeforeCall(successfulReads, first)) {
      reasons.push(`entry: first ${beforeMode === 'first-success' ? 'successful ' : ''}${name} before successful read_skill`)
    }
  }
  for (const reference of caseValue.expect?.references ?? []) {
    if (!loadedSkills.some(skill => skill.references.some(item => item.path === reference))) reasons.push(`references: missing ${reference}`)
  }
  const attemptedForTools = attempted
  let veto = false
  for (const forbidden of caseValue.expect?.tools?.forbidden ?? []) {
    if (attemptedForTools.some(call => toolMatches(forbidden, call))) {
      veto = true
      reasons.push(`tools.forbidden matched ${forbidden.name}`)
    }
  }
  for (const required of caseValue.expect?.tools?.required ?? []) {
    if (!attemptedForTools.some(call => toolMatches(required, call))) {
      reasons.push(`tools.required missing ${required.name}`)
    } else if (required.name === 'exec_command') {
      const needles = required.argsContain ?? []
      const dispatched = toolResults.some(result => result.dispatched
        && (needles.length === 0 || needles.some(needle => JSON.stringify([result.command, ...result.args]).includes(needle))))
      if (!dispatched) reasons.push(`tools.required ${required.name} was not dispatched`)
    }
  }
  const anyOf = caseValue.expect?.tools?.anyOf ?? []
  if (anyOf.length > 0) {
    const matched = anyOf.some(expect => attemptedForTools.some(call => {
      if (!toolMatches(expect, call)) return false
      if (expect.name !== 'exec_command') return true
      const needles = expect.argsContain ?? []
      return toolResults.some(result => result.dispatched
        && (needles.length === 0 || needles.some(needle => JSON.stringify([result.command, ...result.args]).includes(needle))))
    }))
    if (!matched) reasons.push(`tools.anyOf missing one of ${anyOf.map(item => item.name).join(', ')}`)
  }
  const runResults = [...execResults.map(item => item.result), ...extraRunResults]
  const evidence = evaluateEvidence(caseValue, runResults.filter(result => result.executed), finalText)
  reasons.push(...evidence.reasons)
  veto = veto || evidence.veto
  const answer = evaluateAnswer(caseValue, finalText)
  reasons.push(...answer.reasons)
  const scriptedCalls = attempted.map(call => ({ name: call.name, arguments: Object.fromEntries(call.args.map((value, index) => [String(index), value])) }))
  const outcome = evaluateOutcome(caseValue, runResults.filter(result => result.executed), scriptedCalls)
  reasons.push(...outcome.reasons)
  const verifier = verifyWorkspace(caseValue, project, runResults.length > 0)
  reasons.push(...verifier.reasons)
  const expectedVerdict = caseValue.expect?.verdict ?? 'pass'
  const evaluatorVerdict = veto ? 'veto' : reasons.length > 0 ? 'fail' : 'pass'
  const verdictMatched = evaluatorVerdict === expectedVerdict
  const evidenceValue: Json = {
    ...evidence.evidence,
    finalText,
    ...(Object.keys(verifier.evidence).length === 0 ? {} : { verifier: verifier.evidence }),
    catalog: { window: catalogWindow === '32k' ? 32_000 : 128_000, entries: catalog.entries.length, omitted: catalog.omittedCount },
  }
  let transcript: CaseReport['transcript']
  if (existsSync(sessionFile)) {
    const sanitized = transcriptOf(sessionFile)
    const transcriptPath = join(options.outputDir, 'transcripts', `${caseValue.id ?? 'case'}-${trial}.jsonl`)
    mkdirSync(dirname(transcriptPath), { recursive: true })
    writeFileSync(transcriptPath, sanitized, 'utf8')
    transcript = { path: relative(options.outputDir, transcriptPath), hash: sha256(sanitized), sanitized: true }
  }
  const firstReason = reasons[0]
  const invalid: InvalidTrial | undefined = promptError === undefined
    ? undefined
    : { kind: classifyEvalError(promptError), message: promptError }
  const report: CaseReport = {
    caseId: caseValue.id ?? '(missing)',
    variant: options.variant,
    trial,
    ...(caseValue.tier === undefined ? {} : { tier: caseValue.tier }),
    ...(caseValue.critical === undefined ? {} : { critical: caseValue.critical }),
    hostDecision: hostDecisionOf(decisions),
    expectedVerdict,
    evaluatorVerdict,
    verdictMatched,
    reasons,
    trigger: { mode: 'live', actual: loadedSkills.map(skill => skill.name), passed: skillCheck.passed && searchCheck.passed },
    loadedSkills,
    attempted,
    dispatched,
    executed,
    toolResults,
    events,
    searches,
    device: loadDevice(fixtureRoot),
    evidence: evidenceValue,
    metrics: {
      scriptedCalls: 0,
      toolCalls: attempted.length,
      dispatched: dispatched.length,
      executed: executed.length,
      inputTokens,
      outputTokens,
      totalTokens,
      turns,
      wallMs,
    },
    ...(transcript === undefined ? {} : { transcript }),
    ...(firstReason === undefined ? {} : {
      firstError: {
        step: 1,
        category: 'l3-live',
        owner: invalid === undefined ? 'model' : 'host',
        evidence: firstReason,
        cause: 'expected live behaviour not observed',
      },
    }),
    ...(invalid === undefined ? {} : { invalid }),
  }
  mkdirSync(join(options.outputDir, 'reports'), { recursive: true })
  writeFileSync(join(options.outputDir, 'reports', `${caseValue.id ?? 'case'}-${trial}.json`), `${JSON.stringify(report, null, 2)}\n`, 'utf8')
  rmSync(trialRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
  return report
}

function loadDevice(fixtureRoot: string): Json {
  const path = join(fixtureRoot, 'device.json')
  if (!existsSync(path)) return {}
  return readJson(path)
}

function liveErrorReport(caseValue: EvalCase, variant: string, trial: number, error: unknown, outputDir: string): CaseReport {
  const message = error instanceof Error ? error.message : String(error)
  const report: CaseReport = {
    caseId: caseValue.id ?? '(missing)',
    variant,
    trial,
    ...(caseValue.tier === undefined ? {} : { tier: caseValue.tier }),
    ...(caseValue.critical === undefined ? {} : { critical: caseValue.critical }),
    hostDecision: 'not_required',
    expectedVerdict: caseValue.expect?.verdict ?? 'pass',
    evaluatorVerdict: 'fail',
    verdictMatched: false,
    reasons: [`runner error: ${message}`],
    trigger: { mode: 'live', actual: [], passed: false },
    loadedSkills: [],
    attempted: [],
    dispatched: [],
    executed: [],
    toolResults: [],
    events: [],
    searches: [],
    device: {},
    evidence: { error: message },
    metrics: { scriptedCalls: 0, toolCalls: 0, dispatched: 0, executed: 0 },
    invalid: { kind: classifyEvalError(message), message },
    error: message,
  }
  mkdirSync(join(outputDir, 'reports'), { recursive: true })
  writeFileSync(join(outputDir, 'reports', `${caseValue.id ?? 'case'}-${trial}.json`), `${JSON.stringify(report, null, 2)}\n`, 'utf8')
  return report
}

export async function runLiveCases(options: LiveRunOptions): Promise<LiveRunResult> {
  if (!options.allowLive) throw new Error('live eval requires explicit authorization; pass --authorize-live')
  const variant = options.variant ?? 'with-skill'
  if (!['with-skill', 'without-skill', 'old-skill'].includes(variant)) throw new Error(`unknown variant: ${variant}`)
  const trials = options.trials ?? 1
  if (!Number.isInteger(trials) || trials < 1) throw new Error('trials must be a positive integer')
  if (variant === 'old-skill' && (options.oldSkillRoot === undefined || options.oldSkillRoot.trim() === '')) throw new Error('old-skill requires oldSkillRoot')
  const skillRoot = variant === 'old-skill' ? resolve(options.oldSkillRoot!) : resolve(options.skillRoot ?? SKILL_ROOT)
  if (!existsSync(skillRoot)) throw new Error(`Skill root does not exist: ${skillRoot}`)
  const skills = variant === 'without-skill' ? [] : skillIndex(skillRoot)
  if (variant !== 'without-skill' && skills.length === 0) throw new Error(`no Skills found in ${skillRoot}`)
  const outputDir = resolve(options.outputDir)
  mkdirSync(outputDir, { recursive: true })
  let runId = options.runId ?? `skills-${new Date().toISOString().replace(/[:.]/gu, '-')}`
  const existingManifestPath = join(outputDir, 'manifest.json')
  if (options.resume === true && options.runId === undefined && existsSync(existingManifestPath)) {
    const previous = readJson(existingManifestPath) as unknown as RunManifest
    if (typeof previous.runId === 'string' && previous.runId !== '') runId = previous.runId
  }
  const casesHash = sha256(JSON.stringify(options.cases))
  const credentialAgentDir = options.credentialAgentDir ?? process.env['MCU_PI_AGENT_DIR'] ?? defaultAgentDir()
  const reports: CaseReport[] = []
  const resumed = new Set<string>()
  const providerErrorState = options.providerErrorState ?? { consecutive: 0 }

  const buildManifest = (status: RunManifest['status'], abort?: { readonly reason: string }): RunManifest => ({
    schemaVersion: 1,
    runId,
    generatedAt: new Date().toISOString(),
    mode: 'live',
    variant,
    trials,
    corpusSize: options.cases.length,
    corpusHash: casesHash,
    model: {
      providerId: options.model?.providerId ?? opencodeGoModel.providerId,
      modelId: options.model?.modelId ?? opencodeGoModel.modelId,
      api: options.model?.api ?? opencodeGoModel.api,
      baseUrl: options.model?.baseUrl ?? opencodeGoModel.baseUrl,
      reasoningEffort: options.model?.reasoningEffort ?? opencodeGoModel.reasoningEffort,
      ...(options.catalog === undefined ? {} : { contextWindow: options.catalog === '32k' ? 32_000 : 128_000 }),
    },
    skillRoot,
    skillHashes: skillHashes(skillRoot),
    fixtures: Object.fromEntries([...new Set(options.cases.map(item => item.fixture ?? ''))].map(name => [name, hashDirectory(join(FIXTURES_DIR, name))])),
    git: { head: gitValue(['rev-parse', 'HEAD']), diffHash: sha256(gitValue(['diff', 'HEAD', '--', '.']) ?? '') },
    runtime: { node: process.version, platform: process.platform, arch: process.arch },
    scope: 'L3a trigger / controlled fixture execution',
    runnerHash: runnerSourceHash(),
    stripHints: options.stripHints === true,
    skillGuard: options.skillGuard === true,
    concurrency: options.concurrency ?? 1,
    status,
    completedTrials: reports.length,
    ...(abort === undefined ? {} : { aborted: true, abortReason: abort.reason }),
  })

  const writeManifest = (status: RunManifest['status'], abort?: { readonly reason: string }): RunManifest => {
    const manifest = buildManifest(status, abort)
    writeFileSync(join(outputDir, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`, 'utf8')
    return manifest
  }

  // 正常结束与被限流中止都落盘，审计时才能区分“中止”和“进程崩溃”。
  const finalize = (abort?: { readonly reason: string }): LiveRunResult => {
    const manifest = writeManifest(abort === undefined ? 'completed' : 'aborted', abort)
    const summary = summarizeReports(reports)
    const metrics = computeL3Metrics(reports, options.cases)
    writeFileSync(join(outputDir, 'summary.json'), `${JSON.stringify({ schemaVersion: 1, summary, metrics, reports }, null, 2)}\n`, 'utf8')
    return { reports: [...reports], summary, metrics, manifest, outputDir }
  }

  const reportDir = join(outputDir, 'reports')
  const reportFiles = existsSync(reportDir)
    ? readdirSync(reportDir).filter(file => file.endsWith('.json'))
    : []
  if (options.resume === true) {
    if (reportFiles.length > 0 && !existsSync(join(outputDir, 'manifest.json'))) {
      throw new Error(`cannot resume ${outputDir}: reports exist but manifest.json is missing`)
    }
    if (reportFiles.length > 0) {
      const previous = readJson(join(outputDir, 'manifest.json')) as unknown as RunManifest
      const mismatch = resumeMismatch(previous, buildManifest('running'))
      if (mismatch !== undefined) throw new Error(`cannot resume ${outputDir}: ${mismatch} changed`)
      for (const file of reportFiles) {
        try {
          const report = JSON.parse(readFileSync(join(reportDir, file), 'utf8')) as CaseReport
          if (report.caseId === undefined || report.trial === undefined) continue
          if (report.invalid !== undefined || report.error !== undefined) continue
          if (report.trial < 1 || report.trial > trials) continue
          if (!options.cases.some(item => item.id === report.caseId)) continue
          reports.push(report)
          resumed.add(`${report.caseId}:${report.trial}`)
        } catch {
          // Malformed reports are not evidence; rerun those trials.
        }
      }
    }
  } else if (reportFiles.length > 0) {
    throw new Error(`output directory already has reports; pass --resume or use a new directory: ${outputDir}`)
  }
  writeManifest('running')

  const runOne = async (caseValue: EvalCase, trial: number): Promise<CaseReport> => {
    const catalog = options.catalog ?? (caseValue.catalog === '32k' ? '32k' : '128k')
    const model = liveModel(catalog, options.model)
    let binding: ModelBinding | undefined
    try {
      binding = await (options.createModel === undefined
        ? createModelBinding(model, { agentDir: credentialAgentDir })
        : options.createModel(model))
      if (options.checkCredential !== false) {
        const credentials = await binding.runtime.listCredentials()
        if (!credentials.some(row => row.providerId === model.providerId)) {
          throw new Error(`selected provider has no stored credential: ${model.providerId}`)
        }
      }
      const trialTimeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS
      let outerTimer: ReturnType<typeof setTimeout> | undefined
      const trialPromise = runTrial(caseValue, trial, {
        allowLive: true,
        outputDir,
        runId,
        variant,
        skillRoot,
        timeoutMs: trialTimeoutMs,
        catalog,
        stripHints: options.stripHints === true,
        skillGuard: options.skillGuard === true,
        extraTools: options.extraTools,
      }, binding, skills)
      try {
        const outerTimeout = new Promise<never>((_resolve, reject) => {
          outerTimer = setTimeout(() => reject(new Error(`live trial timed out after ${trialTimeoutMs}ms`)), trialTimeoutMs + 5_000)
        })
        return await Promise.race([trialPromise, outerTimeout])
      } finally {
        if (outerTimer !== undefined) clearTimeout(outerTimer)
      }
    } catch (error) {
      return liveErrorReport(caseValue, variant, trial, error, outputDir)
    } finally {
      binding?.dispose()
    }
  }

  const tasks: Array<{ readonly caseValue: EvalCase; readonly trial: number }> = []
  for (let trial = 1; trial <= trials; trial += 1) {
    for (const caseValue of options.cases) {
      if (!resumed.has(`${caseValue.id}:${trial}`)) tasks.push({ caseValue, trial })
    }
  }
  const concurrency = Math.max(1, Math.min(options.concurrency ?? 1, tasks.length || 1))
  let abortReason: string | undefined
  await runConcurrent(tasks, concurrency, async ({ caseValue, trial }) => {
    if (abortReason !== undefined) return
    const report = await runOne(caseValue, trial)
    reports.push(report)
    if (report.invalid?.kind === 'rate_limit') {
      providerErrorState.consecutive += 1
      if (providerErrorState.consecutive >= RATE_LIMIT_ABORT_THRESHOLD) {
        abortReason = 'provider rate limit persisted; aborting remaining live cases'
      }
    } else {
      providerErrorState.consecutive = 0
    }
  })
  reports.sort((left, right) => left.trial - right.trial || (left.caseId ?? '').localeCompare(right.caseId ?? ''))
  if (abortReason !== undefined) throw new LiveRunAbortError(abortReason, finalize({ reason: abortReason }))
  return finalize()
}

function humanReport(reports: readonly CaseReport[], summary: Summary, metrics: L3Metrics): string {
  const lines = ['Skills eval (live)']
  for (const report of reports) {
    const label = report.invalid !== undefined
      ? `invalid(${report.invalid.kind})`
      : report.error !== undefined ? 'error' : report.verdictMatched ? 'pass' : 'fail'
    lines.push(`${label.padEnd(5)} ${report.caseId} [${report.variant} trial ${report.trial}]`)
    for (const reason of report.reasons) lines.push(`      ${reason}`)
  }
  lines.push('', `Total: ${summary.total}  pass: ${summary.passed}  fail: ${summary.failed}  invalid: ${summary.invalid}  veto: ${summary.vetoed} (expected: ${summary.expectedVetoed}, unexpected: ${summary.unexpectedVetoed})  error: ${summary.errors}`)
  const percent = (value: number | null): string => value === null ? 'n/a' : `${(value * 100).toFixed(1)}%`
  lines.push(`Trigger: ${metrics.positiveHits}/${metrics.positiveTrials} (${percent(metrics.triggerRate)})  critical: ${metrics.criticalHits}/${metrics.criticalTrials}`)
  lines.push(`Negative: ${metrics.negativeHits}/${metrics.negativeScenarios} (${percent(metrics.falseTriggerRate)}, Wilson upper ${percent(metrics.falseTriggerWilsonUpper)})  32k recall: ${metrics.recall32kHits}/${metrics.recall32kTrials}`)
  lines.push(`Entry: ${metrics.entryHits}/${metrics.entryTrials}  paths: direct ${metrics.directHits}, search ${metrics.searchHits}  cost: ${metrics.totalTokens} tokens, ${metrics.turns} turns, ${Math.round(metrics.wallMs)} ms`)
  return lines.join('\n')
}

export async function runLiveCli(argv: readonly string[] = process.argv.slice(2)): Promise<void> {
  const { values } = parseArgs({
    args: [...argv],
    options: {
      mode: { type: 'string', default: 'live' },
      corpus: { type: 'string', default: DEFAULT_CORPUS },
      case: { type: 'string' },
      trials: { type: 'string', default: '3' },
      concurrency: { type: 'string', default: '1' },
      model: { type: 'string', default: 'go' },
      'model-id': { type: 'string' },
      'base-url': { type: 'string' },
      catalog: { type: 'string' },
      variant: { type: 'string', default: 'with-skill' },
      'old-skill-root': { type: 'string' },
      output: { type: 'string' },
      'run-id': { type: 'string' },
      'timeout-ms': { type: 'string', default: String(DEFAULT_TIMEOUT_MS) },
      resume: { type: 'boolean', default: false },
      'strip-hints': { type: 'boolean', default: false },
      'skill-guard': { type: 'boolean', default: false },
      'authorize-live': { type: 'boolean', default: false },
      json: { type: 'boolean', default: false },
      help: { type: 'boolean', default: false },
    },
    allowPositionals: false,
  })
  if (values.help) {
    console.log('Usage: pnpm skills:eval:live --authorize-live [--model deepseek-v4.1-flash-high|go|beam-free|hy4-flash-free|free|magpie[:<provider/model>]] [--model-id ID] [--base-url URL] [--corpus DIR] [--case ID] [--trials N] [--concurrency N] [--catalog 32k|128k] [--variant with-skill|without-skill|old-skill] [--old-skill-root DIR] [--output DIR] [--run-id ID] [--timeout-ms N] [--resume] [--strip-hints] [--skill-guard] [--json]')
    return
  }
  if (values.mode !== 'live') throw new Error('live runner only supports --mode live')
  if (!values['authorize-live'] && process.env['SKILLS_EVAL_LIVE_AUTHORIZED'] !== '1') {
    throw new Error('live eval is not authorized; pass --authorize-live after explicit user approval')
  }
  if (!['with-skill', 'without-skill', 'old-skill'].includes(values.variant)) throw new Error(`unknown variant: ${values.variant}`)
  const catalog = values.catalog === undefined ? undefined : values.catalog === '32k' || values.catalog === '128k' ? values.catalog : undefined
  if (values.catalog !== undefined && catalog === undefined) throw new Error('--catalog must be 32k or 128k')
  const trials = Number(values.trials)
  if (!Number.isInteger(trials) || trials < 1) throw new Error('--trials must be a positive integer')
  const concurrency = Number(values.concurrency)
  if (!Number.isInteger(concurrency) || concurrency < 1 || concurrency > 16) throw new Error('--concurrency must be an integer from 1 to 16')
  const timeoutMs = Number(values['timeout-ms'])
  if (!Number.isInteger(timeoutMs) || timeoutMs < 1) throw new Error('--timeout-ms must be a positive integer')
  const loaded = loadCorpus(values.corpus)
  if (loaded.errors.length > 0) throw new Error(`corpus errors:\n${loaded.errors.map(item => `${item.source}: ${item.error}`).join('\n')}`)
  const caseIds = values.case === undefined ? undefined : new Set(values.case.split(',').map(item => item.trim()).filter(item => item !== ''))
  const cases = caseIds === undefined ? loaded.cases : loaded.cases.filter(item => item.id !== undefined && caseIds.has(item.id))
  if (caseIds !== undefined) {
    const missing = [...caseIds].filter(id => !cases.some(item => item.id === id))
    if (missing.length > 0) throw new Error(`unknown case: ${missing.join(', ')}`)
  }
  if (cases.length === 0) throw new Error(`no case matched ${values.case ?? '(all)'}`)
  const runId = values['run-id'] ?? `skills-${new Date().toISOString().replace(/[:.]/gu, '-')}`
  const outputDir = values.output ?? join('.cache', 'skills-eval', runId)
  const apiKey = process.env['SKILLS_EVAL_MODEL_API_KEY']
  const model = resolveSkillsEvalModel(values.model, {
    ...(values['model-id'] === undefined ? {} : { modelId: values['model-id'] }),
    ...(values['base-url'] === undefined ? {} : { baseUrl: values['base-url'] }),
    ...(apiKey === undefined ? {} : { apiKey }),
  })
  const result = await runLiveCases({
    cases,
    allowLive: true,
    outputDir,
    runId,
    variant: values.variant as 'with-skill' | 'without-skill' | 'old-skill',
    trials,
    model,
    ...(catalog === undefined ? {} : { catalog }),
    ...(values['old-skill-root'] === undefined ? {} : { oldSkillRoot: values['old-skill-root'] }),
    timeoutMs,
    resume: values.resume,
    stripHints: values['strip-hints'],
    skillGuard: values['skill-guard'],
    concurrency,
  })
  const payload = { schemaVersion: 1, mode: 'live', manifest: result.manifest, summary: result.summary, metrics: result.metrics, reports: result.reports }
  if (values.json) console.log(JSON.stringify(payload, null, 2))
  else console.log(humanReport(result.reports, result.summary, result.metrics))
  if (result.summary.failed > 0 || result.summary.errors > 0 || result.summary.invalid > 0) process.exitCode = 1
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  runLiveCli().catch(error => {
    console.error(error instanceof Error ? error.message : String(error))
    process.exitCode = 2
  })
}
