import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { codingFixture } from './coding-fixture.ts'
import { sessionFileFor } from '../src/coding-session-catalog.ts'

const fixture = codingFixture()
describe('本地会话反馈', () => {
  it('保存、重开、比较版本和撤回，不把反馈写入模型历史', async () => {
    const root = fixture.temp()
    const service = await fixture.open(root, [{ text: '真实回复' }])
    await service.start()
    await service.prompt('hello')
    const messageId = service.snapshot().coding!.messages.find(row => row.role === 'assistant')!.id
    const item = (await service.feedback({ kind: 'put', messageId, rating: 'positive', note: '本地评价', ifVersion: null })).item!
    expect(item.rating).toBe('positive')
    expect((await service.feedback({ kind: 'put', messageId, rating: 'negative', ifVersion: null })).conflict).toBe(true)
    expect(service.snapshot().coding!.messages.flatMap(row => row.blocks).filter(row => row.type === 'text').map(row => row.text)).toEqual(['hello', '真实回复'])
    await service.dispose()
    const reopened = await fixture.open(root)
    await reopened.start()
    expect((await reopened.feedback({ kind: 'list' })).items).toEqual([item])
    expect((await reopened.feedback({ kind: 'delete', messageId, ifVersion: item.version })).item).toBeNull()
    expect((await reopened.feedback({ kind: 'list' })).items).toEqual([])
    expect(readFileSync(sessionFileFor(join(root, '.mcu-desktop/agent'), 'test-session'), 'utf8')).toContain('本地评价')
    await expect(reopened.feedback({ kind: 'put', messageId: 'foreign', rating: 'positive', ifVersion: null })).rejects.toThrow()
  })
})
