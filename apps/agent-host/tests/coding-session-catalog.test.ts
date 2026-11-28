import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import fs from 'node:fs'
import { syncBuiltinESMExports } from 'node:module'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { persistCodingSessions, readCodingSessionCatalog, sessionFileFor } from '../src/coding-session-catalog.ts'
import { codingFixture } from './coding-fixture.ts'

const fixture = codingFixture()

afterEach(() => {
  vi.restoreAllMocks()
  syncBuiltinESMExports()
})

it('reads legacy session times and blankness through Pi without modifying logs or opening an Agent', async () => {
  const root = fixture.temp()
  const host = await fixture.open(root, [{ text: 'saved history' }], { sessionId: 'desktop-session' })
  await host.start()
  const beforePrompt = Date.now()
  expect(await host.prompt('old conversation')).toBe(true)
  const afterPrompt = Date.now()
  const empty = await host.createSession('Empty')
  expect(empty).toBeTruthy()
  const summaries = host.snapshot().coding!.sessions!
  await host.dispose()
  const state = join(root, '.mcu-desktop')
  const index = join(state, 'config', 'sessions.json')
  // Upgrade compatibility: the earlier index stored just names and local IDs.
  writeFileSync(index, JSON.stringify(summaries.map(({ id, name }) => ({ id, name }))))
  const log = sessionFileFor(join(state, 'agent'), 'desktop-session')
  const records = readFileSync(log, 'utf8').trim().split('\n').map(line => JSON.parse(line) as Record<string, unknown>)
  expect(records[0]?.['cwd']).toBe(root)
  // Older builds wrote the launcher's cwd into headers; directory membership
  // must stay authoritative without rewriting those existing files.
  records[0]!['cwd'] = 'C:/old-launcher-directory'
  writeFileSync(log, records.map(row => JSON.stringify(row)).join('\n') + '\n')
  const bytes = readFileSync(log)
  const indexBytes = readFileSync(index)
  const listed = await readCodingSessionCatalog(state)
  const prior = listed.find(row => row.id === 'desktop-session')!
  expect(prior.blank).toBe(false)
  expect(prior.updatedAt).toBeGreaterThanOrEqual(beforePrompt)
  expect(prior.updatedAt).toBeLessThanOrEqual(afterPrompt)
  expect(listed.find(row => row.id === empty)).toMatchObject({ name: 'Empty', blank: true })
  expect(readFileSync(log)).toEqual(bytes)
  expect(readFileSync(index)).toEqual(indexBytes)
})

it('writes coding state under MCU_STATE_ROOT instead of the workspace', async () => {
  const root = fixture.temp()
  const stateRoot = join(root, 'stable-state')
  const host = await fixture.open(root, [{ text: 'ok' }], { env: { MCU_STATE_ROOT: stateRoot } })
  await host.start()
  expect(await host.prompt('state root')).toBe(true)
  expect(existsSync(join(stateRoot, 'config', 'sessions.json'))).toBe(true)
  expect(existsSync(join(root, '.mcu-desktop'))).toBe(false)
  await host.dispose()
})

it('lists an unopened directory as empty without creating a default conversation or state directory', async () => {
  const root = fixture.temp()
  expect(await readCodingSessionCatalog(join(root, '.mcu-desktop'))).toEqual([])
  expect(existsSync(join(root, '.mcu-desktop'))).toBe(false)
})

it('retries a transient rename lock when persisting the session index', () => {
  const root = fixture.temp()
  const state = join(root, '.mcu-desktop')
  const error = Object.assign(new Error('EPERM: operation not permitted'), { code: 'EPERM' })
  const spy = vi.spyOn(fs, 'renameSync').mockImplementationOnce(() => { throw error })
  syncBuiltinESMExports()
  expect(() => persistCodingSessions(state, [{ id: 'same', name: 'Needle' }])).not.toThrow()
  expect(JSON.parse(readFileSync(join(state, 'config', 'sessions.json'), 'utf8'))).toEqual([{ id: 'same', name: 'Needle' }])
  expect(spy).toHaveBeenCalledTimes(2)
})
