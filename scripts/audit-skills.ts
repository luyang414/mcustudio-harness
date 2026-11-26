import { existsSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs'
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { loadSkillIndex, type SkillSummary } from '../packages/runtime-pi/src/skills.ts'
import { boundedSkillCatalog, searchSkillCatalog } from '../packages/runtime-pi/src/skill-catalog.ts'
import { parseSkillFrontmatter } from './lib/skill-frontmatter.ts'

type Json = Record<string, unknown>
type Mode = 'top1' | 'contains' | 'empty' | 'not-first'
type RouteFixture = { query: string; expect: string[]; mode: Mode; note?: string }
type RouteResult = RouteFixture & { actual: string[]; pass: boolean }
type AuditIssue = { level: 'error' | 'warning'; code: string; message: string }

const EMBEDDED_ROOT = 'apps/agent-host/resources/embeddedskills'
const AGENT_ROOT = '.agents/skills'
const SYSTEM_PROMPT = 'apps/agent-host/src/coding-system-prompt.ts'
const INVENTORY = 'scripts/embeddedskills-files.json'
const FIXTURES = 'scripts/skills-routing-fixtures.json'
const HOLDOUT_FIXTURES = 'scripts/skills-routing-fixtures.holdout.json'
const NAME = /^[a-z0-9]+(?:-[a-z0-9]+)*$/u
type Profile = 'core' | 'claude' | 'pi' | 'app'
const CORE_FIELDS = new Set(['name', 'description', 'license', 'compatibility', 'metadata', 'allowed-tools'])
const CLIENT_FIELDS = new Set(['argument-hint', 'disable-model-invocation', 'when_to_use', 'user-invocable'])
const LEGACY_FIELDS = new Set(['keywords'])
const PROFILE_FIELDS: Record<Profile, ReadonlySet<string>> = {
  core: new Set(),
  claude: CLIENT_FIELDS,
  pi: new Set(['disable-model-invocation']),
  app: new Set(['argument-hint', 'disable-model-invocation']),
}
const REMOVED_SKILLS = ['mcu-project-workflow', 'mcu-peripheral-config', 'mcu-clock-tree']
const BOUNDARY = /\b(do not use|not for|instead|use .* skill|for .* use)\b|不要|不用于|改用|交给|不属于/iu
const PRIORITY_NAMES = ['workflow', 'keil', 'iar', 'gcc', 'makefile', 'openocd', 'jlink', 'probe-rs', 'serial', 'terminal']
const strict = process.argv.includes('--strict')
const profileIndex = process.argv.indexOf('--profile')
const profileArg = profileIndex >= 0 ? process.argv[profileIndex + 1] : undefined
if (profileArg !== undefined && !['core', 'claude', 'pi', 'app'].includes(profileArg)) {
  console.error(`--profile must be one of core, claude, pi, app: ${profileArg}`)
  process.exit(2)
}
const profile: Profile = strict ? 'core' : (profileArg as Profile | undefined) ?? 'app'
const baseline = process.argv.includes('--baseline')
const jsonOutput = process.argv.includes('--json')
const outputIndex = process.argv.indexOf('--output')
const outputPath = outputIndex >= 0 ? process.argv[outputIndex + 1] : undefined
const skillIndex = process.argv.indexOf('--skill')
const skillOnly = skillIndex >= 0 ? resolve(process.argv[skillIndex + 1] ?? '') : undefined
if (skillOnly !== undefined && !existsSync(join(skillOnly, 'SKILL.md'))) {
  console.error(`--skill must point to a directory containing SKILL.md: ${skillOnly}`)
  process.exit(2)
}
const issues: AuditIssue[] = []
const skills: Json[] = []

function issue(level: 'error' | 'warning', code: string, message: string): void {
  issues.push({ level, code, message })
}

function relativeToRoot(path: string): string {
  return relative(process.cwd(), path).split(sep).join('/')
}



function listFiles(dir: string, suffix?: string): string[] {
  if (!existsSync(dir)) return []
  const result: string[] = []
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === '__pycache__' || entry.name === '.pytest_cache') continue
    const path = join(dir, entry.name)
    if (entry.isDirectory()) result.push(...listFiles(path, suffix))
    else if (entry.isFile() && !entry.name.endsWith('.pyc') && (suffix === undefined || entry.name.endsWith(suffix))) result.push(path)
  }
  return result
}

function skillDirectories(root: string): string[] {
  if (!existsSync(root)) return []
  return readdirSync(root, { withFileTypes: true })
    .filter(entry => entry.isDirectory() && existsSync(join(root, entry.name, 'SKILL.md')))
    .map(entry => join(root, entry.name))
    .sort()
}

function anchors(text: string): Set<string> {
  const ids = new Set<string>()
  const counts = new Map<string, number>()
  const content = text.replace(/^```[^\n]*\n[\s\S]*?^```\s*$/gmu, '')
  for (const match of content.matchAll(/^#{1,6}\s+(.+?)\s*#*\s*$/gmu)) {
    const id = match[1]!.toLowerCase().replace(/[^\p{L}\p{N}\p{M}_\-\s]/gu, '').replace(/\s/gu, '-')
    const count = counts.get(id) ?? 0
    counts.set(id, count + 1)
    ids.add(count === 0 ? id : `${id}-${count}`)
  }
  return ids
}

function checkLinks(skillDir: string, registry: 'embedded' | 'agent'): void {
  for (const file of listFiles(skillDir, '.md')) {
    const text = readFileSync(file, 'utf8')
    for (const match of text.matchAll(/\[[^\]]*\]\(([^)]+)\)/gu)) {
      const raw = match[1]?.trim().replace(/^<|>$/gu, '')
      if (raw === undefined || raw === '' || /^(https?:|mailto:)/u.test(raw)) continue
      let decoded: string
      try { decoded = decodeURIComponent(raw) } catch {
        issue('error', 'link', `${relativeToRoot(file)}: malformed link ${raw}`)
        continue
      }
      const [destination, fragment] = decoded.split('#')
      if (destination === undefined || destination === '') continue
      const target = resolve(dirname(file), destination)
      const rel = relative(skillDir, target)
      if (registry === 'embedded' && file.endsWith('SKILL.md') && (rel.startsWith('..') || isAbsolute(rel))) {
        issue('warning', 'cross-skill-link', `${relativeToRoot(file)}: ${raw} points outside the skill; read_skill cannot follow it`)
      }
      if (!existsSync(target)) {
        issue('error', 'link', `${relativeToRoot(file)}: local link does not exist: ${raw}`)
        continue
      }
      if (fragment !== undefined && fragment !== '' && target.endsWith('.md') && statSync(target).isFile()
        && !anchors(readFileSync(target, 'utf8')).has(fragment)) {
        issue('error', 'anchor', `${relativeToRoot(file)}: broken anchor ${raw}`)
      }
    }
  }
}

function checkScripts(skillDir: string): void {
  const references = new Set<string>()
  for (const file of listFiles(skillDir, '.md')) {
    const content = readFileSync(file, 'utf8')
    for (const line of content.split(/\r?\n/u)) {
      // Explicit external placeholders such as <openocd-dir>/scripts/foo.py belong to another Skill.
      if (/<[^>]*(?:openocd|jlink)-dir>/iu.test(line)) continue
      for (const match of line.matchAll(/scripts\/[A-Za-z0-9_.\-/]+/gu)) references.add(match[0])
    }
  }
  for (const reference of references) {
    const target = resolve(skillDir, reference)
    if (existsSync(target)) continue
    const elsewhere = skillDirectories(resolve(EMBEDDED_ROOT)).some(dir => existsSync(resolve(dir, reference)))
    if (elsewhere) {
      issue('warning', 'cross-skill-script', `${relativeToRoot(skillDir)}: ${reference} belongs to another Skill; resolve it through that Skill`)
    } else {
      issue('error', 'missing-script', `${relativeToRoot(skillDir)}: referenced script does not exist: ${reference}`)
    }
  }
}

function estimateTokens(text: string): number {
  const cjk = (text.match(/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/gu) ?? []).length
  return Math.ceil(cjk + (text.length - cjk) / 4)
}

function auditSkill(dir: string, registry: 'embedded' | 'agent'): Json {
  const file = join(dir, 'SKILL.md')
  const text = readFileSync(file, 'utf8').replaceAll('\r\n', '\n')
  const parsed = parseSkillFrontmatter(text)
  const data = parsed.data
  const name = typeof data['name'] === 'string' ? data['name'] : ''
  const description = typeof data['description'] === 'string' ? data['description'].trim() : ''
  const metadata = data['metadata'] !== null && typeof data['metadata'] === 'object' && !Array.isArray(data['metadata'])
    ? data['metadata'] as Record<string, unknown> : undefined
  const lines = text.replace(/\n$/u, '').split('\n').length
  const bytes = Buffer.byteLength(text, 'utf8')
  const tokens = estimateTokens(text)
  const fields = Object.keys(data)
  const coreViolations = fields.filter(field => !CORE_FIELDS.has(field))
  const unknownFields = coreViolations.filter(field => !PROFILE_FIELDS[profile].has(field) && !LEGACY_FIELDS.has(field))
  const level = (code: string, message: string, severity: 'error' | 'warning' = 'error') => issue(severity, code, message)

  if (parsed.error !== undefined) level('frontmatter', `${relativeToRoot(file)}: ${parsed.error}`)
  if (name === '') level('name', `${relativeToRoot(file)}: name is required`)
  else {
    if (name !== dir.split(sep).at(-1)) level('name', `${relativeToRoot(file)}: name "${name}" must match directory "${dir.split(sep).at(-1)}"`)
    if (!NAME.test(name)) level('name', `${relativeToRoot(file)}: name "${name}" is not lowercase kebab-case`)
    if (name.length > 64) level('name', `${relativeToRoot(file)}: name exceeds 64 characters`)
  }
  if (description === '') level('description', `${relativeToRoot(file)}: description is required`)
  if (description.length > 1024) level('description', `${relativeToRoot(file)}: description exceeds 1024 characters (${description.length})`)
  if (registry === 'embedded' && description !== '' && !BOUNDARY.test(description)) {
    issue('warning', 'description-boundary', `${relativeToRoot(file)}: description has no explicit boundary or handoff`)
  }
  if (profile === 'core') {
    for (const field of coreViolations) {
      level('core-field', `${relativeToRoot(file)}: non-core field "${field}" (not allowed in core profile)`)
    }
  } else {
    for (const field of coreViolations) {
      if (LEGACY_FIELDS.has(field)) issue('warning', 'legacy-field', `${relativeToRoot(file)}: top-level "${field}" should move under metadata`)
    }
    for (const field of unknownFields) level('unknown-field', `${relativeToRoot(file)}: field "${field}" is not allowed in ${profile} profile`)
  }
  if (metadata !== undefined) {
    for (const [key, value] of Object.entries(metadata)) {
      if (typeof value !== 'string') level('metadata', `${relativeToRoot(file)}: metadata.${key} must be a string`)
    }
  }
  if (lines > 500) level('lines', `${relativeToRoot(file)}: ${lines} lines exceeds 500`)
  else if (lines > 400) issue('warning', 'lines', `${relativeToRoot(file)}: ${lines} lines exceeds 400`)
  if (tokens > 8000) level('tokens', `${relativeToRoot(file)}: estimated ${tokens} tokens exceeds 8000`)
  else if (tokens > 5000) issue('warning', 'tokens', `${relativeToRoot(file)}: estimated ${tokens} tokens exceeds 5000`)
  checkLinks(dir, registry)
  checkScripts(dir)
  for (const removed of REMOVED_SKILLS) {
    if (text.includes(removed)) {
      level('stale-skill', `${relativeToRoot(file)}: references removed Skill "${removed}"`, strict ? 'error' : 'warning')
    }
  }
  return { registry, name, path: relativeToRoot(file), lines, bytes, tokens, descriptionChars: description.length,
    fields, profile, coreViolations, metadataKeys: metadata === undefined ? [] : Object.keys(metadata) }
}

function route(queries: readonly SkillSummary[], fixtures: readonly RouteFixture[]): RouteResult[] {
  return fixtures.map(fixture => {
    const actual = searchSkillCatalog(queries, fixture.query, 8).map(skill => skill.name)
    const pass = fixture.mode === 'top1'
      ? actual[0] === fixture.expect[0]
      : fixture.mode === 'contains'
        ? fixture.expect.every(name => actual.includes(name))
        : fixture.mode === 'empty'
          ? actual.length === 0
          : fixture.expect.every(name => actual[0] !== name)
    return { ...fixture, actual, pass }
  })
}

function catalog(queries: readonly SkillSummary[], contextWindow: number, priorityPaths: readonly string[]): Json {
  const result = boundedSkillCatalog(queries, contextWindow, priorityPaths)
  return {
    contextWindow,
    entries: result.entries.length,
    omitted: result.omittedCount,
    bytes: Buffer.byteLength(result.text, 'utf8'),
    omittedNames: queries.filter(skill => !result.entries.includes(skill)).map(skill => skill.name),
  }
}

const embeddedRoot = resolve(EMBEDDED_ROOT)
const agentRoot = resolve(AGENT_ROOT)
const embeddedDirs = skillOnly === undefined ? skillDirectories(embeddedRoot) : [skillOnly]
const agentDirs = skillOnly === undefined ? skillDirectories(agentRoot) : []
for (const dir of embeddedDirs) skills.push(auditSkill(dir, 'embedded'))
for (const dir of agentDirs) skills.push(auditSkill(dir, 'agent'))

const names = new Map<string, string>()
for (const skill of skills) {
  const name = String(skill['name'] ?? '')
  const registry = String(skill['registry'] ?? '')
  const key = `${registry}:${name.toLowerCase()}`
  if (names.has(key)) issue('error', 'duplicate', `duplicate Skill name in ${registry}: ${name}`)
  names.set(key, String(skill['path'] ?? ''))
}
const embeddedNames = new Set(skills.filter(skill => skill['registry'] === 'embedded').map(skill => String(skill['name'])))
const agentNames = new Set(skills.filter(skill => skill['registry'] === 'agent').map(skill => String(skill['name'])))
for (const name of embeddedNames) {
  if (agentNames.has(name)) issue('error', 'cross-registry', `Skill "${name}" exists in both embeddedskills and .agents/skills`)
}

if (skillOnly === undefined) {
  for (const readme of ['README.md', 'README.en.md']) {
    const path = join(embeddedRoot, readme)
    if (!existsSync(path)) {
      issue('error', 'readme', `${relativeToRoot(path)}: missing embeddedskills README`)
      continue
    }
    const text = readFileSync(path, 'utf8')
    for (const name of embeddedNames) {
      if (!text.includes(`**${name}**`)) issue('error', 'readme', `${relativeToRoot(path)}: does not list ${name}`)
    }
  }

  const promptPath = resolve(SYSTEM_PROMPT)
  if (existsSync(promptPath)) {
    const prompt = readFileSync(promptPath, 'utf8')
    for (const removed of REMOVED_SKILLS) {
      if (prompt.includes(removed)) issue(strict ? 'error' : 'warning', 'stale-prompt', `${SYSTEM_PROMPT}: references removed Skill "${removed}"`)
    }
  }

  const inventoryPath = resolve(INVENTORY)
  if (existsSync(inventoryPath)) {
    const inventory = JSON.parse(readFileSync(inventoryPath, 'utf8')) as { files?: Record<string, unknown> }
    const known = new Set(Object.keys(inventory.files ?? {}))
    for (const file of listFiles(embeddedRoot)) {
      const key = relative(embeddedRoot, file).split(sep).join('/')
      if (!known.has(key)) issue('error', 'provenance', `${EMBEDDED_ROOT}/${key}: missing from ${INVENTORY}`)
    }
  }
}

const loaded = skillOnly === undefined
  ? loadSkillIndex({ cwd: process.cwd(), agentDir: process.cwd(), skillPaths: [embeddedRoot] })
  : { skills: [] as SkillSummary[], diagnostics: [] }
const fixturesPath = resolve(FIXTURES)
const holdoutPath = resolve(HOLDOUT_FIXTURES)
const loadFixtures = (path: string): RouteFixture[] => existsSync(path)
  ? (JSON.parse(readFileSync(path, 'utf8')) as { queries?: RouteFixture[] }).queries ?? []
  : []
const fixtures = skillOnly === undefined ? loadFixtures(fixturesPath) : []
const holdoutFixtures = skillOnly === undefined ? loadFixtures(holdoutPath) : []
const routes = skillOnly === undefined ? route(loaded.skills, fixtures) : []
const holdoutRoutes = skillOnly === undefined ? route(loaded.skills, holdoutFixtures) : []
for (const [set, resultSet] of [['tune', routes], ['holdout', holdoutRoutes]] as const) {
  for (const result of resultSet) {
    if (!result.pass) {
      issue('error', 'route', `route [${set}] ${JSON.stringify(result.query)}: expected ${result.mode} ${JSON.stringify(result.expect)}, got ${JSON.stringify(result.actual)}`)
    }
  }
}

const priorityPaths = PRIORITY_NAMES.map(name => resolve(embeddedRoot, name))
if (skillOnly === undefined) {
  const totalFixtures = fixtures.length + holdoutFixtures.length
  if (holdoutFixtures.length === 0) {
    issue('error', 'holdout', `${HOLDOUT_FIXTURES}: missing or empty holdout set`)
  }
  if (totalFixtures < 120) {
    issue('error', 'route-count', `L1 fixtures: ${totalFixtures} < 120`)
  }
  const seenQueries = new Set<string>()
  for (const fixture of [...fixtures, ...holdoutFixtures]) {
    if (seenQueries.has(fixture.query)) issue('error', 'route-duplicate', `duplicate L1 fixture query: ${JSON.stringify(fixture.query)}`)
    seenQueries.add(fixture.query)
  }
  // 32k 省略项必须至少有一条通过 fixture 能把它检索回 top-3，避免“目录看不见就永远找不到”。
  const catalog32 = boundedSkillCatalog(loaded.skills, 32000, priorityPaths)
  const recalled = new Set([...routes, ...holdoutRoutes].filter(result => result.pass)
    .flatMap(result => result.actual.slice(0, 3)))
  for (const skill of loaded.skills) {
    if (catalog32.entries.some(entry => entry.name === skill.name)) continue
    if (!recalled.has(skill.name)) {
      issue('error', 'search-recall', `32k omitted Skill "${skill.name}" has no passing fixture that retrieves it in top-3`)
    }
  }
}
const routeSummary = (resultSet: RouteResult[]) => ({
  total: resultSet.length,
  passed: resultSet.filter(result => result.pass).length,
  failed: resultSet.filter(result => !result.pass).length,
})
const summary = {
  profile,
  skills: skills.length,
  embedded: embeddedDirs.length,
  agent: agentDirs.length,
  errors: issues.filter(item => item.level === 'error').length,
  warnings: issues.filter(item => item.level === 'warning').length,
  catalog: skillOnly === undefined ? [catalog(loaded.skills, 32000, priorityPaths), catalog(loaded.skills, 128000, priorityPaths)] : [],
  routes: routeSummary(routes),
  holdout: routeSummary(holdoutRoutes),
  l1: routeSummary([...routes, ...holdoutRoutes]),
}
const report = { summary, skills, issues, routes, holdoutRoutes }

if (outputPath !== undefined) writeFileSync(outputPath, `${JSON.stringify(report, null, 2)}\n`, 'utf8')
if (jsonOutput && outputPath === undefined) {
  console.log(JSON.stringify(report, null, 2))
} else {
  console.log('Skill                         Lines    KB    Desc  Fields                    Issues')
  console.log('--------------------------------------------------------------------------------------')
  for (const skill of skills) {
    const own = issues.filter(item => item.message.startsWith(String(skill['path'])))
    const errors = own.filter(item => item.level === 'error').length
    const warnings = own.filter(item => item.level === 'warning').length
    const name = String(skill['name'] ?? '?').padEnd(28)
    const lines = String(skill['lines'] ?? '').padStart(5)
    const kb = (Number(skill['bytes'] ?? 0) / 1024).toFixed(1).padStart(6)
    const desc = String(skill['descriptionChars'] ?? '').padStart(5)
    const fields = (skill['coreViolations'] as string[] | undefined ?? []).join(',') || '-'
    console.log(`${name} ${lines} ${kb} ${desc}  ${fields.padEnd(25)} ${errors}E/${warnings}W`)
  }
  console.log('')
  console.log(`Profile: ${summary.profile}`)
  console.log(`Skills: ${summary.skills} (embedded ${summary.embedded}, agent ${summary.agent})`)
  for (const entry of summary.catalog) {
    console.log(`Catalog ${entry['contextWindow']}: ${entry['entries']} entries, ${entry['bytes']} bytes, ${entry['omitted']} omitted`)
    if (entry['omitted'] !== 0) console.log(`  omitted: ${(entry['omittedNames'] as string[]).join(', ')}`)
  }
  console.log(`Routes tune: ${summary.routes.passed}/${summary.routes.total} passed`)
  for (const result of routes.filter(item => !item.pass)) {
    console.log(`  FAIL [tune] ${result.query} -> ${result.actual.join(', ') || '(none)'}; expected ${result.mode} ${result.expect.join(', ')}`)
  }
  console.log(`Routes holdout: ${summary.holdout.passed}/${summary.holdout.total} passed`)
  for (const result of holdoutRoutes.filter(item => !item.pass)) {
    console.log(`  FAIL [holdout] ${result.query} -> ${result.actual.join(', ') || '(none)'}; expected ${result.mode} ${result.expect.join(', ')}`)
  }
  console.log(`L1 total: ${summary.l1.passed}/${summary.l1.total} passed`)
  const errors = issues.filter(item => item.level === 'error')
  const warnings = issues.filter(item => item.level === 'warning')
  if (errors.length > 0) {
    console.log('')
    console.log(`Errors (${errors.length}):`)
    for (const item of errors) console.log(`- [${item.code}] ${item.message}`)
  }
  if (warnings.length > 0) {
    console.log('')
    const grouped = new Map<string, AuditIssue[]>()
    for (const item of warnings) grouped.set(item.code, [...(grouped.get(item.code) ?? []), item])
    console.log(`Warnings (${warnings.length}):`)
    for (const [code, items] of grouped) {
      console.log(`- [${code}] ${items.length}`)
      for (const item of items.slice(0, 3)) console.log(`  ${item.message}`)
      if (items.length > 3) console.log(`  ... ${items.length - 3} more`)
    }
  }
  console.log('')
  console.log(`Summary: ${summary.errors} error(s), ${summary.warnings} warning(s)`)
}

if (summary.errors > 0 && !baseline) process.exitCode = 1
