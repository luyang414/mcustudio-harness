/** DSH 渲染进程 localStorage 的旧 workspaceId 迁移；只依赖 Web Storage 接口，便于单测。 */

export interface WorkspaceStorageLike {
  readonly length: number
  key(index: number): string | null
  getItem(key: string): string | null
  setItem(key: string, value: string): void
  removeItem(key: string): void
}

function escape(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')
}

/**
 * 把键和值中的旧 workspaceId 一次性替换为 canonical ID。
 *
 * 先快照键再写入，避免 `removeItem` 改变索引；已有 canonical 键视为更新，只删除旧键。
 * 替换用单个正则一次完成，避免 A→B、B→C 的链式改写。
 */
export function migrateWorkspaceStorage(
  storage: WorkspaceStorageLike,
  mappings: ReadonlyMap<string, string>,
): void {
  const pairs = [...mappings].filter(([from, to]) => from !== to).sort(([left], [right]) => right.length - left.length)
  if (pairs.length === 0) return
  const byLegacy = new Map(pairs)
  const pattern = new RegExp(pairs.map(([from]) => escape(from)).join('|'), 'gu')
  const replace = (text: string): string => text.replace(pattern, value => byLegacy.get(value) ?? value)
  const keys = Array.from({ length: storage.length }, (_, index) => storage.key(index))
    .filter((key): key is string => key !== null)
  for (const key of keys) {
    const value = storage.getItem(key)
    const nextKey = replace(key)
    const nextValue = value === null ? null : replace(value)
    if (nextKey === key && nextValue === value) continue
    if (nextKey !== key && storage.getItem(nextKey) !== null) {
      // canonical 键已存在（通常是更新后的草稿）；保留它，只删除旧键。
      storage.removeItem(key)
      continue
    }
    storage.setItem(nextKey, nextValue ?? '')
    if (nextKey !== key) storage.removeItem(key)
  }
}
