/** 硬件视图 Worker 的结构化输入；只让已校验的工程时钟证据跨线程。 */
import type { ClockInputs, KnowledgeSkillEntry, KnowledgeViewOptions } from '@agent-desktop/desktop-host/knowledge'

export interface KnowledgeViewWorkerData {
  readonly root: string
  readonly entry: KnowledgeSkillEntry
  readonly part: string
  readonly packageName: string
  readonly clockInputs?: ClockInputs
}

export function buildKnowledgeViewWorkerData(input: KnowledgeViewWorkerData): KnowledgeViewWorkerData {
  return {
    root: input.root,
    entry: input.entry,
    part: input.part,
    packageName: input.packageName,
    ...(input.clockInputs === undefined ? {} : { clockInputs: input.clockInputs }),
  }
}

/** Worker 内调用读取端时使用同一份选项，避免入口和读取端各自拼装。 */
export function knowledgeViewOptions(input: Pick<KnowledgeViewWorkerData, 'part' | 'packageName' | 'clockInputs'>): KnowledgeViewOptions {
  return {
    part: input.part,
    packageName: input.packageName,
    instance: 'USART1',
    ...(input.clockInputs === undefined ? {} : { clockInputs: input.clockInputs }),
  }
}
