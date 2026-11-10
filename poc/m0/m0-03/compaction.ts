import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { assert, report, step } from '../harness/assert.ts'
import { repoRoot } from '../harness/env.ts'
import { createCommandGoProvider } from '../harness/provider.ts'
import { Recorder } from '../harness/recorder.ts'
import { openSession, runtimeRoot } from '../harness/session.ts'

const cwd = join(runtimeRoot, 'work-m0-03')
mkdirSync(cwd, { recursive: true })

const padding = '寄存器映射与时钟树初始化说明。'.repeat(500)
const prompts = [
  `记住这段背景材料：${padding}`,
  `继续记住第二段材料：${padding}`,
  `第三段材料（只需确认收到）：${padding}`,
  '用一句话总结你记住的主题。',
]

const { runtime, model } = await createCommandGoProvider({ contextWindow: 16_000, maxTokens: 4096 })

async function run(enabled: boolean, agentDirName: string, recorder: Recorder) {
  const session = await openSession({
    runtime,
    model,
    cwd,
    recorder,
    agentDirName,
    settings: { compaction: { enabled, reserveTokens: 4000, keepRecentTokens: 600 } },
    noTools: 'builtin',
  })
  try {
    for (const prompt of prompts) {
      await session.prompt(prompt)
    }
    return recorder.events
  } finally {
    session.dispose()
  }
}

try {
  await step('compaction triggers at configured threshold and exposes firstKeptEntryId', async () => {
    const recorder = new Recorder(join(repoRoot, 'poc/m0/m0-03/evidence/compaction.events.jsonl'))
    const events = await run(true, 'm0-03-on', recorder)
    const start = events.find((event) => event.type === 'compaction_start')
    const end = events.find((event) => event.type === 'compaction_end')
    assert(start, 'no compaction_start event')
    assert(end, 'no compaction_end event')
    const payload = end.payload as { result?: { firstKeptEntryId?: string; summary?: string } }
    assert(payload.result?.firstKeptEntryId, 'compaction result missing firstKeptEntryId')
    assert((payload.result?.summary ?? '').length > 20, 'compaction result missing summary')
  })

  await step('negative control: compaction disabled produces no compaction event', async () => {
    const recorder = new Recorder(join(repoRoot, 'poc/m0/m0-03/evidence/disabled.events.jsonl'))
    try {
      await run(false, 'm0-03-off', recorder)
    } catch {
      // 关闭压缩后上下文溢出可能报错，事件断言仍然有效
    }
    const compacted = recorder.events.filter((event) => event.type.startsWith('compaction_'))
    assert(compacted.length === 0, `compaction ran while disabled: ${compacted.map((e) => e.type).join(',')}`)
  })

  report(true)
} catch (error) {
  console.error(error)
  report(false)
}
