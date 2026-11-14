import { expect, it, vi } from 'vitest'
import { ValidatedHistoryCache } from '../src/history-cache.ts'

it('reuses only validated values with the same file fingerprint', async () => {
  const cache = new ValidatedHistoryCache<string>()
  const load = vi.fn(async () => 'parsed history')
  expect(await cache.get('workspace/session', 'dev:ino:size:mtime-1', load)).toBe('parsed history')
  expect(await cache.get('workspace/session', 'dev:ino:size:mtime-1', load)).toBe('parsed history')
  expect(load).toHaveBeenCalledTimes(1)
  expect(await cache.get('workspace/session', 'dev:ino:size:mtime-2', load)).toBe('parsed history')
  expect(load).toHaveBeenCalledTimes(2)
})

it('evicts by aggregate weight and does not retain an oversized entry', async () => {
  const cache = new ValidatedHistoryCache<string>(256, 10)
  const load = vi.fn(async () => 'value')
  await cache.get('a', '1', load, value => value.length + 1)
  await cache.get('b', '1', load, value => value.length + 1)
  await cache.get('b', '1', load, value => value.length + 1)
  await cache.get('a', '1', load, value => value.length + 1)
  expect(load).toHaveBeenCalledTimes(3)
  await cache.get('a', '2', load, () => 11)
  await cache.get('a', '2', load, () => 11)
  expect(load).toHaveBeenCalledTimes(5)
})
