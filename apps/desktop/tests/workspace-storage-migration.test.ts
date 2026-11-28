import { expect, it } from 'vitest'
import { migrateWorkspaceStorage, type WorkspaceStorageLike } from '../src/workspace-storage-migration.js'

class MemoryStorage implements WorkspaceStorageLike {
  private readonly values = new Map<string, string>()
  constructor(entries: Record<string, string>) { for (const [key, value] of Object.entries(entries)) this.values.set(key, value) }
  get length(): number { return this.values.size }
  key(index: number): string | null { return [...this.values.keys()][index] ?? null }
  getItem(key: string): string | null { return this.values.get(key) ?? null }
  setItem(key: string, value: string): void { this.values.set(key, value) }
  removeItem(key: string): void { this.values.delete(key) }
}

it('rewrites DSH draft keys and values in one pass without chaining mappings', () => {
  const storage = new MemoryStorage({
    'dsh.conversation.workspace-old:session-1': JSON.stringify({ workspaceId: 'workspace-old', draft: 'hello' }),
    'dsh.sessions.current': 'workspace-old',
    unrelated: 'workspace-old but not a draft key',
  })
  migrateWorkspaceStorage(storage, new Map([
    ['workspace-old', 'workspace-middle'],
    ['workspace-middle', 'workspace-new'],
  ]))
  expect(storage.getItem('dsh.conversation.workspace-middle:session-1')).toContain('workspace-middle')
  expect(storage.getItem('dsh.conversation.workspace-old:session-1')).toBeNull()
  expect(storage.getItem('dsh.sessions.current')).toBe('workspace-middle')
  // 值替换也会作用于非草稿键；旧 ID 不应再出现在已迁移名字里。
  expect(storage.getItem('unrelated')).toBe('workspace-middle but not a draft key')
})

it('keeps an existing canonical draft and removes only the legacy key', () => {
  const storage = new MemoryStorage({
    'dsh.conversation.workspace-old:session-1': JSON.stringify({ draft: 'old' }),
    'dsh.conversation.workspace-new:session-1': JSON.stringify({ draft: 'new' }),
  })
  migrateWorkspaceStorage(storage, new Map([['workspace-old', 'workspace-new']]))
  expect(storage.getItem('dsh.conversation.workspace-new:session-1')).toContain('new')
  expect(storage.getItem('dsh.conversation.workspace-old:session-1')).toBeNull()
})
