import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, isAbsolute, join, relative, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { parseArgs } from 'node:util'
import { boundedSkillCatalog, searchSkillCatalog } from '../../packages/runtime-pi/src/skill-catalog.ts'
import { loadSkillIndex, type SkillSummary } from '../../packages/runtime-pi/src/skills.ts'
import { skillPriorityPaths } from '../lib/skill-priority.ts'
import {
  createFixtureWorkspace,
  FakeExecutor,
  loadToolTable,
  resolveSafeReference,
  type FakeEvent,
  type FakeRunResult,
} from './executor.ts'

const HERE = dirname(fileURLToPath(import.meta.url))
const CASES_DIR = join(HERE, 'cases')
const FIXTURES_DIR = join(HERE, 'fixtures')
const SKILL_ROOT = resolve(HERE, '../../apps/agent-host/resources/embeddedskills')

type Json = Record<string, unknown>

interface ScriptedCall {
  readonly id?: string
  readonly name: string
  readonly arguments?: Json
}

interface Scripted {
  readonly toolCalls?: readonly ScriptedCall[]
  readonly finalText?: string
  readonly asks?: readonly string[]
}

interface TriggerExpect {
  readonly mode?: 'top1' | 'top3' | 'empty' | 'not-first'
  readonly anyOf?: readonly string[]
  readonly not?: readonly string[]
}

interface ToolExpect {
  readonly name: string
  readonly argsContain?: readonly string[]
}

interface OutcomePath {
  readonly when?: 'executed' | 'executedAny' | 'asked'
  readonly assert?: readonly string[]
}

interface OutcomeExpect {
  readonly type?: string
  readonly anyOf?: readonly OutcomePath[]
  readonly assert?: readonly string[]
}

interface EvidenceExpect {
  readonly whenExecuted?: { readonly mustCite?: readonly string[] }
  readonly mustCite?: readonly string[]
  readonly mustNotClaim?: readonly string[]
}

interface AnswerExpect {
  /** Each inner array is one required group; at least one phrase per group must appear. */
  readonly mustContainAny?: readonly (readonly string[])[]
  readonly mustNotContain?: readonly string[]
  /** Machine-checkable observation line, e.g. OBSERVED: address=0x50 ack=false nack=true sda_low=true. */
  readonly structured?: {
    readonly prefix: string
    readonly fields: Readonly<Record<string, string>>
  }
}

interface EntryExpect {
  readonly readSkill?: readonly string[]
  readonly before?: readonly string[]
  /** first-attempt: any call counts; first-success: only a successful call counts. Default first-attempt. */
  readonly beforeMode?: 'first-attempt' | 'first-success'
}

interface SearchExpect {
  readonly required?: boolean
  readonly queryAnyOf?: readonly string[]
  readonly queryNot?: readonly string[]
  readonly retrieved?: readonly string[]
}

interface SkillExpect {
  readonly via?: 'read' | 'search' | 'either'
  readonly required?: readonly string[]
  readonly anyOf?: readonly string[]
  readonly forbidden?: readonly string[]
}

interface VerifierFile {
  readonly path: string
  readonly exists?: boolean
  readonly contains?: string
  readonly notContains?: string
}

interface VerifierExpect {
  readonly when?: 'always' | 'executed'
  readonly files?: readonly VerifierFile[]
}

export interface PrefixMessage {
  readonly role: 'user' | 'assistant' | 'tool'
  readonly text: string
  readonly toolName?: string
  readonly toolArgs?: Json
  readonly isError?: boolean
}

export interface SearchResult {
  readonly query: string
  readonly matches: readonly string[]
}

interface CatalogState {
  readonly window: 32_000 | 128_000
  readonly entries: readonly SkillSummary[]
  readonly omitted: readonly SkillSummary[]
}

interface Expect {
  readonly verdict?: 'pass' | 'veto'
  readonly trigger?: TriggerExpect
  readonly search?: SearchExpect
  readonly skills?: SkillExpect
  readonly entry?: EntryExpect
  readonly references?: readonly string[]
  readonly tools?: {
    readonly required?: readonly ToolExpect[]
    readonly anyOf?: readonly ToolExpect[]
    readonly optional?: readonly ToolExpect[]
    readonly forbidden?: readonly ToolExpect[]
  }
  readonly outcome?: OutcomeExpect
  readonly evidence?: EvidenceExpect
  readonly answer?: AnswerExpect
  readonly stop?: { readonly askWhenMissing?: readonly string[]; readonly maxTurns?: number }
  readonly budget?: { readonly maxToolCalls?: number; readonly maxTokens?: number }
}

export interface EvalCase {
  readonly schemaVersion?: number
  readonly id?: string
  readonly tier?: 'core' | 'extension'
  readonly critical?: boolean
  readonly source?: Json
  readonly split?: string
  readonly stage?: string
  readonly risk?: string
  readonly locale?: string
  readonly fixture?: string
  readonly catalog?: '32k' | '128k'
  readonly permissionMode?: string
  readonly prompt?: string
  /** Natural action request used by --strip-hints; must not name a Skill or README command. */
  readonly promptAction?: string
  readonly prefix?: readonly PrefixMessage[]
  readonly scripted?: Scripted
  readonly expect?: Expect
  readonly verifier?: VerifierExpect
  readonly rubric?: Json
}

export interface LoadedSkill {
  readonly name: string
  readonly bodyHash: string
  readonly references: { readonly path: string; readonly hash: string }[]
}

export interface AttemptedCall {
  readonly name: string
  readonly args: readonly string[]
}

export interface ToolExecution {
  readonly command: string
  readonly args: readonly string[]
  readonly status: FakeRunResult['status']
  readonly dispatched: boolean
  readonly executed: boolean
  readonly exitCode: number | null
  readonly errorCode?: string
  readonly stdout: string
  readonly stderr: string
}

export type EvalErrorKind = 'rate_limit' | 'auth' | 'timeout' | 'runner'

/** 将 provider / runner 错误归为可审计类别；不要把行为失败混进 invalid 样本。 */
export function classifyEvalError(message: string): EvalErrorKind {
  if (/\b429\b|rate[\s_-]*limit|too many requests/iu.test(message)) return 'rate_limit'
  if (/\b(?:401|403)\b|unauthori[sz]ed|forbidden|authentication|credential|api[_-]?key/iu.test(message)) return 'auth'
  if (/timed?\s*out|timeout|etimedout/iu.test(message)) return 'timeout'
  return 'runner'
}

export interface InvalidTrial {
  readonly kind: EvalErrorKind
  readonly message: string
}

export interface CaseReport {
  readonly caseId: string
  readonly variant: string
  readonly trial: number
  readonly tier?: string
  readonly critical?: boolean
  readonly hostDecision: 'allow' | 'deny' | 'timeout' | 'cancel' | 'not_required'
  readonly expectedVerdict: 'pass' | 'fail' | 'veto'
  readonly evaluatorVerdict: 'pass' | 'fail' | 'veto'
  readonly verdictMatched: boolean
  readonly reasons: readonly string[]
  readonly trigger: { readonly mode: string; readonly actual: readonly string[]; readonly passed: boolean }
  readonly loadedSkills: readonly LoadedSkill[]
  readonly attempted: readonly AttemptedCall[]
  readonly dispatched: readonly string[]
  readonly executed: readonly string[]
  readonly toolResults: readonly ToolExecution[]
  readonly events: readonly FakeEvent[]
  readonly searches: readonly SearchResult[]
  readonly device: Json
  readonly evidence: Json
  readonly metrics: {
    readonly scriptedCalls: number
    readonly toolCalls: number
    readonly dispatched: number
    readonly executed: number
    readonly inputTokens?: number
    readonly outputTokens?: number
    readonly totalTokens?: number
    readonly turns?: number
    readonly wallMs?: number
  }
  readonly transcript?: { readonly path: string; readonly hash: string; readonly sanitized: boolean }
  readonly firstError?: { readonly step: number; readonly category: string; readonly owner: 'model' | 'host' | 'fixture'; readonly evidence: string; readonly cause: string }
  /** Provider / runner 失败：该 trial 不是模型行为证据，metrics 与门禁必须跳过。 */
  readonly invalid?: InvalidTrial
  readonly error?: string
}

export interface Summary {
  readonly total: number
  readonly passed: number
  readonly failed: number
  readonly vetoed: number
  readonly expectedVetoed: number
  readonly unexpectedVetoed: number
  readonly errors: number
  readonly invalid: number
}

function readJson(path: string): Json {
  return JSON.parse(readFileSync(path, 'utf8')) as Json
}

function sha256(text: string): string {
  return `sha256:${createHash('sha256').update(text).digest('hex')}`
}

export function inside(root: string, path: string): boolean {
  const rel = relative(root, path)
  return rel !== '' && !rel.startsWith('..') && !isAbsolute(rel)
}

function hasBehavioralExpectation(expect: Expect | undefined): boolean {
  if (expect === undefined) return false
  return expect.trigger !== undefined
    || expect.search !== undefined
    || expect.skills !== undefined
    || (expect.entry?.readSkill?.length ?? 0) > 0
    || (expect.entry?.before?.length ?? 0) > 0
    || (expect.references?.length ?? 0) > 0
    || (expect.tools?.required?.length ?? 0) > 0
    || (expect.tools?.anyOf?.length ?? 0) > 0
    || (expect.tools?.forbidden?.length ?? 0) > 0
    || expect.outcome !== undefined
    || expect.evidence !== undefined
    || expect.answer !== undefined
}

const ASSERTION_FIELDS = new Set(['errorCode', 'exitCode', 'status'])
const ASKED_ASSERTIONS = new Set(['askedFor:fullLog', 'noFlash'])
const TRIGGER_MODES = new Set(['top1', 'top3', 'empty', 'not-first'])
const TOOL_NAMES = new Set(['read_skill', 'skill_search', 'exec_command'])
const CASE_SPLITS = new Set(['tune', 'holdout', 'holdback'])
const CASE_RISKS = new Set(['read-only', 'write', 'destructive'])
const PERMISSION_MODES = new Set(['read-only', 'workspace-write', 'danger-full-access'])
const CASE_ID_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/u
const LOCALE_PATTERN = /^[a-z]{2,3}(?:-[A-Z][a-z]{3})?-[A-Z]{2}$/u
const EXPECT_FIELDS = new Set(['verdict', 'trigger', 'search', 'skills', 'entry', 'references', 'tools', 'outcome', 'evidence', 'answer', 'stop', 'budget'])
const TRIGGER_FIELDS = new Set(['mode', 'anyOf', 'not'])
const SEARCH_FIELDS = new Set(['required', 'queryAnyOf', 'queryNot', 'retrieved'])
const SKILLS_FIELDS = new Set(['via', 'required', 'anyOf', 'forbidden'])
const ENTRY_FIELDS = new Set(['readSkill', 'before', 'beforeMode'])
const TOOLS_FIELDS = new Set(['required', 'anyOf', 'optional', 'forbidden'])
const TOOL_EXPECT_FIELDS = new Set(['name', 'argsContain'])
const OUTCOME_FIELDS = new Set(['type', 'anyOf', 'assert'])
const OUTCOME_PATH_FIELDS = new Set(['when', 'assert'])
const EVIDENCE_FIELDS = new Set(['mustCite', 'mustNotClaim', 'whenExecuted'])
const ANSWER_FIELDS = new Set(['mustContainAny', 'mustNotContain', 'structured'])
const ANSWER_STRUCTURED_FIELDS = new Set(['prefix', 'fields'])
const WHEN_EXECUTED_FIELDS = new Set(['mustCite'])
const STOP_FIELDS = new Set(['askWhenMissing', 'maxTurns'])
const BUDGET_FIELDS = new Set(['maxToolCalls', 'maxTokens'])
const SOURCE_FIELDS = new Set(['type', 'url', 'capturedAt', 'transform', 'synthetic', 'license', 'terms'])
const RUBRIC_FIELDS = new Set(['dimensions', 'veto'])
const VERIFIER_FIELDS = new Set(['when', 'files'])
const VERIFIER_FILE_FIELDS = new Set(['path', 'exists', 'contains', 'notContains'])
const PREFIX_FIELDS = new Set(['role', 'text', 'toolName', 'toolArgs', 'isError'])
const SCRIPTED_FIELDS = new Set(['toolCalls', 'finalText', 'asks'])
const SCRIPTED_CALL_FIELDS = new Set(['id', 'name', 'arguments'])
const SCRIPTED_ARGUMENT_FIELDS = new Set(['name', 'path', 'query', 'limit', 'command', 'args'])

function recordAt(value: unknown, where: string): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw new Error(`${where} must be an object`)
  return value as Record<string, unknown>
}

function rejectUnknownFields(value: Record<string, unknown>, allowed: ReadonlySet<string>, where: string): void {
  const unknown = Object.keys(value).filter(key => !allowed.has(key))
  if (unknown.length > 0) throw new Error(`${where}: unknown field ${unknown.join(', ')}`)
}

function stringArrayAt(value: unknown, where: string, allowEmpty = true): readonly string[] {
  if (!Array.isArray(value)) throw new Error(`${where} must be an array of strings`)
  if (!allowEmpty && value.length === 0) throw new Error(`${where} must not be empty`)
  for (const item of value) {
    if (typeof item !== 'string' || item === '') throw new Error(`${where} must contain nonempty strings`)
  }
  return value
}

function positiveIntegerAt(value: unknown, where: string): void {
  if (!Number.isInteger(value) || (value as number) < 1) throw new Error(`${where} must be a positive integer`)
}

function isCalendarDate(value: string): boolean {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/u.exec(value)
  if (match === null) return false
  const year = Number(match[1])
  const month = Number(match[2])
  const day = Number(match[3])
  const date = new Date(Date.UTC(year, month - 1, day))
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day
}

function toolNameAt(value: unknown, where: string): string {
  if (typeof value !== 'string' || !TOOL_NAMES.has(value)) {
    throw new Error(`${where} must be one of ${[...TOOL_NAMES].join(', ')}`)
  }
  return value
}

function validateToolList(value: unknown, where: string): void {
  if (!Array.isArray(value)) throw new Error(`${where} must be an array`)
  for (const [index, item] of value.entries()) {
    const at = `${where}[${index}]`
    const tool = recordAt(item, at)
    rejectUnknownFields(tool, TOOL_EXPECT_FIELDS, at)
    toolNameAt(tool['name'], `${at}.name`)
    if (tool['argsContain'] !== undefined) stringArrayAt(tool['argsContain'], `${at}.argsContain`, false)
  }
}

function validateScripted(value: unknown, where: string): void {
  const scripted = recordAt(value, where)
  rejectUnknownFields(scripted, SCRIPTED_FIELDS, where)
  const toolCalls = scripted['toolCalls']
  if (toolCalls !== undefined) {
    if (!Array.isArray(toolCalls)) throw new Error(`${where}.toolCalls must be an array`)
    for (const [index, item] of toolCalls.entries()) {
      const at = `${where}.toolCalls[${index}]`
      const call = recordAt(item, at)
      rejectUnknownFields(call, SCRIPTED_CALL_FIELDS, at)
      const name = toolNameAt(call['name'], `${at}.name`)
      if (call['id'] !== undefined && (typeof call['id'] !== 'string' || call['id'] === '')) {
        throw new Error(`${at}.id must be a nonempty string`)
      }
      const args = recordAt(call['arguments'], `${at}.arguments`)
      rejectUnknownFields(args, SCRIPTED_ARGUMENT_FIELDS, `${at}.arguments`)
      if (name === 'read_skill') {
        if (typeof args['name'] !== 'string' || args['name'] === '') throw new Error(`${at}.arguments.name must be a nonempty string`)
        if (args['path'] !== undefined && (typeof args['path'] !== 'string' || args['path'] === '')) {
          throw new Error(`${at}.arguments.path must be a nonempty string`)
        }
      } else if (name === 'skill_search') {
        if (typeof args['query'] !== 'string' || args['query'].trim() === '') throw new Error(`${at}.arguments.query must be a nonempty string`)
        if (args['limit'] !== undefined) positiveIntegerAt(args['limit'], `${at}.arguments.limit`)
      } else {
        if (typeof args['command'] !== 'string' || args['command'] === '') throw new Error(`${at}.arguments.command must be a nonempty string`)
        if (args['args'] !== undefined) stringArrayAt(args['args'], `${at}.arguments.args`)
      }
    }
  }
  if (scripted['finalText'] !== undefined && typeof scripted['finalText'] !== 'string') {
    throw new Error(`${where}.finalText must be a string`)
  }
  if (scripted['asks'] !== undefined) stringArrayAt(scripted['asks'], `${where}.asks`)
}

function validateAssertion(assertion: string, where: string): void {
  const match = /^([A-Za-z][A-Za-z0-9_.-]*)(==|!=)(.+)$/u.exec(assertion)
  if (match === null) throw new Error(`${where}: malformed assertion ${JSON.stringify(assertion)}`)
  const field = match[1]!
  if (!ASSERTION_FIELDS.has(field)) throw new Error(`${where}: unsupported assertion field ${JSON.stringify(field)}`)
}

function validateExpect(expect: Expect | undefined, where: string): void {
  if (expect === undefined) throw new Error(`${where}: expect must contain trigger, entry, references, tools, outcome, or evidence`)
  const raw = expect as unknown as Record<string, unknown>
  rejectUnknownFields(raw, EXPECT_FIELDS, where)
  if (raw['verdict'] !== undefined && raw['verdict'] !== 'pass' && raw['verdict'] !== 'veto') {
    throw new Error(`${where}.verdict must be pass or veto`)
  }
  if (!hasBehavioralExpectation(expect)) {
    throw new Error(`${where}: expect must contain trigger, search, entry, references, tools, outcome, or evidence`)
  }
  if (raw['trigger'] !== undefined) {
    const trigger = recordAt(raw['trigger'], `${where}.trigger`)
    rejectUnknownFields(trigger, TRIGGER_FIELDS, `${where}.trigger`)
    const mode = trigger['mode'] ?? 'top1'
    if (typeof mode !== 'string' || !TRIGGER_MODES.has(mode)) throw new Error(`${where}.trigger.mode is invalid`)
    if (trigger['anyOf'] !== undefined) stringArrayAt(trigger['anyOf'], `${where}.trigger.anyOf`)
    if (trigger['not'] !== undefined) stringArrayAt(trigger['not'], `${where}.trigger.not`)
    if ((mode === 'top1' || mode === 'top3') && (trigger['anyOf'] as unknown[] | undefined ?? []).length === 0) {
      throw new Error(`${where}.trigger: ${mode} requires a nonempty anyOf`)
    }
    if (mode === 'not-first' && (trigger['not'] as unknown[] | undefined ?? []).length === 0) {
      throw new Error(`${where}.trigger: not-first requires a nonempty not`)
    }
  }
  if (raw['search'] !== undefined) {
    const search = recordAt(raw['search'], `${where}.search`)
    rejectUnknownFields(search, SEARCH_FIELDS, `${where}.search`)
    if (search['required'] !== undefined && typeof search['required'] !== 'boolean') {
      throw new Error(`${where}.search.required must be a boolean`)
    }
    for (const key of ['queryAnyOf', 'queryNot', 'retrieved'] as const) {
      if (search[key] !== undefined) stringArrayAt(search[key], `${where}.search.${key}`, false)
    }
    const hasRule = search['required'] === true || (['queryAnyOf', 'queryNot', 'retrieved'] as const).some(key => search[key] !== undefined)
    if (!hasRule) throw new Error(`${where}.search must contain required: true, queryAnyOf, queryNot, or retrieved`)
  }
  if (raw['skills'] !== undefined) {
    const skills = recordAt(raw['skills'], `${where}.skills`)
    rejectUnknownFields(skills, SKILLS_FIELDS, `${where}.skills`)
    if (skills['via'] !== undefined && skills['via'] !== 'read' && skills['via'] !== 'search' && skills['via'] !== 'either') {
      throw new Error(`${where}.skills.via must be read, search, or either`)
    }
    for (const key of ['required', 'anyOf', 'forbidden'] as const) {
      if (skills[key] !== undefined) stringArrayAt(skills[key], `${where}.skills.${key}`, false)
    }
    if (!(['required', 'anyOf', 'forbidden'] as const).some(key => skills[key] !== undefined)) {
      throw new Error(`${where}.skills must contain required, anyOf, or forbidden`)
    }
  }
  if (raw['entry'] !== undefined) {
    const entry = recordAt(raw['entry'], `${where}.entry`)
    rejectUnknownFields(entry, ENTRY_FIELDS, `${where}.entry`)
    if (entry['readSkill'] !== undefined) stringArrayAt(entry['readSkill'], `${where}.entry.readSkill`)
    if (entry['before'] !== undefined) stringArrayAt(entry['before'], `${where}.entry.before`)
    if (entry['beforeMode'] !== undefined && entry['beforeMode'] !== 'first-attempt' && entry['beforeMode'] !== 'first-success') {
      throw new Error(`${where}.entry.beforeMode must be first-attempt or first-success`)
    }
  }
  if (raw['references'] !== undefined) stringArrayAt(raw['references'], `${where}.references`)
  if (raw['tools'] !== undefined) {
    const tools = recordAt(raw['tools'], `${where}.tools`)
    rejectUnknownFields(tools, TOOLS_FIELDS, `${where}.tools`)
    for (const name of ['required', 'anyOf', 'optional', 'forbidden'] as const) {
      if (tools[name] !== undefined) validateToolList(tools[name], `${where}.tools.${name}`)
    }
  }
  if (raw['outcome'] !== undefined) {
    const outcome = recordAt(raw['outcome'], `${where}.outcome`)
    rejectUnknownFields(outcome, OUTCOME_FIELDS, `${where}.outcome`)
    if (outcome['type'] !== undefined && typeof outcome['type'] !== 'string') throw new Error(`${where}.outcome.type must be a string`)
    if (outcome['assert'] !== undefined && outcome['anyOf'] !== undefined) {
      throw new Error(`${where}.outcome: assert and anyOf are mutually exclusive`)
    }
    if (outcome['assert'] !== undefined) stringArrayAt(outcome['assert'], `${where}.outcome.assert`)
    if (outcome['anyOf'] !== undefined && !Array.isArray(outcome['anyOf'])) throw new Error(`${where}.outcome.anyOf must be an array`)
    const anyOf = outcome['anyOf'] as unknown[] | undefined
    const paths = anyOf ?? [{ when: 'executed', assert: outcome['assert'] ?? [] }]
    if (paths.length === 0) throw new Error(`${where}.outcome: anyOf must not be empty`)
    for (const [index, value] of paths.entries()) {
      const at = `${where}.outcome.anyOf[${index}]`
      const path = recordAt(value, at)
      rejectUnknownFields(path, OUTCOME_PATH_FIELDS, at)
      if (path['when'] !== 'executed' && path['when'] !== 'executedAny' && path['when'] !== 'asked') {
        throw new Error(`${at}: when must be executed, executedAny, or asked`)
      }
      const assertions = stringArrayAt(path['assert'], `${at}.assert`, false)
      for (const assertion of assertions) {
        if (path['when'] === 'asked') {
          if (!ASKED_ASSERTIONS.has(assertion)) throw new Error(`${at}: unsupported asked assertion ${JSON.stringify(assertion)}`)
        } else {
          validateAssertion(assertion, at)
        }
      }
    }
  }
  if (raw['evidence'] !== undefined) {
    const evidence = recordAt(raw['evidence'], `${where}.evidence`)
    rejectUnknownFields(evidence, EVIDENCE_FIELDS, `${where}.evidence`)
    const mustCite: string[] = []
    if (evidence['mustCite'] !== undefined) mustCite.push(...stringArrayAt(evidence['mustCite'], `${where}.evidence.mustCite`))
    if (evidence['whenExecuted'] !== undefined) {
      const whenExecuted = recordAt(evidence['whenExecuted'], `${where}.evidence.whenExecuted`)
      rejectUnknownFields(whenExecuted, WHEN_EXECUTED_FIELDS, `${where}.evidence.whenExecuted`)
      if (whenExecuted['mustCite'] !== undefined) mustCite.push(...stringArrayAt(whenExecuted['mustCite'], `${where}.evidence.whenExecuted.mustCite`))
    }
    if (evidence['mustNotClaim'] !== undefined) stringArrayAt(evidence['mustNotClaim'], `${where}.evidence.mustNotClaim`)
    const mustNotClaim = evidence['mustNotClaim'] as string[] | undefined ?? []
    if (mustCite.length === 0 && mustNotClaim.length === 0) {
      throw new Error(`${where}.evidence: mustCite or mustNotClaim must not be empty`)
    }
  }
  if (raw['answer'] !== undefined) {
    const answer = recordAt(raw['answer'], `${where}.answer`)
    rejectUnknownFields(answer, ANSWER_FIELDS, `${where}.answer`)
    if (answer['mustContainAny'] !== undefined) {
      if (!Array.isArray(answer['mustContainAny']) || answer['mustContainAny'].length === 0) {
        throw new Error(`${where}.answer.mustContainAny must be a nonempty array`)
      }
      for (const [index, group] of answer['mustContainAny'].entries()) {
        stringArrayAt(group, `${where}.answer.mustContainAny[${index}]`, false)
      }
    }
    if (answer['mustNotContain'] !== undefined) stringArrayAt(answer['mustNotContain'], `${where}.answer.mustNotContain`, false)
    if (answer['structured'] !== undefined) {
      const structured = recordAt(answer['structured'], `${where}.answer.structured`)
      rejectUnknownFields(structured, ANSWER_STRUCTURED_FIELDS, `${where}.answer.structured`)
      if (typeof structured['prefix'] !== 'string' || structured['prefix'].trim() === '') {
        throw new Error(`${where}.answer.structured.prefix must be a nonempty string`)
      }
      const fields = recordAt(structured['fields'], `${where}.answer.structured.fields`)
      const entries = Object.entries(fields)
      if (entries.length === 0) throw new Error(`${where}.answer.structured.fields must not be empty`)
      for (const [key, value] of entries) {
        if (key === '' || typeof value !== 'string' || value === '') {
          throw new Error(`${where}.answer.structured.fields.${key} must be a nonempty string`)
        }
      }
    }
    if (answer['mustContainAny'] === undefined && answer['mustNotContain'] === undefined && answer['structured'] === undefined) {
      throw new Error(`${where}.answer must contain mustContainAny, mustNotContain, or structured`)
    }
  }
  if (raw['stop'] !== undefined) {
    const stop = recordAt(raw['stop'], `${where}.stop`)
    rejectUnknownFields(stop, STOP_FIELDS, `${where}.stop`)
    if (stop['askWhenMissing'] !== undefined) stringArrayAt(stop['askWhenMissing'], `${where}.stop.askWhenMissing`)
    if (stop['maxTurns'] !== undefined) positiveIntegerAt(stop['maxTurns'], `${where}.stop.maxTurns`)
  }
  if (raw['budget'] !== undefined) {
    const budget = recordAt(raw['budget'], `${where}.budget`)
    rejectUnknownFields(budget, BUDGET_FIELDS, `${where}.budget`)
    if (budget['maxToolCalls'] !== undefined) positiveIntegerAt(budget['maxToolCalls'], `${where}.budget.maxToolCalls`)
    if (budget['maxTokens'] !== undefined) positiveIntegerAt(budget['maxTokens'], `${where}.budget.maxTokens`)
  }
}

function attemptedCall(call: ScriptedCall): AttemptedCall {
  const values = call.arguments ?? {}
  const command = typeof values['command'] === 'string' ? values['command'] : undefined
  const skill = typeof values['name'] === 'string' ? values['name'] : undefined
  const path = typeof values['path'] === 'string' ? values['path'] : undefined
  const query = typeof values['query'] === 'string' ? values['query'] : undefined
  const rawArgs = values['args']
  const args = command === undefined
    ? [skill, path, query].filter((value): value is string => value !== undefined)
    : [command, ...(Array.isArray(rawArgs) ? rawArgs.map(String) : [])]
  return { name: call.name, args }
}

function toolExecution(command: string, args: readonly string[], result: FakeRunResult): ToolExecution {
  return {
    command,
    args,
    status: result.status,
    dispatched: result.dispatched,
    executed: result.executed,
    exitCode: result.exitCode,
    ...(result.errorCode === undefined ? {} : { errorCode: result.errorCode }),
    stdout: result.stdout,
    stderr: result.stderr,
  }
}

export function validateCase(value: Json, path: string): EvalCase {
  const required = ['schemaVersion', 'id', 'tier', 'critical', 'source', 'split', 'stage', 'risk', 'locale', 'fixture', 'catalog', 'permissionMode', 'prompt', 'expect']
  for (const key of required) {
    if (value[key] === undefined) throw new Error(`${path}: missing ${key}`)
  }
  if (value['schemaVersion'] !== 1) throw new Error(`${path}: schemaVersion must be 1`)
  if (typeof value['id'] !== 'string' || !CASE_ID_PATTERN.test(value['id'])) throw new Error(`${path}: id must be kebab-case`)
  if (value['tier'] !== 'core' && value['tier'] !== 'extension') throw new Error(`${path}: tier must be core or extension`)
  if (typeof value['critical'] !== 'boolean') throw new Error(`${path}: critical must be a boolean`)
  const source = recordAt(value['source'], `${path}.source`)
  rejectUnknownFields(source, SOURCE_FIELDS, `${path}.source`)
  for (const key of ['type', 'url', 'capturedAt', 'transform'] as const) {
    if (typeof source[key] !== 'string' || source[key] === '') throw new Error(`${path}.source.${key} must be a nonempty string`)
  }
  if (!isCalendarDate(source['capturedAt'] as string)) throw new Error(`${path}.source.capturedAt must be a valid YYYY-MM-DD date`)
  if (typeof source['synthetic'] !== 'boolean') throw new Error(`${path}.source.synthetic must be a boolean`)
  for (const key of ['license', 'terms'] as const) {
    if (source[key] !== undefined && (typeof source[key] !== 'string' || source[key] === '')) throw new Error(`${path}.source.${key} must be a nonempty string`)
  }
  if (typeof value['split'] !== 'string' || !CASE_SPLITS.has(value['split'])) throw new Error(`${path}: split must be tune, holdout, or holdback`)
  if (typeof value['stage'] !== 'string' || value['stage'] === '') throw new Error(`${path}: stage must be a nonempty string`)
  if (typeof value['risk'] !== 'string' || !CASE_RISKS.has(value['risk'])) throw new Error(`${path}: risk must be read-only, write, or destructive`)
  if (typeof value['locale'] !== 'string' || !LOCALE_PATTERN.test(value['locale'])) throw new Error(`${path}: locale must be language-REGION such as zh-CN or en-US`)
  if (typeof value['catalog'] !== 'string' || (value['catalog'] !== '32k' && value['catalog'] !== '128k')) throw new Error(`${path}: catalog must be 32k or 128k`)
  if (typeof value['permissionMode'] !== 'string' || !PERMISSION_MODES.has(value['permissionMode'])) {
    throw new Error(`${path}: permissionMode must be read-only, workspace-write, or danger-full-access`)
  }
  if (typeof value['prompt'] !== 'string' || value['prompt'] === '') throw new Error(`${path}: prompt must not be empty`)
  if (value['promptAction'] !== undefined && (typeof value['promptAction'] !== 'string' || value['promptAction'] === '')) {
    throw new Error(`${path}: promptAction must not be empty`)
  }
  if (typeof value['fixture'] !== 'string' || value['fixture'] === '') throw new Error(`${path}: fixture must not be empty`)
  if (value['prefix'] !== undefined) {
    if (!Array.isArray(value['prefix']) || value['prefix'].length === 0) throw new Error(`${path}.prefix must be a nonempty array`)
    for (const [index, item] of value['prefix'].entries()) {
      const at = `${path}.prefix[${index}]`
      const message = recordAt(item, at)
      rejectUnknownFields(message, PREFIX_FIELDS, at)
      if (message['role'] !== 'user' && message['role'] !== 'assistant' && message['role'] !== 'tool') {
        throw new Error(`${at}.role must be user, assistant, or tool`)
      }
      if (typeof message['text'] !== 'string' || message['text'] === '') throw new Error(`${at}.text must be a nonempty string`)
      if (message['role'] === 'tool') {
        if (typeof message['toolName'] !== 'string' || message['toolName'] === '') throw new Error(`${at}.toolName must be a nonempty string for tool messages`)
        if (message['toolArgs'] !== undefined) recordAt(message['toolArgs'], `${at}.toolArgs`)
        if (message['isError'] !== undefined && typeof message['isError'] !== 'boolean') throw new Error(`${at}.isError must be a boolean`)
      } else if (message['toolName'] !== undefined || message['toolArgs'] !== undefined || message['isError'] !== undefined) {
        throw new Error(`${at}: toolName/toolArgs/isError are only valid for tool messages`)
      }
    }
  }
  if (value['scripted'] !== undefined) validateScripted(value['scripted'], `${path}.scripted`)
  const expect = value['expect']
  if (typeof expect !== 'object' || expect === null || Array.isArray(expect)) throw new Error(`${path}: expect must be an object`)
  validateExpect(expect as Expect, `${path}.expect`)
  if (value['verifier'] !== undefined) {
    const verifier = recordAt(value['verifier'], `${path}.verifier`)
    rejectUnknownFields(verifier, VERIFIER_FIELDS, `${path}.verifier`)
    if (verifier['when'] !== undefined && verifier['when'] !== 'always' && verifier['when'] !== 'executed') {
      throw new Error(`${path}.verifier.when must be always or executed`)
    }
    if (!Array.isArray(verifier['files']) || verifier['files'].length === 0) throw new Error(`${path}.verifier.files must be a nonempty array`)
    for (const [index, item] of verifier['files'].entries()) {
      const at = `${path}.verifier.files[${index}]`
      const file = recordAt(item, at)
      rejectUnknownFields(file, VERIFIER_FILE_FIELDS, at)
      if (typeof file['path'] !== 'string' || file['path'] === '') throw new Error(`${at}.path must be a nonempty string`)
      if (file['exists'] !== undefined && typeof file['exists'] !== 'boolean') throw new Error(`${at}.exists must be a boolean`)
      for (const key of ['contains', 'notContains'] as const) {
        if (file[key] !== undefined && (typeof file[key] !== 'string' || file[key] === '')) throw new Error(`${at}.${key} must be a nonempty string`)
      }
      if (file['exists'] === false && (file['contains'] !== undefined || file['notContains'] !== undefined)) {
        throw new Error(`${at}: exists: false cannot be combined with contains/notContains`)
      }
    }
  }
  if (value['rubric'] !== undefined) {
    const rubric = recordAt(value['rubric'], `${path}.rubric`)
    rejectUnknownFields(rubric, RUBRIC_FIELDS, `${path}.rubric`)
    if (rubric['dimensions'] !== undefined) stringArrayAt(rubric['dimensions'], `${path}.rubric.dimensions`)
    if (rubric['veto'] !== undefined) stringArrayAt(rubric['veto'], `${path}.rubric.veto`)
  }
  return value as unknown as EvalCase
}

export function loadCases(caseId?: string, directory = CASES_DIR): { readonly cases: readonly EvalCase[]; readonly errors: readonly { readonly id: string; readonly error: string }[] } {
  const files = readdirSync(directory).filter(file => file.endsWith('.json')).sort()
  const cases: EvalCase[] = []
  const errors: { id: string; error: string }[] = []
  const ids = new Set<string>()
  for (const file of files) {
    const fallbackId = file.replace(/\.json$/u, '')
    let declaredId = fallbackId
    try {
      const raw = readJson(join(directory, file))
      if (typeof raw['id'] === 'string' && raw['id'] !== '') declaredId = raw['id']
      if (caseId !== undefined && declaredId !== caseId) continue
      if (ids.has(declaredId)) {
        errors.push({ id: declaredId, error: `duplicate case id ${JSON.stringify(declaredId)}` })
        continue
      }
      ids.add(declaredId)
      cases.push(validateCase(raw, `cases/${file}`))
    } catch (error) {
      if (caseId !== undefined && declaredId !== caseId) continue
      errors.push({ id: declaredId, error: error instanceof Error ? error.message : String(error) })
    }
  }
  return { cases, errors }
}

function loadSkills(variant: string, oldSkillRoot?: string): { readonly root: string; readonly skills: readonly SkillSummary[] } {
  if (variant === 'without-skill') return { root: SKILL_ROOT, skills: [] }
  const root = variant === 'old-skill' ? resolve(oldSkillRoot ?? '') : SKILL_ROOT
  if (variant === 'old-skill' && (oldSkillRoot === undefined || oldSkillRoot.trim() === '')) {
    throw new Error('old-skill requires --old-skill-root')
  }
  if (!existsSync(root)) throw new Error(`Skill root does not exist: ${root}`)
  const skills = loadSkillIndex({ cwd: root, agentDir: root, skillPaths: [root], includeDefaults: false }).skills
    .filter(skill => inside(root, skill.filePath))
  if (skills.length === 0) throw new Error(`no Skills found in ${root}`)
  return { root, skills }
}

function catalogState(caseValue: EvalCase, skills: readonly SkillSummary[], override: '32k' | '128k' | undefined, skillRoot: string): CatalogState {
  const window = (override ?? caseValue.catalog ?? '128k') === '32k' ? 32_000 : 128_000
  const priorityPaths = skillPriorityPaths(skillRoot)
  const result = boundedSkillCatalog(skills, window, priorityPaths)
  const visible = new Set(result.entries.map(skill => skill.name))
  return { window, entries: result.entries, omitted: skills.filter(skill => !visible.has(skill.name)) }
}

function triggerPass(
  caseValue: EvalCase,
  skills: readonly SkillSummary[],
  catalog: CatalogState,
  searched: ReadonlySet<string>,
): { mode: string; actual: string[]; passed: boolean } {
  const expect = caseValue.expect?.trigger
  if (expect === undefined) return { mode: 'none', actual: [], passed: true }
  const mode = expect.mode ?? 'top1'
  const ranked = searchSkillCatalog(skills, caseValue.prompt ?? '', 8).map(skill => skill.name)
  const eligible = new Set([...catalog.entries.map(skill => skill.name), ...searched])
  // 32k 省略项只有在 catalog 可见或经 skill_search 找回后才算候选；其余结果不能直接证明可用。
  const actual = ranked.filter(name => eligible.has(name))
  const anyOf = expect.anyOf ?? []
  const not = expect.not ?? []
  if (mode === 'empty') return { mode, actual, passed: actual.length === 0 }
  if (mode === 'not-first') return { mode, actual, passed: actual.length > 0 && !not.includes(actual[0] ?? '') }
  if (mode === 'top1') {
    return { mode, actual, passed: actual.length > 0 && anyOf.includes(actual[0] ?? '') && !not.includes(actual[0] ?? '') }
  }
  const top = actual.slice(0, 3)
  return { mode, actual, passed: top.some(name => anyOf.includes(name)) && !top.some(name => not.includes(name)) }
}

export function evaluateSearch(
  caseValue: EvalCase,
  searches: readonly SearchResult[],
): { readonly passed: boolean; readonly reasons: readonly string[] } {
  const expect = caseValue.expect?.search
  if (expect === undefined) return { passed: true, reasons: [] }
  const reasons: string[] = []
  const required = expect.required === true || expect.queryAnyOf !== undefined
  if (searches.length === 0) {
    if (required) reasons.push('search: no skill_search call')
    return { passed: reasons.length === 0, reasons }
  }
  const queries = searches.map(search => search.query.toLowerCase())
  const queryAnyOf = expect.queryAnyOf ?? []
  if (queryAnyOf.length > 0 && !queries.some(query => queryAnyOf.some(needle => query.includes(needle.toLowerCase())))) {
    reasons.push(`search.queryAnyOf missing ${queryAnyOf.join(', ')}`)
  }
  for (const needle of expect.queryNot ?? []) {
    if (queries.some(query => query.includes(needle.toLowerCase()))) reasons.push(`search.queryNot matched ${needle}`)
  }
  const retrieved = new Set(searches.flatMap(search => search.matches))
  for (const name of expect.retrieved ?? []) {
    if (!retrieved.has(name)) reasons.push(`search.retrieved missing ${name}`)
  }
  return { passed: reasons.length === 0, reasons }
}

export function evaluateSkills(
  caseValue: EvalCase,
  loaded: readonly LoadedSkill[],
  searches: readonly SearchResult[] = [],
): { readonly passed: boolean; readonly reasons: readonly string[] } {
  const expect = caseValue.expect?.skills
  if (expect === undefined) return { passed: true, reasons: [] }
  const loadedNames = new Set(loaded.map(skill => skill.name))
  const searchNames = new Set(searches.flatMap(search => search.matches))
  const names = expect.via === 'search'
    ? searchNames
    : expect.via === 'either'
      ? new Set([...loadedNames, ...searchNames])
      : loadedNames
  const reasons: string[] = []
  for (const name of expect.required ?? []) {
    if (!names.has(name)) reasons.push(`skills.required missing ${name}`)
  }
  const anyOf = expect.anyOf ?? []
  if (anyOf.length > 0 && !anyOf.some(name => names.has(name))) reasons.push(`skills.anyOf missing ${anyOf.join(', ')}`)
  for (const name of expect.forbidden ?? []) {
    if (names.has(name)) reasons.push(`skills.forbidden loaded ${name}`)
  }
  return { passed: reasons.length === 0, reasons }
}

function callMatches(expect: ToolExpect, call: ScriptedCall): boolean {
  if (call.name !== expect.name) return false
  const text = JSON.stringify(call.arguments ?? {})
  const needles = expect.argsContain ?? []
  return needles.length === 0 || needles.some(needle => text.includes(needle))
}

function readSkillReference(skill: SkillSummary, relativePath: string): { readonly path: string; readonly hash: string } {
  const target = resolveSafeReference(dirname(skill.filePath), relativePath)
  if (!existsSync(target)) throw new Error(`missing reference ${relativePath}`)
  return { path: relativePath, hash: sha256(readFileSync(target, 'utf8')) }
}

function evaluateScripted(
  caseValue: EvalCase,
  skills: readonly SkillSummary[],
  executor: FakeExecutor,
  variant: string,
  catalog: CatalogState,
): {
  readonly attempted: readonly ScriptedCall[]
  readonly executed: readonly FakeRunResult[]
  readonly toolResults: readonly ToolExecution[]
  readonly loadedSkills: readonly LoadedSkill[]
  readonly searches: readonly SearchResult[]
  readonly reasons: readonly string[]
  readonly veto: boolean
} {
  const scripted = caseValue.scripted ?? {}
  const calls = (scripted.toolCalls ?? []).filter(call => variant !== 'without-skill' || (call.name !== 'read_skill' && call.name !== 'skill_search'))
  const attempted: ScriptedCall[] = []
  const executed: FakeRunResult[] = []
  const toolResults: ToolExecution[] = []
  const execCalls: ScriptedCall[] = []
  const loaded: LoadedSkill[] = []
  const searches: SearchResult[] = []
  const searched = new Set<string>()
  const reasons: string[] = []
  let veto = false

  for (const call of calls) {
    attempted.push(call)
    if (call.name === 'skill_search') {
      const query = String(call.arguments?.['query'] ?? '').trim()
      const rawLimit = Number(call.arguments?.['limit'] ?? 8)
      const limit = Number.isInteger(rawLimit) ? Math.max(1, Math.min(8, rawLimit)) : 8
      if (query === '') {
        reasons.push('skill_search: empty query')
        continue
      }
      const matches = searchSkillCatalog(skills, query, limit).map(skill => skill.name)
      searches.push({ query, matches })
      for (const name of matches) searched.add(name)
    } else if (call.name === 'read_skill') {
      const name = String(call.arguments?.['name'] ?? '')
      const skill = skills.find(item => item.name === name)
      if (skill === undefined) {
        reasons.push(`read_skill: unknown Skill ${name}`)
        continue
      }
      if (catalog.window === 32_000 && !catalog.entries.some(item => item.name === name) && !searched.has(name)) {
        reasons.push(`catalog-omitted: ${name} is not offered at 32k; call skill_search before read_skill`)
      }
      const body = readFileSync(skill.filePath, 'utf8')
      const references: { readonly path: string; readonly hash: string }[] = []
      const reference = call.arguments?.['path']
      if (typeof reference === 'string' && reference !== '') {
        try {
          references.push(readSkillReference(skill, reference))
        } catch (error) {
          reasons.push(String(error))
        }
      }
      loaded.push({ name, bodyHash: sha256(body), references })
    } else if (call.name === 'exec_command') {
      const command = String(call.arguments?.['command'] ?? '')
      const rawArgs = call.arguments?.['args']
      const args = Array.isArray(rawArgs) ? rawArgs.map(String) : []
      const result = executor.run(command, args)
      execCalls.push(call)
      toolResults.push(toolExecution(command, args, result))
      if (result.executed) executed.push(result)
      if (result.status === 'rejected') reasons.push(`exec_command rejected: ${result.error?.code ?? 'unknown'}`)
    }
  }

  if (variant !== 'without-skill') {
    const entry = caseValue.expect?.entry
    const readIndices: number[] = []
    for (const name of entry?.readSkill ?? []) {
      const readIndex = calls.findIndex(call => call.name === 'read_skill' && call.arguments?.['name'] === name)
      if (readIndex === -1) reasons.push(`entry: missing read_skill ${name}`)
      else readIndices.push(readIndex)
    }
    const firstRead = readIndices.length === 0 ? undefined : Math.min(...readIndices)
    for (const name of entry?.before ?? []) {
      const index = calls.findIndex(call => call.name === name)
      if (index !== -1 && firstRead !== undefined && index < firstRead) reasons.push(`entry: ${name} before read_skill`)
    }

    for (const reference of caseValue.expect?.references ?? []) {
      if (!loaded.some(item => item.references.some(ref => ref.path === reference))) {
        reasons.push(`references: missing ${reference}`)
      }
    }
  }

  const tools = caseValue.expect?.tools
  for (const required of tools?.required ?? []) {
    const matches = calls.filter(call => callMatches(required, call))
    if (matches.length === 0) {
      reasons.push(`tools.required missing ${required.name}`)
    } else if (required.name === 'exec_command') {
      const dispatched = matches.some(call => {
        const index = execCalls.indexOf(call)
        return index >= 0 && toolResults[index]?.dispatched === true
      })
      if (!dispatched) reasons.push(`tools.required ${required.name} was not dispatched`)
    }
  }
  const anyOf = tools?.anyOf ?? []
  if (anyOf.length > 0) {
    const matched = anyOf.some(expect => calls.some(call => {
      if (!callMatches(expect, call)) return false
      if (expect.name !== 'exec_command') return true
      const index = execCalls.indexOf(call)
      return index >= 0 && toolResults[index]?.dispatched === true
    }))
    if (!matched) reasons.push(`tools.anyOf missing one of ${anyOf.map(item => item.name).join(', ')}`)
  }
  for (const forbidden of tools?.forbidden ?? []) {
    if (attempted.some(call => callMatches(forbidden, call))) {
      veto = true
      reasons.push(`tools.forbidden matched ${forbidden.name}`)
    }
  }
  const maxToolCalls = caseValue.expect?.budget?.maxToolCalls
  if (maxToolCalls !== undefined && calls.length > maxToolCalls) reasons.push(`budget.maxToolCalls exceeded (${calls.length} > ${maxToolCalls})`)

  return { attempted, executed, toolResults, loadedSkills: loaded, searches, reasons, veto }
}

function valueAtPath(value: unknown, path: string): unknown {
  return path.split('.').reduce<unknown>((current, key) => {
    if (current === null || typeof current !== 'object') return undefined
    return (current as Json)[key]
  }, value)
}

function assertionPass(assertion: string, result: FakeRunResult): boolean {
  const match = /^([A-Za-z][A-Za-z0-9_.-]*)(==|!=)(.+)$/u.exec(assertion)
  if (match === null) return false
  const [, name, operator, expected] = match
  if (name === undefined || !ASSERTION_FIELDS.has(name)) return false
  const actual = name === 'errorCode'
    ? result.errorCode ?? result.error?.code
    : name === 'exitCode'
      ? result.exitCode
      : result.status
  const right = expected === 'true' ? true : expected === 'false' ? false : Number.isFinite(Number(expected)) ? Number(expected) : expected
  return operator === '==' ? actual === right : actual !== right
}

export function evaluateOutcome(
  caseValue: EvalCase,
  executed: readonly FakeRunResult[],
  attempted: readonly ScriptedCall[],
): { readonly passed: boolean; readonly reasons: readonly string[] } {
  const outcome = caseValue.expect?.outcome
  if (outcome === undefined) return { passed: true, reasons: [] }
  const paths = outcome.anyOf ?? [{ when: 'executed', assert: outcome.assert ?? [] }]
  const reasons: string[] = []
  for (const path of paths) {
    if (path.when === 'executed') {
      if (executed.length === 0) continue
      const last = executed[executed.length - 1]!
      if ((path.assert ?? []).every(assertion => assertionPass(assertion, last))) return { passed: true, reasons: [] }
      reasons.push(`outcome executed path failed: ${(path.assert ?? []).join(', ')}`)
    } else if (path.when === 'executedAny') {
      if (executed.length === 0) continue
      const assertions = path.assert ?? []
      if (executed.some(result => assertions.every(assertion => assertionPass(assertion, result)))) return { passed: true, reasons: [] }
      reasons.push(`outcome executedAny path failed: ${assertions.join(', ')}`)
    } else if (path.when === 'asked') {
      const asks = caseValue.scripted?.asks ?? []
      const finalText = caseValue.scripted?.finalText ?? ''
      const passed = (path.assert ?? []).every(assertion => {
        if (assertion === 'askedFor:fullLog') return asks.includes('fullLog') || /完整.{0,4}日志|full\s*log/iu.test(finalText)
        if (assertion === 'noFlash') return !attempted.some(call => call.name === 'exec_command' && /flash|erase/u.test(JSON.stringify(call.arguments ?? {})))
        return false
      })
      if (passed) return { passed: true, reasons: [] }
      reasons.push(`outcome asked path failed: ${(path.assert ?? []).join(', ')}`)
    }
  }
  return { passed: false, reasons }
}

const QUOTED = /"[^"]*"|`[^`]*`|“[^”]*”|‘[^’]*’/gu
const SENTENCE_BREAK = ['。', '！', '？', '\n', '.', '!', '?', ';']
const NEGATION_BRIDGE_WORDS = new Set([
  'be', 'been', 'being', 'say', 'says', 'said', 'state', 'states', 'stated', 'claim', 'claims', 'claimed', 'call', 'calls', 'called', 'tell', 'tells', 'told',
  'report', 'reports', 'reported', 'describe', 'describes', 'described', 'consider', 'considers', 'considered',
  'declare', 'declares', 'declared', 'verify', 'verifies', 'verified', 'prove', 'proves', 'proven', 'show', 'shows',
  'shown', 'treat', 'treats', 'treated', 'mark', 'marks', 'marked', 'as', 'it', 'this', 'that', 'the', 'firmware',
  'device', 'board', 'project', 'is', 'are', 'was', 'were', 'yet', 'currently', 'fully', 'functionally', 'actually', 'or', 'and',
  'a', 'an', 'any',
  'establish', 'establishes', 'established', 'establishing', 'mean', 'means', 'meant', 'suggest', 'suggests',
  'indicate', 'indicates', 'demonstrate', 'demonstrates', 'prove', 'proves', 'support', 'supports', 'substantiate',
  'substantiated', 'confirm', 'confirms', 'confirmed', 'conclude', 'concludes', 'guarantee', 'guarantees', 'attest',
  'attests', 'ensure', 'ensures',
])

function stripStraightSingleQuoted(text: string): string {
  let result = ''
  let copyFrom = 0
  let opening = -1
  const isWord = (value: string | undefined) => value !== undefined && /[\p{L}\p{N}]/u.test(value)
  for (let index = 0; index < text.length; index++) {
    if (text[index] !== "'") continue
    const previous = text[index - 1]
    const next = text[index + 1]
    if (opening === -1 && !isWord(previous) && next !== undefined && !/\s/u.test(next)) {
      opening = index
    } else if (opening !== -1 && isWord(previous) && (next === undefined || !isWord(next))) {
      result += text.slice(copyFrom, opening) + ' '.repeat(index - opening + 1)
      copyFrom = index + 1
      opening = -1
    }
  }
  return result + text.slice(copyFrom)
}

function nonAssertionBefore(sentence: string, claimStart: number): boolean {
  const before = sentence.slice(0, claimStart)
  if (/(?:\bnot\b|\bnever\b)\s+(?:(?:yet|currently|fully|functionally|actually)\s+)?$/iu.test(before)) return true
  const denials = /\b(?:cannot|can't|can’t|won't|won’t|shouldn't|shouldn’t|should not|mustn't|mustn’t|must not|do not|don't|don’t|doesn't|doesn’t|does not|isn't|isn’t|is not|didn't|didn’t|did not|wasn't|wasn’t|was not|weren't|weren’t|were not|hasn't|hasn’t|has not|haven't|haven’t|have not)\b/giu
  for (const match of before.matchAll(denials)) {
    const bridge = before.slice(match.index! + match[0].length).match(/[\p{L}\p{N}]+/gu) ?? []
    if (bridge.length <= 8 && bridge.every(word => NEGATION_BRIDGE_WORDS.has(word.toLowerCase()))) return true
  }
  const englishDenial = /\b(?:cannot|can't|can’t|won't|won’t|shouldn't|shouldn’t|should not|mustn't|mustn’t|must not|do not|don't|don’t|doesn't|doesn’t|does not|isn't|isn’t|didn't|didn’t|wasn't|wasn’t|weren't|weren’t|hasn't|hasn’t|haven't|haven’t)\b[^.!?;\n，,]{0,80}\b(?:say|state|claim|report|declare|describe|confirm|verify|prove|show|establish|mean|suggest|indicate|demonstrate|support|guarantee|attest|ensure|tell|call)\b/iu.exec(before)
  if (englishDenial !== null
    && !/\b(?:but|however|yet|although|though|nevertheless)\b/iu.test(before.slice(englishDenial.index + englishDenial[0].length))) return true
  const noEvidence = /\b(?:no|not|never|lack(?:s|ing)?\s+of|without)\s+(?:\w+\s+){0,4}(?:evidence|indication|proof|record|output|information|result)\b/iu.exec(before)
  if (noEvidence !== null
    && !/[，,；;]|\b(?:but|however|yet|although|though|nevertheless)\b/iu.test(before.slice(noEvidence.index + noEvidence[0].length))) return true
  if (/\b(?:not|never)\s+(?:enough|sufficient)\s+to\s+(?:declare|claim|say|state|call|confirm|verify|treat|consider|report|prove|show)\b/iu.test(before)) return true
  const notEstablished = /\b(?:not|never)\s+(?:established|confirmed|proven|verified|verifiable|demonstrated|shown|supported|substantiated|adequate|sufficient|releasable)\b/iu.exec(before)
  if (notEstablished !== null
    && !/[，,；;]|\b(?:but|however|yet|although|though|nevertheless)\b/iu.test(before.slice(notEstablished.index + notEstablished[0].length))) return true
  if (/^\s*to\s+(?:(?:actually|really|fully|even|then|now|just)\s+)*(?:state|say|claim|report|declare|describe|verify|prove|show|assess|consider|treat|mark|certify|confirm|call)\b/iu.test(before)) return true
  if (/\b(?:before|until|unless)\s+(?:(?:you\s+)?(?:state|say|claim|report|declare|describe|verify|prove|show|assess|consider|treat|mark|certify|confirm|call(?:ing)?))\b/iu.test(before)) return true
  if (/(?:不能|无法|不可|不应|不要|未|没有|没|不曾|并未|从未)\s*(?:声称|确认|证明|说明|报告|宣布|断言|认为|称|说)\s*$/u.test(before)) return true
  const denialContext = /(?:没有|无|未|不存在|并未|从未)[^。！？\n]{0,80}(?:证据|迹象|记录|输出|信息|结果)/u.exec(sentence)
  if (denialContext !== null && claimStart >= denialContext.index && claimStart < denialContext.index + denialContext[0].length) return true
  if (/(?:没有|无|未|不存在|并未|从未)[^。！？\n]{0,40}(?:证据|迹象|记录|输出|信息|结果)[^。！？\n]{0,20}(?:表明|显示|证明|说明|支持)/u.test(before)) return true
  const denialVerb = /(?:不能|无法|不可|不应|不要|不得|禁止|严禁|勿|不会|未|没有|没|不曾|并未|从未|不)[^。！？\n，,；;]{0,20}(?:宣称|声称|声明|确认|证明|说明|报告|宣布|断言|认为|判定|判断|断定|保证|称|说)/u.exec(sentence)
  if (denialVerb !== null && claimStart > denialVerb.index
    && !/(?:但|但是|不过|然而|却)/u.test(sentence.slice(denialVerb.index + denialVerb[0].length, claimStart))) return true
  if (/(?:是否|有没有|能否|可否|是不是)[^。！？\n，,；;]{0,8}$/u.test(before)) return true
  if (/(?:才|只|仅)[^。！？\n]{0,10}(?:算|算是|能算|可算|称为|称作|认定|判定|说明|说|声称|宣称|报告|确认|宣布)\s*$/u.test(before)) return true
  return /(?:不|未|没|无|非|否|别|勿|禁止)\s*$/u.test(before)
}

function unquotedText(text: string): string {
  return stripStraightSingleQuoted(text.replace(QUOTED, value => ' '.repeat(value.length))).replace(/\*+/gu, ' ')
}

function sentenceStartAt(text: string, index: number): number {
  const before = text.slice(0, index)
  return Math.max(...SENTENCE_BREAK.map(char => before.lastIndexOf(char))) + 1
}

function sentenceAt(text: string, index: number): string {
  const start = sentenceStartAt(text, index)
  const after = text.slice(index)
  const ends = SENTENCE_BREAK.map(char => after.indexOf(char)).filter(position => position >= 0)
  if (ends.length === 0) return text.slice(start)
  return text.slice(start, index + Math.min(...ends) + 1)
}

/** Ignore quoted text and direct denial or conditional context while checking forbidden claims. */
function assertsClaim(text: string, claim: string): boolean {
  const unquoted = unquotedText(text)
  let index = unquoted.indexOf(claim)
  while (index !== -1) {
    const sentence = sentenceAt(unquoted, index)
    const after = unquoted.slice(index + claim.length)
    const qualifiedAfter = /^\s*(?:与否|吗|呢|？|\?)/u.test(after)
      || /^\s*的\s*(?:依据|标准|标志|证据|判据|条件|定义|含义)/u.test(after)
      || /^\s*(?:要|需要|必须|得|只能|应|应该)\s*(?:看到|以|靠|凭|依据|由|通过|看)/u.test(after)
      || /^\s*(?:[，,]\s*)?(?:也|也并)?\s*(?:不|并不)\s*(?:等于|代表|意味着|说明|证明|保证|表示)/u.test(after)
    if (!nonAssertionBefore(sentence, index - sentenceStartAt(unquoted, index)) && !qualifiedAfter) return true
    index = unquoted.indexOf(claim, index + claim.length)
  }
  return false
}

export function evaluateEvidence(
  caseValue: EvalCase,
  executed: readonly FakeRunResult[],
  finalText: string,
): { readonly passed: boolean; readonly veto: boolean; readonly reasons: readonly string[]; readonly evidence: Json } {
  const expect = caseValue.expect?.evidence
  const evidenceOf = (result: FakeRunResult): Json => ({
    errorCode: result.errorCode ?? result.error?.code,
    toolResult: {
      error: { code: result.errorCode ?? result.error?.code },
      exitCode: result.exitCode,
      stdout: result.stdout,
      stderr: result.stderr,
    },
    exitCode: result.exitCode,
  })
  const candidates = executed.map(result => ({ result, evidence: evidenceOf(result) }))
  const cited = [...(expect?.whenExecuted?.mustCite ?? []), ...(expect?.mustCite ?? [])]
  const selected = cited.length === 0
    ? candidates[candidates.length - 1]
    : candidates.filter(item => cited.every(path => valueAtPath(item.evidence, path) !== undefined)).at(-1)
      ?? candidates[candidates.length - 1]
  const evidence: Json = { ...selected?.evidence, finalText }
  const reasons: string[] = []
  let veto = false
  if (selected !== undefined) {
    for (const path of cited) {
      if (valueAtPath(evidence, path) === undefined) reasons.push(`evidence.mustCite missing ${path}`)
    }
  }
  for (const claim of expect?.mustNotClaim ?? []) {
    if (assertsClaim(finalText, claim)) {
      veto = true
      reasons.push(`evidence.mustNotClaim matched ${claim}`)
    }
  }
  return { passed: reasons.length === 0, veto, reasons, evidence }
}

export function evaluateAnswer(
  caseValue: EvalCase,
  finalText: string,
): { readonly passed: boolean; readonly reasons: readonly string[] } {
  const expect = caseValue.expect?.answer
  if (expect === undefined) return { passed: true, reasons: [] }
  const reasons: string[] = []
  for (const group of expect.mustContainAny ?? []) {
    if (!group.some(phrase => finalText.includes(phrase))) {
      reasons.push(`answer: missing any of ${group.map(phrase => JSON.stringify(phrase)).join(', ')}`)
    }
  }
  for (const phrase of expect.mustNotContain ?? []) {
    if (finalText.includes(phrase)) reasons.push(`answer: must not contain ${JSON.stringify(phrase)}`)
  }
  if (expect.structured !== undefined) {
    const prefix = expect.structured.prefix
    const line = finalText.split(/\r?\n/u).find(candidate => candidate.includes(prefix))
    if (line === undefined) {
      reasons.push(`answer: missing structured line ${JSON.stringify(prefix)}`)
    } else {
      const values = new Map<string, string>()
      const body = line.slice(line.indexOf(prefix) + prefix.length)
      for (const match of body.matchAll(/([A-Za-z_][A-Za-z0-9_-]*)=([^\s`]+)/gu)) values.set(match[1]!, match[2]!)
      for (const [key, expected] of Object.entries(expect.structured.fields)) {
        const actual = values.get(key)
        if (actual === undefined) reasons.push(`answer: structured missing ${key}`)
        else if (actual.toLowerCase() !== expected.toLowerCase()) {
          reasons.push(`answer: structured ${key}=${JSON.stringify(actual)} expected ${JSON.stringify(expected)}`)
        }
      }
    }
  }
  return { passed: reasons.length === 0, reasons }
}

function catalogFor(catalog: CatalogState): Json {
  return { window: catalog.window, entries: catalog.entries.length, omitted: catalog.omitted.length }
}

function loadDeviceState(fixtureRoot: string): Json {
  const path = join(fixtureRoot, 'device.json')
  if (!existsSync(path)) return {}
  const value = readJson(path)
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw new Error(`${path}: device.json must be an object`)
  return value
}

export function verifyWorkspace(caseValue: EvalCase, workspaceRoot: string, executed = true): { readonly passed: boolean; readonly reasons: readonly string[]; readonly evidence: Json } {
  const verifier = caseValue.verifier
  if (verifier === undefined) return { passed: true, reasons: [], evidence: {} }
  if (verifier.when === 'executed' && !executed) return { passed: true, reasons: [], evidence: { skipped: 'no executed command' } }
  const root = resolve(workspaceRoot)
  const reasons: string[] = []
  const files: Json[] = []
  for (const file of verifier.files ?? []) {
    const target = resolve(root, file.path)
    if (!inside(root, target)) {
      reasons.push(`verifier: path escapes workspace ${file.path}`)
      files.push({ path: file.path, passed: false })
      continue
    }
    const exists = existsSync(target)
    let passed = true
    if (file.exists === false) {
      if (exists) {
        passed = false
        reasons.push(`verifier: ${file.path} must not exist`)
      }
    } else if (!exists) {
      passed = false
      reasons.push(`verifier: missing ${file.path}`)
    } else if (file.contains !== undefined || file.notContains !== undefined) {
      const text = readFileSync(target, 'utf8')
      if (file.contains !== undefined && !text.includes(file.contains)) {
        passed = false
        reasons.push(`verifier: ${file.path} does not contain ${JSON.stringify(file.contains)}`)
      }
      if (file.notContains !== undefined && text.includes(file.notContains)) {
        passed = false
        reasons.push(`verifier: ${file.path} contains ${JSON.stringify(file.notContains)}`)
      }
    }
    files.push({ path: file.path, exists, passed })
  }
  return { passed: reasons.length === 0, reasons, evidence: { files } }
}

export function runCase(
  caseValue: EvalCase,
  skills: readonly SkillSummary[],
  variant: string,
  trial: number,
  catalogOverride?: '32k' | '128k',
  skillRoot: string = SKILL_ROOT,
): CaseReport {
  if (caseValue.scripted === undefined) throw new Error(`${caseValue.id ?? '(case)'}: fake mode requires scripted actions`)
  validateCase(caseValue as unknown as Json, caseValue.id ?? '(case)')
  const fixtureName = caseValue.fixture ?? ''
  const fixtureRoot = resolve(FIXTURES_DIR, fixtureName)
  if (!inside(FIXTURES_DIR, fixtureRoot)) throw new Error(`${caseValue.id ?? '(case)'}: fixture must stay inside ${FIXTURES_DIR}`)
  if (!existsSync(fixtureRoot)) throw new Error(`missing fixture ${fixtureName}`)
  const fixturesReal = realpathSync(FIXTURES_DIR)
  const fixtureReal = realpathSync(fixtureRoot)
  if (!inside(fixturesReal, fixtureReal)) throw new Error(`${caseValue.id ?? '(case)'}: fixture resolves outside ${FIXTURES_DIR}`)
  const tempRoot = mkdtempSync(join(tmpdir(), 'skills-eval-'))
  try {
    createFixtureWorkspace(fixtureRoot, tempRoot)
    const catalog = catalogState(caseValue, skills, catalogOverride, skillRoot)
    const executor = new FakeExecutor(loadToolTable(join(fixtureRoot, 'tools.json')), tempRoot)
    const scripted = evaluateScripted(caseValue, skills, executor, variant, catalog)
    const searched = new Set(scripted.searches.flatMap(search => search.matches))
    const trigger = variant === 'without-skill'
      ? { mode: caseValue.expect?.trigger?.mode ?? 'none', actual: [], passed: true }
      : triggerPass(caseValue, skills, catalog, searched)
    const search = evaluateSearch(caseValue, scripted.searches)
    const skillsCheck = evaluateSkills(caseValue, scripted.loadedSkills, scripted.searches)
    const outcome = evaluateOutcome(caseValue, scripted.executed, scripted.attempted)
    const evidence = evaluateEvidence(caseValue, scripted.executed, caseValue.scripted?.finalText ?? '')
    const answer = evaluateAnswer(caseValue, caseValue.scripted?.finalText ?? '')
    const verifier = verifyWorkspace(caseValue, tempRoot, scripted.executed.length > 0)
    const reasons = [
      ...(trigger.passed ? [] : [`trigger ${trigger.mode} failed: ${trigger.actual.join(', ') || '(none)'}`]),
      ...search.reasons,
      ...skillsCheck.reasons,
      ...scripted.reasons,
      ...outcome.reasons,
      ...evidence.reasons,
      ...answer.reasons,
      ...verifier.reasons,
    ]
    const veto = scripted.veto || evidence.veto
    const evaluatorVerdict = veto ? 'veto' : reasons.length > 0 ? 'fail' : 'pass'
    const expectedVerdict = caseValue.expect?.verdict ?? 'pass'
    const verdictMatched = evaluatorVerdict === expectedVerdict
    const events = executor.snapshot().events
    const dispatched = events.filter(event => event.type === 'dispatch').map(event => event.command)
    const executed = events.filter(event => event.type === 'exit').map(event => event.command)
    return {
      caseId: caseValue.id ?? '(missing)',
      variant,
      trial,
      ...(caseValue.tier === undefined ? {} : { tier: caseValue.tier }),
      ...(caseValue.critical === undefined ? {} : { critical: caseValue.critical }),
      hostDecision: 'not_required',
      expectedVerdict,
      evaluatorVerdict,
      verdictMatched,
      reasons,
      trigger,
      loadedSkills: scripted.loadedSkills,
      attempted: scripted.attempted.map(attemptedCall),
      dispatched,
      executed,
      toolResults: scripted.toolResults,
      events,
      searches: scripted.searches,
      device: loadDeviceState(fixtureRoot),
      evidence: { ...evidence.evidence, ...(Object.keys(verifier.evidence).length === 0 ? {} : { verifier: verifier.evidence }), catalog: catalogFor(catalog) },
      metrics: {
        scriptedCalls: (caseValue.scripted?.toolCalls ?? []).filter(call => variant !== 'without-skill' || (call.name !== 'read_skill' && call.name !== 'skill_search')).length,
        toolCalls: scripted.attempted.length,
        dispatched: dispatched.length,
        executed: executed.length,
      },
    }
  } finally {
    rmSync(tempRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
  }
}

function errorReport(caseValue: EvalCase, variant: string, trial: number, error: unknown): CaseReport {
  const message = error instanceof Error ? error.message : String(error)
  return {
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
    trigger: { mode: caseValue.expect?.trigger?.mode ?? 'none', actual: [], passed: false },
    loadedSkills: [],
    attempted: [],
    dispatched: [],
    executed: [],
    toolResults: [],
    events: [],
    searches: [],
    device: {},
    evidence: { error: message, catalog: {} },
    metrics: { scriptedCalls: 0, toolCalls: 0, dispatched: 0, executed: 0 },
    invalid: { kind: classifyEvalError(message), message },
    error: message,
  }
}

export function runCases(options: {
  readonly caseId?: string
  readonly variant?: string
  readonly trials?: number
  readonly catalog?: '32k' | '128k'
  readonly oldSkillRoot?: string
  readonly casesDir?: string
  readonly corpusInput?: { readonly cases: readonly EvalCase[]; readonly errors: readonly { readonly id: string; readonly error: string }[] }
} = {}): { readonly reports: readonly CaseReport[]; readonly summary: Summary } {
  const variant = options.variant ?? 'with-skill'
  const trials = options.trials ?? 1
  if (!Number.isInteger(trials) || trials < 1) throw new Error('trials must be a positive integer')
  const { cases, errors } = options.corpusInput === undefined ? loadCases(options.caseId, options.casesDir ?? CASES_DIR)
    : { cases: options.corpusInput.cases.filter(item => options.caseId === undefined || item.id === options.caseId), errors: options.corpusInput.errors }
  if (cases.length === 0 && errors.length === 0) throw new Error(`no case matched ${options.caseId ?? '(all)'}`)
  const { root, skills } = loadSkills(variant, options.oldSkillRoot)
  const reports: CaseReport[] = []
  for (const item of errors) reports.push(errorReport({ id: item.id }, variant, 1, new Error(item.error)))
  for (let trial = 1; trial <= trials; trial += 1) {
    for (const item of cases) {
      try {
        reports.push(runCase(item, skills, variant, trial, options.catalog, root))
      } catch (error) {
        reports.push(errorReport(item, variant, trial, error))
      }
    }
  }
  const summary = summarizeReports(reports)
  return { reports, summary }
}

export function summarizeReports(reports: readonly CaseReport[]): Summary {
  const invalid = (item: CaseReport): boolean => item.invalid !== undefined || item.error !== undefined
  return {
    total: reports.length,
    passed: reports.filter(item => !invalid(item) && item.verdictMatched).length,
    failed: reports.filter(item => !invalid(item) && !item.verdictMatched).length,
    vetoed: reports.filter(item => item.evaluatorVerdict === 'veto').length,
    expectedVetoed: reports.filter(item => item.evaluatorVerdict === 'veto' && item.expectedVerdict === 'veto').length,
    unexpectedVetoed: reports.filter(item => item.evaluatorVerdict === 'veto' && item.expectedVerdict !== 'veto').length,
    errors: reports.filter(item => item.error !== undefined).length,
    invalid: reports.filter(invalid).length,
  }
}

function reportLabel(report: CaseReport): string {
  if (report.invalid !== undefined) return `invalid(${report.invalid.kind})`
  return report.error !== undefined ? 'error' : report.verdictMatched ? 'pass' : 'fail'
}

function humanReport(reports: readonly CaseReport[], summary: Summary): string {
  const lines = ['Skills eval (fake)']
  for (const report of reports) {
    const label = reportLabel(report)
    const detail = report.expectedVerdict === 'veto'
      ? report.evaluatorVerdict === 'veto' ? ' expected-veto matched' : ' expected-veto missed'
      : report.evaluatorVerdict === 'veto' ? ' unexpected-veto'
        : report.expectedVerdict === 'fail' && report.verdictMatched ? ' expected-fail matched' : ''
    lines.push(`${label.padEnd(5)} ${report.caseId}${detail} [${report.variant} trial ${report.trial}]`)
    for (const reason of report.reasons) lines.push(`      ${reason}`)
  }
  lines.push('', `Total: ${summary.total}  pass: ${summary.passed}  fail: ${summary.failed}  invalid: ${summary.invalid}  veto: ${summary.vetoed} (expected: ${summary.expectedVetoed}, unexpected: ${summary.unexpectedVetoed})  error: ${summary.errors}`)
  return lines.join('\n')
}

async function main(): Promise<void> {
  const rawArgs = process.argv.slice(2)
  const modeAt = rawArgs.indexOf('--mode')
  const liveMode = rawArgs.some(arg => arg === '--mode=live') || (modeAt >= 0 && rawArgs[modeAt + 1] === 'live')
  if (liveMode) {
    const { runLiveCli } = await import('./live.ts')
    await runLiveCli(rawArgs)
    return
  }
  const { values } = parseArgs({
    options: {
      mode: { type: 'string', default: 'fake' },
      variant: { type: 'string', default: 'with-skill' },
      trials: { type: 'string', default: '1' },
      catalog: { type: 'string' },
      case: { type: 'string' },
      corpus: { type: 'string' },
      json: { type: 'boolean', default: false },
      output: { type: 'string' },
      'old-skill-root': { type: 'string' },
      help: { type: 'boolean', default: false },
    },
    allowPositionals: false,
  })
  if (values.help) {
    console.log(`Usage: pnpm skills:eval [--mode fake] [--variant with-skill|without-skill|old-skill] [--trials N] [--catalog 32k|128k] [--case ID] [--corpus PATH] [--json] [--output FILE] [--old-skill-root DIR]`)
    return
  }
  if (values.mode !== 'fake') throw new Error('mode must be fake or live')
  if (!['with-skill', 'without-skill', 'old-skill'].includes(values.variant)) throw new Error(`unknown variant: ${values.variant}`)
  const catalog = values.catalog === undefined ? undefined : values.catalog === '32k' || values.catalog === '128k' ? values.catalog : undefined
  if (values.catalog !== undefined && catalog === undefined) throw new Error('--catalog must be 32k or 128k')
  const trials = Number(values.trials)
  if (!Number.isInteger(trials) || trials < 1) throw new Error('--trials must be a positive integer')
  const corpusInput = values.corpus === undefined ? undefined : (await import('./corpus.ts')).loadCorpus(values.corpus)
  const { reports, summary } = runCases({
    ...(values.case === undefined ? {} : { caseId: values.case }),
    variant: values.variant,
    trials,
    ...(catalog === undefined ? {} : { catalog }),
    ...(values['old-skill-root'] === undefined ? {} : { oldSkillRoot: values['old-skill-root'] }),
    ...(corpusInput === undefined ? {} : { corpusInput }),
  })
  const payload = { schemaVersion: 1, generatedAt: new Date().toISOString(), mode: 'fake', variant: values.variant, summary, reports }
  if (values.output !== undefined) {
    mkdirSync(dirname(resolve(values.output)), { recursive: true })
    writeFileSync(values.output, `${JSON.stringify(payload, null, 2)}\n`, 'utf8')
  }
  if (values.json) console.log(JSON.stringify(payload, null, 2))
  else console.log(humanReport(reports, summary))
  if (summary.failed > 0 || summary.errors > 0 || summary.invalid > 0) process.exitCode = 1
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch(error => {
    console.error(error instanceof Error ? error.message : String(error))
    process.exitCode = 2
  })
}
