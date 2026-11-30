/** 将知识包全量校验/解析移出 Electron 主线程；输入输出只走结构化克隆。 */
import { parentPort, workerData } from 'node:worker_threads'
import {
  KnowledgeSkillStore,
  readInstalledKnowledgeViews,
} from '@agent-desktop/desktop-host/knowledge'
import { knowledgeViewOptions, type KnowledgeViewWorkerData } from './knowledge-view-worker-input.js'

const input = workerData as KnowledgeViewWorkerData
try {
  const store = new KnowledgeSkillStore({ root: input.root })
  const views = readInstalledKnowledgeViews(store, input.entry, knowledgeViewOptions(input))
  parentPort?.postMessage({
    ok: true,
    views: {
      ...views.pin,
      peripheral: views.peripheral,
      clock: views.clock,
      health: views.health,
    },
  })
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
