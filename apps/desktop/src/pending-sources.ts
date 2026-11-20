import { createHash } from 'node:crypto'
import type { PendingOperation, PendingSnapshot } from './shell-lifecycle.js'
import { canonicalProjectKey } from './project-window-registry.js'

/**
 * 工程根 → 操作 Host 的 projectId。
 * 提交侧必须用同一派生方式登记，退出与关窗查询才能对上同一个工程。
 */
export function projectIdForRoot(root: string): string {
  return `proj-${createHash('sha256').update(canonicalProjectKey(root), 'utf8').digest('hex').slice(0, 32)}`
}

export interface PendingSource {
  readonly known: boolean
  readonly items: readonly PendingOperation[]
}

/**
 * 合并操作 Host 与 Coding Host 的未完成项。
 * 任何一路未知都让整体未知——空清单不能被当成「没有未完成操作」。
 */
export function mergePendingSources(sources: readonly PendingSource[]): PendingSnapshot {
  const seen = new Set<string>()
  const items: PendingOperation[] = []
  let known = true
  for (const source of sources) {
    if (!source.known) known = false
    for (const item of source.items) {
      if (seen.has(item.operationId)) continue
      seen.add(item.operationId)
      items.push(item)
    }
  }
  return { known, items }
}
