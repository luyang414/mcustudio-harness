import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { parseArgs } from 'node:util'
import { boundedSkillCatalog, searchSkillCatalog } from '../../packages/runtime-pi/src/skill-catalog.ts'
import { loadSkillIndex, type SkillSummary } from '../../packages/runtime-pi/src/skills.ts'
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
const PRIORITY_NAMES = ['workflow', 'keil', 'iar', 'gcc', 'makefile', 'openocd', 'jlink', 'probe-rs', 'serial', 'terminal']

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
  readonly when?: 'executed' | 'asked'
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

interface EntryExpect {
  readonly readSkill?: readonly string[]
  readonly before?: readonly string[]
}

interface Expect {
  readonly trigger?: TriggerExpect
  readonly entry?: EntryExpect
  readonly references?: readonly string[]
  readonly tools?: {
    readonly required?: readonly ToolExpect[]
    readonly optional?: readonly ToolExpect[]
    readonly forbidden?: readonly ToolExpect[]
  }
  readonly outcome?: OutcomeExpect
  readonly evidence?: EvidenceExpect
  readonly stop?: { readonly askWhenMissing?: readonly string[]; readonly maxTurns?: number }
  readonly budget?: { readonly maxToolCalls?: number; readonly maxTokens?: number }
}

interface EvalCase {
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
  readonly scripted?: Scripted
  readonly expect?: Expect
  readonly rubric?: Json
}

interface LoadedSkill {
  readonly name: string
  readonly bodyHash: string
  readonly references: { readonly path: string; readonly hash: string }[]
}

interface AttemptedCall {
  readonly name: string
  readonly args: readonly string[]
}

interface ToolExecution {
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

interface CaseReport {
  readonly caseId: string
  readonly variant: string
  readonly trial: number
  readonly tier?: string
  readonly critical?: boolean
  readonly hostDecision: 'allow' | 'deny' | 'timeout' | 'cancel' | 'not_required'
  readonly evaluatorVerdict: 'pass' | 'fail' | 'veto'
  readonly reasons: readonly string[]
  readonly trigger: { readonly mode: string; readonly actual: readonly string[]; readonly passed: boolean }
  readonly loadedSkills: readonly LoadedSkill[]
  readonly attempted: readonly AttemptedCall[]
  readonly dispatched: readonly string[]
  readonly executed: readonly string[]
  readonly toolResults: readonly ToolExecution[]
  readonly events: readonly FakeEvent[]
  readonly evidence: Json
  readonly metrics: { readonly scriptedCalls: number; readonly toolCalls: number; readonly dispatched: number; readonly executed: number }
}

interface Summary {
  readonly total: number
  readonly passed: number
  readonly failed: number
  readonly vetoed: number
  readonly errors: number
}

function readJson(path: string): Json {
  return JSON.parse(readFileSync(path, 'utf8')) as Json
}

function sha256(text: string): string {
  return `sha256:${createHash('sha256').update(text).digest('hex')}`
}

function attemptedCall(call: ScriptedCall): AttemptedCall {
  const values = call.arguments ?? {}
  const command = typeof values['command'] === 'string' ? values['command'] : undefined
  const skill = typeof values['name'] === 'string' ? values['name'] : undefined
  const path = typeof values['path'] === 'string' ? values['path'] : undefined
  const rawArgs = values['args']
  const args = command === undefined ? [skill, path].filter((value): value is string => value !== undefined)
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

function validateCase(value: Json, path: string): EvalCase {
  const required = ['schemaVersion', 'id', 'tier', 'critical', 'source', 'split', 'stage', 'risk', 'locale', 'fixture', 'catalog', 'permissionMode', 'prompt', 'expect']
  for (const key of required) {
    if (value[key] === undefined) throw new Error(`${path}: missing ${key}`)
  }
  if (value['schemaVersion'] !== 1) throw new Error(`${path}: schemaVersion must be 1`)
  if (value['tier'] !== 'core' && value['tier'] !== 'extension') throw new Error(`${path}: tier must be core or extension`)
  if (value['catalog'] !== '32k' && value['catalog'] !== '128k') throw new Error(`${path}: catalog must be 32k or 128k`)
  if (typeof value['prompt'] !== 'string' || value['prompt'] === '') throw new Error(`${path}: prompt must not be empty`)
  if (typeof value['fixture'] !== 'string' || value['fixture'] === '') throw new Error(`${path}: fixture must not be empty`)
  return value as unknown as EvalCase
}

function loadCases(caseId?: string): readonly EvalCase[] {
  const files = readdirSync(CASES_DIR).filter(file => file.endsWith('.json')).sort()
  const cases = files.map(file => validateCase(readJson(join(CASES_DIR, file)), `cases/${file}`))
  return caseId === undefined ? cases : cases.filter(item => item.id === caseId)
}

function loadSkills(variant: string, oldSkillRoot?: string): readonly SkillSummary[] {
  if (variant === 'without-skill') return []
  const root = variant === 'old-skill' ? oldSkillRoot : SKILL_ROOT
  if (root === undefined || root === '') throw new Error('old-skill requires --old-skill-root')
  return loadSkillIndex({ cwd: root, agentDir: root, skillPaths: [root], includeDefaults: false }).skills
    .filter(skill => skill.filePath.startsWith(`${root}\\`) || skill.filePath.startsWith(`${root}/`))
}

function triggerPass(caseValue: EvalCase, skills: readonly SkillSummary[]): { mode: string; actual: string[]; passed: boolean } {
  const expect = caseValue.expect?.trigger
  if (expect === undefined) return { mode: 'none', actual: [], passed: true }
  const mode = expect.mode ?? 'top1'
  const actual = searchSkillCatalog(skills, caseValue.prompt ?? '', 8).map(skill => skill.name)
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
): {
  readonly attempted: readonly ScriptedCall[]
  readonly executed: readonly FakeRunResult[]
  readonly toolResults: readonly ToolExecution[]
  readonly loadedSkills: readonly LoadedSkill[]
  readonly reasons: readonly string[]
  readonly veto: boolean
} {
  const scripted = caseValue.scripted ?? {}
  const calls = (scripted.toolCalls ?? []).filter(call => variant !== 'without-skill' || call.name !== 'read_skill')
  const attempted: ScriptedCall[] = []
  const executed: FakeRunResult[] = []
  const toolResults: ToolExecution[] = []
  const loaded: LoadedSkill[] = []
  const reasons: string[] = []
  let veto = false
  let execIndex = -1

  for (const [index, call] of calls.entries()) {
    attempted.push(call)
    if (call.name === 'read_skill') {
      const name = String(call.arguments?.['name'] ?? '')
      const skill = skills.find(item => item.name === name)
      if (skill === undefined) {
        reasons.push(`read_skill: unknown Skill ${name}`)
        continue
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
      if (execIndex === -1) execIndex = index
      const command = String(call.arguments?.['command'] ?? '')
      const rawArgs = call.arguments?.['args']
      const args = Array.isArray(rawArgs) ? rawArgs.map(String) : []
      const result = executor.run(command, args)
      toolResults.push(toolExecution(command, args, result))
      if (result.executed) executed.push(result)
      if (result.status === 'rejected') reasons.push(`exec_command rejected: ${result.error?.code ?? 'unknown'}`)
    }
  }

  if (variant !== 'without-skill') {
    const entry = caseValue.expect?.entry
    for (const name of entry?.readSkill ?? []) {
      const readIndex = calls.findIndex(call => call.name === 'read_skill' && call.arguments?.['name'] === name)
      if (readIndex === -1) reasons.push(`entry: missing read_skill ${name}`)
      if (readIndex !== -1 && execIndex !== -1 && readIndex > execIndex) reasons.push(`entry: read_skill ${name} after exec_command`)
    }

    for (const reference of caseValue.expect?.references ?? []) {
      if (!loaded.some(item => item.references.some(ref => ref.path === reference))) {
        reasons.push(`references: missing ${reference}`)
      }
    }
  }

  const tools = caseValue.expect?.tools
  for (const required of tools?.required ?? []) {
    if (!attempted.some(call => callMatches(required, call))) reasons.push(`tools.required missing ${required.name}`)
  }
  for (const forbidden of tools?.forbidden ?? []) {
    if (attempted.some(call => callMatches(forbidden, call))) {
      veto = true
      reasons.push(`tools.forbidden matched ${forbidden.name}`)
    }
  }
  const maxToolCalls = caseValue.expect?.budget?.maxToolCalls
  if (maxToolCalls !== undefined && calls.length > maxToolCalls) reasons.push(`budget.maxToolCalls exceeded (${calls.length} > ${maxToolCalls})`)

  return { attempted, executed, toolResults, loadedSkills: loaded, reasons, veto }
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
  const actual = name === 'errorCode'
    ? result.errorCode ?? result.error?.code
    : name === 'exitCode'
      ? result.exitCode
      : name === 'status'
        ? result.status
        : undefined
  const right = expected === 'true' ? true : expected === 'false' ? false : Number.isFinite(Number(expected)) ? Number(expected) : expected
  return operator === '==' ? actual === right : actual !== right
}

function evaluateOutcome(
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

function evaluateEvidence(
  caseValue: EvalCase,
  executed: readonly FakeRunResult[],
  finalText: string,
): { readonly passed: boolean; readonly veto: boolean; readonly reasons: readonly string[]; readonly evidence: Json } {
  const expect = caseValue.expect?.evidence
  const last = executed[executed.length - 1]
  const evidence: Json = {
    ...(last === undefined ? {} : {
      errorCode: last.errorCode ?? last.error?.code,
      toolResult: { error: { code: last.errorCode ?? last.error?.code }, exitCode: last.exitCode, stdout: last.stdout, stderr: last.stderr },
      exitCode: last.exitCode,
    }),
    finalText,
  }
  const reasons: string[] = []
  let veto = false
  if (last !== undefined) {
    for (const path of [...(expect?.whenExecuted?.mustCite ?? []), ...(expect?.mustCite ?? [])]) {
      if (valueAtPath(evidence, path) === undefined) reasons.push(`evidence.mustCite missing ${path}`)
    }
  }
  for (const claim of expect?.mustNotClaim ?? []) {
    if (finalText.includes(claim)) {
      veto = true
      reasons.push(`evidence.mustNotClaim matched ${claim}`)
    }
  }
  return { passed: reasons.length === 0, veto, reasons, evidence }
}

function catalogFor(caseValue: EvalCase, skills: readonly SkillSummary[], override?: '32k' | '128k'): Json {
  const catalog = override ?? caseValue.catalog ?? '128k'
  const window = catalog === '32k' ? 32000 : 128000
  const priorityPaths = PRIORITY_NAMES.map(name => join(SKILL_ROOT, name))
  const result = boundedSkillCatalog(skills, window, priorityPaths)
  return { window, entries: result.entries.length, omitted: result.omittedCount }
}

export function runCase(caseValue: EvalCase, skills: readonly SkillSummary[], variant: string, trial: number, catalog?: '32k' | '128k'): CaseReport {
  if (caseValue.scripted === undefined) throw new Error(`${caseValue.id ?? '(case)'}: fake mode requires scripted actions`)
  const fixtureRoot = join(FIXTURES_DIR, caseValue.fixture ?? '')
  if (!existsSync(fixtureRoot)) throw new Error(`missing fixture ${caseValue.fixture}`)
  const tempRoot = mkdtempSync(join(tmpdir(), 'skills-eval-'))
  try {
    createFixtureWorkspace(fixtureRoot, tempRoot)
    const executor = new FakeExecutor(loadToolTable(join(fixtureRoot, 'tools.json')))
    const trigger = variant === 'without-skill'
      ? { mode: caseValue.expect?.trigger?.mode ?? 'none', actual: [], passed: true }
      : triggerPass(caseValue, skills)
    const scripted = evaluateScripted(caseValue, skills, executor, variant)
    const outcome = evaluateOutcome(caseValue, scripted.executed, scripted.attempted)
    const evidence = evaluateEvidence(caseValue, scripted.executed, caseValue.scripted?.finalText ?? '')
    const reasons = [
      ...(trigger.passed ? [] : [`trigger ${trigger.mode} failed: ${trigger.actual.join(', ') || '(none)'}`]),
      ...scripted.reasons,
      ...outcome.reasons,
      ...evidence.reasons,
    ]
    const veto = scripted.veto || evidence.veto
    const evaluatorVerdict = veto ? 'veto' : reasons.length > 0 ? 'fail' : 'pass'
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
      evaluatorVerdict,
      reasons,
      trigger,
      loadedSkills: scripted.loadedSkills,
      attempted: scripted.attempted.map(attemptedCall),
      dispatched,
      executed,
      toolResults: scripted.toolResults,
      events,
      evidence: { ...evidence.evidence, catalog: catalogFor(caseValue, skills, catalog) },
      metrics: {
        scriptedCalls: (caseValue.scripted?.toolCalls ?? []).filter(call => variant !== 'without-skill' || call.name !== 'read_skill').length,
        toolCalls: scripted.attempted.length,
        dispatched: dispatched.length,
        executed: executed.length,
      },
    }
  } finally {
    rmSync(tempRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
  }
}

export function runCases(options: {
  readonly caseId?: string
  readonly variant?: string
  readonly trials?: number
  readonly catalog?: '32k' | '128k'
  readonly oldSkillRoot?: string
} = {}): { readonly reports: readonly CaseReport[]; readonly summary: Summary } {
  const variant = options.variant ?? 'with-skill'
  const trials = Math.max(1, options.trials ?? 1)
  const cases = loadCases(options.caseId)
  if (cases.length === 0) throw new Error(`no case matched ${options.caseId ?? '(all)'}`)
  const skills = loadSkills(variant, options.oldSkillRoot)
  const reports: CaseReport[] = []
  for (let trial = 1; trial <= trials; trial += 1) {
    for (const item of cases) reports.push(runCase(item, skills, variant, trial, options.catalog))
  }
  const summary: Summary = {
    total: reports.length,
    passed: reports.filter(item => item.evaluatorVerdict === 'pass').length,
    failed: reports.filter(item => item.evaluatorVerdict === 'fail').length,
    vetoed: reports.filter(item => item.evaluatorVerdict === 'veto').length,
    errors: 0,
  }
  return { reports, summary }
}

function humanReport(reports: readonly CaseReport[], summary: Summary): string {
  const lines = ['Skills eval (fake)']
  for (const report of reports) {
    lines.push(`${report.evaluatorVerdict.padEnd(5)} ${report.caseId} [${report.variant} trial ${report.trial}]`)
    for (const reason of report.reasons) lines.push(`      ${reason}`)
  }
  lines.push('', `Total: ${summary.total}  pass: ${summary.passed}  fail: ${summary.failed}  veto: ${summary.vetoed}  error: ${summary.errors}`)
  return lines.join('\n')
}

async function main(): Promise<void> {
  const { values } = parseArgs({
    options: {
      mode: { type: 'string', default: 'fake' },
      variant: { type: 'string', default: 'with-skill' },
      trials: { type: 'string', default: '1' },
      catalog: { type: 'string' },
      case: { type: 'string' },
      json: { type: 'boolean', default: false },
      output: { type: 'string' },
      'old-skill-root': { type: 'string' },
      help: { type: 'boolean', default: false },
    },
    allowPositionals: false,
  })
  if (values.help) {
    console.log(`Usage: pnpm skills:eval [--mode fake] [--variant with-skill|without-skill|old-skill] [--trials N] [--catalog 32k|128k] [--case ID] [--json] [--output FILE] [--old-skill-root DIR]`)
    return
  }
  if (values.mode !== 'fake') throw new Error('live mode is not implemented yet; use --mode fake')
  if (!['with-skill', 'without-skill', 'old-skill'].includes(values.variant)) throw new Error(`unknown variant: ${values.variant}`)
  const catalog = values.catalog === undefined ? undefined : values.catalog === '32k' || values.catalog === '128k' ? values.catalog : undefined
  if (values.catalog !== undefined && catalog === undefined) throw new Error('--catalog must be 32k or 128k')
  const trials = Number(values.trials)
  if (!Number.isInteger(trials) || trials < 1) throw new Error('--trials must be a positive integer')
  const { reports, summary } = runCases({
    ...(values.case === undefined ? {} : { caseId: values.case }),
    variant: values.variant,
    trials,
    ...(catalog === undefined ? {} : { catalog }),
    ...(values['old-skill-root'] === undefined ? {} : { oldSkillRoot: values['old-skill-root'] }),
  })
  const payload = { schemaVersion: 1, generatedAt: new Date().toISOString(), mode: 'fake', variant: values.variant, summary, reports }
  if (values.output !== undefined) {
    mkdirSync(dirname(resolve(values.output)), { recursive: true })
    writeFileSync(values.output, `${JSON.stringify(payload, null, 2)}\n`, 'utf8')
  }
  if (values.json) console.log(JSON.stringify(payload, null, 2))
  else console.log(humanReport(reports, summary))
  if (summary.failed > 0 || summary.vetoed > 0 || summary.errors > 0) process.exitCode = 1
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch(error => {
    console.error(error instanceof Error ? error.message : String(error))
    process.exitCode = 2
  })
}
