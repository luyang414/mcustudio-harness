import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { assert, report, step } from '../harness/assert.ts'
import { repoRoot } from '../harness/env.ts'
import type { RecordedEvent } from '../harness/recorder.ts'
import { checkSeq, replay, verifyChain } from './replay-core.ts'

const evidenceDir = join(repoRoot, 'poc/m0/m0-07/evidence')
mkdirSync(evidenceDir, { recursive: true })

/** 13 类语义事件的落点：mapped = 本次可重建；not-emitted = M0 阶段不产生；ignored = 有意不映射。 */
const EVENT_MAP: Array<{ semantic: string; status: 'mapped' | 'not-emitted' | 'ignored'; source: string; reason?: string }> = [
  { semantic: 'run.started', status: 'mapped', source: 'agent_start' },
  { semantic: 'model.requested', status: 'mapped', source: 'before_provider_request（capture 采集）' },
  { semantic: 'model.responded', status: 'mapped', source: 'message_end(role=assistant)' },
  { semantic: 'tool.proposed', status: 'not-emitted', source: '-', reason: 'ProposalStore 属 S0；M0 只有审批请求' },
  { semantic: 'approval.requested', status: 'mapped', source: 'approval.requested（PoC 扩展写入）' },
  { semantic: 'approval.decided', status: 'mapped', source: 'approval.decided（PoC 扩展写入）' },
  { semantic: 'tool.dispatched', status: 'mapped', source: 'tool_execution_start' },
  { semantic: 'tool.completed', status: 'mapped', source: 'tool_execution_end' },
  { semantic: 'verifier.completed', status: 'mapped', source: 'verifier.completed（PoC 扩展写入）' },
  { semantic: 'verifier.retried', status: 'mapped', source: 'verifier.completed(passed=false) + continuation' },
  { semantic: 'context.compacted', status: 'mapped', source: 'compaction_end(result.firstKeptEntryId/summary)' },
  { semantic: 'run.state_changed', status: 'mapped', source: 'agent_settled + 派生状态' },
  { semantic: 'error', status: 'ignored', source: 'message_end.stopReason=error', reason: 'M0 用 stopReason 判定，不单列 error 事件' },
]

function load(file: string): RecordedEvent[] {
  return readFileSync(file, 'utf8')
    .trim()
    .split(/\r?\n/)
    .filter(Boolean)
    .map((line) => JSON.parse(line) as RecordedEvent)
}

try {
  const repairFile = join(repoRoot, 'poc/m0/m0-08/evidence/repair.events.jsonl')
  const compactionFile = join(repoRoot, 'poc/m0/m0-03/evidence/compaction.events.jsonl')
  assert(existsSync(repairFile), 'missing repair trace; run M0-8 first')
  assert(existsSync(compactionFile), 'missing compaction trace; run M0-3 first')

  await step('replay core has no IO or process side effects (static check)', async () => {
    const source = readFileSync(join(repoRoot, 'poc/m0/m0-07/replay-core.ts'), 'utf8')
    for (const forbidden of ['node:fs', 'node:child_process', 'writeFile', 'spawn(']) {
      assert(!source.includes(forbidden), `replay core imports/uses ${forbidden}`)
    }
  })

  await step('replay repair trace offline and rebuild state', async () => {
    const events = load(repairFile)
    const { timeline, summary } = replay(events)
    assert(timeline.length > 5, 'timeline too short')
    assert(summary.status === 'done', `expected done, got ${String(summary.status)}`)
    assert((summary.verifierAttempts as number) >= 2, 'verifier attempts not rebuilt')
    assert(verifyChain(events) === -1, 'chain broken on clean trace')
    writeFileSync(join(evidenceDir, 'repair-timeline.json'), `${JSON.stringify({ summary, timeline }, null, 2)}\n`, 'utf8')
  })

  await step('replay compaction trace and rebuild visible boundary', async () => {
    const events = load(compactionFile)
    const { summary } = replay(events)
    const compacted = summary.compacted as { firstKeptEntryId?: string; summaryHash?: string } | null
    assert(compacted?.firstKeptEntryId, 'no firstKeptEntryId rebuilt')
    assert((compacted.summaryHash ?? '').length === 64, 'summary hash not rebuilt')
    writeFileSync(join(evidenceDir, 'compaction-replay.json'), `${JSON.stringify(summary, null, 2)}\n`, 'utf8')
  })

  await step('negative: tampered payload breaks the hash chain', async () => {
    const events = load(repairFile)
    const target = events.findIndex((event) => event.type === 'verifier.completed')
    assert(target >= 0, 'no verifier event to tamper')
    const tampered = structuredClone(events)
    const payload = tampered[target].payload as Record<string, unknown>
    payload.passed = !payload.passed
    const brokenAt = verifyChain(tampered)
    assert(brokenAt === target, `expected break at ${target}, got ${brokenAt}`)
  })

  await step('negative: missing line is detected as seq gap', async () => {
    const events = load(repairFile)
    const removed = events.filter((_, index) => index !== 3)
    assert(checkSeq(removed) >= 0, 'seq gap not detected')
  })

  writeFileSync(join(evidenceDir, 'event-map.json'), `${JSON.stringify(EVENT_MAP, null, 2)}\n`, 'utf8')
  report(true)
} catch (error) {
  console.error(error)
  report(false)
}
