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
