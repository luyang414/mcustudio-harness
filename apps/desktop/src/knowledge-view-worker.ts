/** 将知识包全量校验/解析移出 Electron 主线程；输入输出只走结构化克隆。 */
import { parentPort, workerData } from 'node:worker_threads'
import {
  KnowledgeSkillStore,
  readInstalledKnowledgeViews,
  type KnowledgeSkillEntry,
} from '@agent-desktop/desktop-host/knowledge'

interface WorkerInput {
  readonly root: string
  readonly entry: KnowledgeSkillEntry
  readonly part: string
  readonly packageName: string
}

const input = workerData as WorkerInput
try {
  const store = new KnowledgeSkillStore({ root: input.root })
  const views = readInstalledKnowledgeViews(store, input.entry, {
    part: input.part,
    packageName: input.packageName,
    instance: 'USART1',
  })
  parentPort?.postMessage({ ok: true, pin: views.pin, health: views.health })
} catch (error) {
  const code = error instanceof Error && 'code' in error && typeof (error as { code?: unknown }).code === 'string'
    ? (error as { code: string }).code
    : ''
  parentPort?.postMessage({
    ok: false,
    ...(code === '' ? {} : { code }),
    message: error instanceof Error ? error.message : String(error),
  })
}
