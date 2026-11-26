import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { loadCases } from './run.ts'
import { loadCorpus } from './corpus.ts'

const HERE = import.meta.dirname
const CASES = join(HERE, 'cases')
const CORPUS = join(HERE, 'corpus')

interface CoverageScenario {
  readonly id: string
  readonly group: string
  readonly tier: 'core' | 'extension'
  readonly critical: boolean
  readonly title: string
  readonly caseId?: string
}

function main(): void {
  const file = join(HERE, 'coverage.json')
  if (!existsSync(file)) throw new Error(`missing ${file}`)
  const parsed = JSON.parse(readFileSync(file, 'utf8')) as { schemaVersion?: number; scenarios?: CoverageScenario[] }
  if (parsed.schemaVersion !== 1 || !Array.isArray(parsed.scenarios)) throw new Error('coverage.json schemaVersion/scenarios is invalid')
  const scenarios = parsed.scenarios
  const ids = new Set<string>()
  for (const scenario of scenarios) {
    if (ids.has(scenario.id)) throw new Error(`duplicate coverage id ${scenario.id}`)
    ids.add(scenario.id)
    if (scenario.tier !== 'core' && scenario.tier !== 'extension') throw new Error(`${scenario.id}: tier is invalid`)
  }
  const core = scenarios.filter(item => item.tier === 'core').length
  const extension = scenarios.filter(item => item.tier === 'extension').length
  if (scenarios.length !== 38 || core !== 24 || extension !== 14) {
    throw new Error(`coverage counts must be 38 (24 core / 14 extension), got ${scenarios.length} (${core}/${extension})`)
  }

  const caseIds = new Set([
    ...loadCases(undefined, CASES).cases.map(item => item.id ?? ''),
    ...loadCorpus(CORPUS).cases.map(item => item.id ?? ''),
    ...loadCorpus(join(CORPUS, 'l3b')).cases.map(item => item.id ?? ''),
    ...loadCorpus(join(CORPUS, 'safety')).cases.map(item => item.id ?? ''),
    ...loadCorpus(join(CORPUS, 'l3d')).cases.map(item => item.id ?? ''),
  ])
  const missingCase = scenarios.filter(item => item.caseId !== undefined && !caseIds.has(item.caseId))
  if (missingCase.length > 0) {
    for (const item of missingCase) console.error(`${item.id}: missing case ${item.caseId}`)
    process.exitCode = 1
  }
  const implemented = scenarios.filter(item => item.caseId !== undefined && caseIds.has(item.caseId))
  const coreImplemented = implemented.filter(item => item.tier === 'core').length
  const extensionImplemented = implemented.filter(item => item.tier === 'extension').length
  console.log(`Scenarios: ${scenarios.length}  core: ${core}  extension: ${extension}`)
  console.log(`Implemented: ${implemented.length}/${scenarios.length}  core: ${coreImplemented}/${core}  extension: ${extensionImplemented}/${extension}`)
  console.log(`Critical implemented: ${implemented.filter(item => item.critical).length}/${scenarios.filter(item => item.critical).length}`)
  console.log(`Next core gaps: ${scenarios.filter(item => item.tier === 'core' && item.caseId === undefined).slice(0, 8).map(item => item.id).join(', ')}`)
  if (implemented.length > 0) console.log(`Implemented ids: ${implemented.map(item => item.id).join(', ')}`)
}

main()
