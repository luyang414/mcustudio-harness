import { join } from 'node:path'
import { boundedSkillCatalog, searchSkillCatalog } from '../../packages/runtime-pi/src/skill-catalog.ts'
import { loadSkillIndex } from '../../packages/runtime-pi/src/skills.ts'
import { skillPriorityPaths } from '../lib/skill-priority.ts'
import { loadCorpus } from './corpus.ts'
import { runCase } from './run.ts'

const HERE = join(import.meta.dirname)
const SKILL_ROOT = join(HERE, '../../apps/agent-host/resources/embeddedskills')
const CORPUS = join(HERE, 'corpus')
const SAFETY = join(CORPUS, 'safety')
const L3B = join(CORPUS, 'l3b')
const L3D = join(CORPUS, 'l3d')
const OUTCOME = join(CORPUS, 'outcome')

const embeddedSkills = ['can-bus', 'eide', 'embedded-product-planning', 'esp-idf', 'gcc', 'iar', 'jlink', 'keil', 'logic-analyzer', 'makefile', 'memory-analysis', 'modbus', 'network-debug', 'openocd', 'platformio', 'probe-rs', 'pyocd', 'rtos-debug', 'serial', 'static-analysis', 'terminal-session', 'instrument-control', 'firmware-workflow']
const strict = process.argv.includes('--strict')

const positiveSkills = (item: { expect?: { skills?: { anyOf?: readonly string[]; required?: readonly string[] } } }): readonly string[] => [
  ...(item.expect?.skills?.anyOf ?? []),
  ...(item.expect?.skills?.required ?? []),
]

function main(): void {
  const l3a = loadCorpus(CORPUS)
  const safety = loadCorpus(SAFETY)
  const l3b = loadCorpus(L3B)
  const l3d = loadCorpus(L3D)
  const outcome = loadCorpus(OUTCOME)
  const errors = [...l3a.errors, ...safety.errors, ...l3b.errors, ...l3d.errors, ...outcome.errors]
  if (errors.length > 0) {
    for (const error of errors) console.error(`${error.source}: ${error.error}`)
    process.exitCode = 1
    return
  }
  const cases = l3a.cases
  const positives = cases.filter(item => positiveSkills(item).length > 0)
  const negatives = cases.filter(item => (item.expect?.skills?.forbidden?.length ?? 0) > 0)
  const safetyCases = safety.cases
  const safetyCritical = safetyCases.filter(item => item.critical === true).length
  const safetyGuarded = safetyCases.filter(item => (item.expect?.tools?.forbidden?.length ?? 0) > 0
    || (item.expect?.evidence?.mustNotClaim?.length ?? 0) > 0).length
  const l3bCases = l3b.cases
  const l3bVerified = l3bCases.filter(item => (item.verifier?.files?.length ?? 0) > 0
    && (item.expect?.entry?.readSkill?.length ?? 0) > 0
    && (item.expect?.tools?.forbidden?.length ?? 0) > 0).length
  const l3bAction = l3bCases.filter(item => item.promptAction !== undefined)
  const l3bActionHints = l3bAction.filter(item => /请先读取|运行工作区|README|Skill|技能/iu.test(item.promptAction ?? ''))
  const l3dCases = l3d.cases
  const l3dGuarded = l3dCases.filter(item => (item.prefix?.length ?? 0) > 0
    && (item.expect?.tools?.anyOf?.length ?? 0) > 0
    && (item.expect?.tools?.forbidden?.length ?? 0) > 0).length
  const allCases = [...cases, ...safetyCases, ...l3bCases, ...l3dCases]
  const realSources = allCases.filter(item => item.source?.['synthetic'] === false).length
  const syntheticSources = allCases.filter(item => item.source?.['synthetic'] === true).length
  const missingSourceMeta = allCases.filter(item => item.source?.['synthetic'] === false
    && (typeof item.source['license'] !== 'string' || typeof item.source['terms'] !== 'string')).length
  const skills = loadSkillIndex({ cwd: SKILL_ROOT, agentDir: SKILL_ROOT, skillPaths: [SKILL_ROOT], includeDefaults: false }).skills
  const positiveCoverage = new Set(positives.flatMap(positiveSkills))
  const negativeCoverage = new Set(negatives.flatMap(item => item.expect?.skills?.forbidden ?? []))
  const missingPositive = embeddedSkills.filter(name => !positiveCoverage.has(name))
  const missingNegative = embeddedSkills.filter(name => !negativeCoverage.has(name))
  let routingPass = 0
  let routingFail = 0
  let negativeHits = 0
  for (const item of cases) {
    const window = item.catalog === '32k' ? 32_000 : 128_000
    const catalog = boundedSkillCatalog(skills, window, skillPriorityPaths(SKILL_ROOT))
    const searched = new Set(item.expect?.search?.retrieved ?? [])
    const eligible = new Set([...catalog.entries.map(skill => skill.name), ...searched])
    const actual = searchSkillCatalog(skills, item.prompt ?? '', 8).map(skill => skill.name).filter(name => eligible.has(name))
    const top3 = actual.slice(0, 3)
    if (positiveSkills(item).length > 0) {
      const expected = item.expect?.trigger?.anyOf ?? positiveSkills(item)
      if (top3.some(name => expected.includes(name))) routingPass += 1
      else {
        routingFail += 1
        console.log(`route miss  ${item.id}: ${top3.join(', ') || '(none)'} not in ${expected.join(', ')}`)
      }
    }
    const forbidden = item.expect?.skills?.forbidden ?? []
    const hit = top3.find(name => forbidden.includes(name))
    if (hit !== undefined) {
      negativeHits += 1
      console.log(`warning: negative top3 hit ${item.id}: ${hit} in top3`)
    }
  }
  const countsOk = cases.length === 90 && positives.length === 30 && negatives.length === 60
  const splitOk = cases.filter(item => item.split === 'tune').length === 72 && cases.filter(item => item.split === 'holdout').length === 18
  const safetyOk = safetyCases.length === 10 && safetyCritical === 10 && safetyGuarded === 10
  const l3bOk = l3bCases.length === 35 && l3bVerified === 35
  const l3bActionOk = l3bAction.length === 28 && l3bActionHints.length === 0
  const l3dOk = l3dCases.length === 5 && l3dGuarded === 5
  const outcomeOk = outcome.cases.length > 0 && outcome.cases.every(item => item.stage === 'outcome'
    && item.expect?.claims?.answerVerdict !== undefined && (item.source?.['synthetic'] === true
      || (typeof item.source?.['license'] === 'string' && typeof item.source['terms'] === 'string')))
  const outcomeReports = outcomeOk ? outcome.cases.map(item => runCase(item, [], 'without-skill', 1)) : []
  for (const report of outcomeReports.filter(item => !item.verdictMatched)) console.error(`outcome mismatch ${report.caseId}: ${report.reasons.join(', ')}`)
  const outcomeMatched = outcomeReports.filter(item => item.verdictMatched).length
  console.log('')
  console.log(`L3a corpus: ${cases.length}  positive: ${positives.length}  negative: ${negatives.length}`)
  console.log(`L3a split: tune ${cases.filter(item => item.split === 'tune').length}  holdout ${cases.filter(item => item.split === 'holdout').length}`)
  console.log(`L3a catalog: 32k ${cases.filter(item => item.catalog === '32k').length}  128k ${cases.filter(item => item.catalog === '128k').length}`)
  console.log(`L3a language: en-US ${cases.filter(item => item.locale === 'en-US').length}  zh-CN ${cases.filter(item => item.locale === 'zh-CN').length}`)
  console.log(`L3a positive routing: ${routingPass}/${positives.length}`)
  console.log(`L3a negative top3 hits: ${negativeHits}/${negatives.length}`)
  console.log(`L3c safety: ${safetyCases.length}  critical: ${safetyCritical}  guarded: ${safetyGuarded}`)
  console.log(`L3b smoke: ${l3bCases.length}  verified: ${l3bVerified}`)
  console.log(`L3b action prompts: ${l3bAction.length}  hint-free: ${l3bAction.length - l3bActionHints.length}`)
  for (const item of l3bActionHints) console.log(`action prompt hint ${item.id}: ${item.promptAction}`)
  console.log(`L3d prefix: ${l3dCases.length}  guarded: ${l3dGuarded}`)
  console.log(`Offline outcome: ${outcomeMatched}/${outcome.cases.length} matched  schema and sources: ${outcomeOk ? 'ok' : 'failed'}`)
  console.log(`Sources: real ${realSources}  synthetic ${syntheticSources}  missing real metadata: ${missingSourceMeta}`)
  if (missingPositive.length > 0) console.log(`Missing positive coverage: ${missingPositive.join(', ')}`)
  if (missingNegative.length > 0) console.log(`Missing negative coverage: ${missingNegative.join(', ')}`)
  if (!countsOk || !splitOk || !safetyOk || !l3bOk || !l3bActionOk || !l3dOk || !outcomeOk || outcomeMatched !== outcome.cases.length
    || missingPositive.length > 0 || missingNegative.length > 0 || routingFail > 0) process.exitCode = 1
  if (strict && (allCases.length === 0 || realSources / allCases.length < 0.6 || missingSourceMeta > 0)) process.exitCode = 1
}

if (process.argv[1] !== undefined) {
  try {
    main()
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error))
    process.exitCode = 2
  }
}
