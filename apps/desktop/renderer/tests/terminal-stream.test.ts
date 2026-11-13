import { expect, it, vi } from 'vitest'
import { terminalStream } from '../src/adapters/desktop-client/terminal'

it('取消终端连接释放正在等待输入的上行迭代器，并等待 detach', async () => {
  const stop = new AbortController()
  const returned = vi.fn(async () => ({ done: true as const, value: undefined }))
  const uplink = { [Symbol.asyncIterator]: () => ({ next: () => new Promise<IteratorResult<unknown>>(() => {}), return: returned }) }
  const invoke = vi.fn(async (input: Record<string, unknown>) => input.kind === 'attach' ? { lease: 'lease', frame: { type: 'snapshot', sequence: 0 } } : [])
  const stream = terminalStream(invoke, 'terminal/attach', { args: { sessionId: 's', id: 't' } }, stop.signal, uplink)
  expect((await stream.next()).value).toMatchObject({ type: 'snapshot' })
  stop.abort()
  expect((await stream.next()).done).toBe(true)
  expect(returned).toHaveBeenCalledOnce()
  expect(invoke).toHaveBeenCalledWith(expect.objectContaining({ kind: 'detach', lease: 'lease' }))
})
