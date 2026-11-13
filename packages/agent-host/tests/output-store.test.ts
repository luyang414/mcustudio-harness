import { expect, it } from 'vitest'
import { createCommandOutputStore } from '../src/output-store.ts'

it('更新旧命令后仍淘汰其他旧输出，并只允许最新单条超过预算', () => {
  const store = createCommandOutputStore()
  const entry = (id: string, size: number) => ({ toolCallId: id, command: id, stdout: 'x'.repeat(size), stderr: '', exitCode: 0, truncated: false })
  store.put(entry('old', 100))
  store.put(entry('other', 100))
  store.put(entry('old', 5 * 1024 * 1024))
  expect(store.list().map(row => row.toolCallId)).toEqual(['old'])
  store.put(entry('new', 100))
  expect(store.get('old')).toBeUndefined()
  expect(store.get('new')?.stdout.length).toBe(100)
})
