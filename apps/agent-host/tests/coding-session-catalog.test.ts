import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import fs from 'node:fs'
import { syncBuiltinESMExports } from 'node:module'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { readCodingSessionEntries, persistCodingSessions, readCodingSessionCatalog, renameSavedCodingSession, sessionFileFor, SessionIndexError } from '../src/coding-session-catalog.ts'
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

it('keeps indexed sessions visible when Pi cannot summarize the log directory', async () => {
  const root = fixture.temp()
  const state = join(root, '.mcu-desktop')
  mkdirSync(join(state, 'config'), { recursive: true })
  mkdirSync(join(state, 'agent'), { recursive: true })
  writeFileSync(join(state, 'config', 'sessions.json'), JSON.stringify([
    { id: 'saved', name: 'Saved history', createdAt: 100, updatedAt: 200, agentPreset: 'mcu' },
  ]))
  // A file where Pi expects its session directory exercises the fallback path.
  writeFileSync(join(state, 'agent', 'sessions'), 'not a directory')
  await expect(readCodingSessionCatalog(state)).resolves.toMatchObject([
    { id: 'saved', name: 'Saved history', createdAt: 100, updatedAt: 200, blank: true },
  ])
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

it('keeps valid legacy rows and unknown presets without rewriting them', () => {
  const root = fixture.temp()
  const state = join(root, '.mcu-desktop')
  const file = join(state, 'config', 'sessions.json')
  mkdirSync(join(state, 'config'), { recursive: true })
  writeFileSync(file, JSON.stringify([
    { id: 'legacy', name: 'Legacy' },
    { id: 'future', name: 'Future', agentPreset: 'template' },
  ]))
  expect(readCodingSessionEntries(state)).toEqual([
    { id: 'legacy', name: 'Legacy' },
    { id: 'future', name: 'Future', agentPreset: 'template' },
  ])
  expect(readFileSync(file, 'utf8')).toContain('"template"')
})

it('changes only the addressed saved title and preserves unknown preset metadata', () => {
  const state = join(fixture.temp(), 'saved')
  const other = join(fixture.temp(), 'other')
  const sameId = { id: 'same', name: 'Original', createdAt: 123, agentPresetRaw: { variant: 'future-preset' } }
  const neighbour = { id: 'neighbour', name: 'Neighbour', blank: true }
  persistCodingSessions(state, [sameId, neighbour])
  persistCodingSessions(other, [sameId])
  const index = join(state, 'config', 'sessions.json')
  const before = readFileSync(index)
  expect(renameSavedCodingSession(state, 'missing', 'Wrong')).toBe(false)
  expect(readFileSync(index)).toEqual(before)
  expect(renameSavedCodingSession(state, sameId.id, 'New title')).toBe(true)
  expect(readCodingSessionEntries(state)).toEqual([{ ...sameId, name: 'New title', titleSource: 'user' }, neighbour])
  expect(readCodingSessionEntries(other)).toEqual([sameId])
})

it('rejects duplicate session ids instead of merging their presets', () => {
  const root = fixture.temp()
  const state = join(root, '.mcu-desktop')
  const file = join(state, 'config', 'sessions.json')
  mkdirSync(join(state, 'config'), { recursive: true })
  writeFileSync(file, JSON.stringify([
    { id: 'same', name: 'Standard', agentPreset: 'standard' },
    { id: 'same', name: 'MCU', agentPreset: 'mcu' },
  ]))
  const before = readFileSync(file)
  expect(() => readCodingSessionEntries(state)).toThrow(SessionIndexError)
  expect(readFileSync(file)).toEqual(before)
})

it('preserves non-string preset values when rewriting the index', () => {
  const root = fixture.temp()
  const state = join(root, '.mcu-desktop')
  const file = join(state, 'config', 'sessions.json')
  mkdirSync(join(state, 'config'), { recursive: true })
  writeFileSync(file, JSON.stringify([
    { id: 'nullish', name: 'Nullish', agentPreset: null },
    { id: 'numeric', name: 'Numeric', agentPreset: 7 },
    { id: 'blank-id', name: 'Blank', agentPreset: '' },
  ]))
  const rows = readCodingSessionEntries(state)
  expect(rows[0]).toMatchObject({ id: 'nullish', agentPresetRaw: null })
  expect(rows[1]).toMatchObject({ id: 'numeric', agentPresetRaw: 7 })
  expect(rows[2]).toMatchObject({ id: 'blank-id', agentPresetRaw: '' })
  persistCodingSessions(state, [{ ...rows[0]!, name: 'Renamed' }, ...rows.slice(1)])
  const rewritten = JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>[]
  expect(rewritten[0]).toEqual({ id: 'nullish', name: 'Renamed', agentPreset: null })
  expect(rewritten[1]?.['agentPreset']).toBe(7)
  expect(rewritten[2]?.['agentPreset']).toBe('')
})

it('rejects a corrupt index instead of treating it as an empty legacy index', () => {
  const root = fixture.temp()
  const state = join(root, '.mcu-desktop')
  const file = join(state, 'config', 'sessions.json')
  mkdirSync(join(state, 'config'), { recursive: true })
  writeFileSync(file, '{"broken":')
  const before = readFileSync(file)
  expect(() => readCodingSessionEntries(state, 'fallback')).toThrow(SessionIndexError)
  expect(readFileSync(file)).toEqual(before)
})
