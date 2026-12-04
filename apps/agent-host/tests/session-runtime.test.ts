import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { HostSessionHandle } from '@agent-desktop/runtime-pi'
import { afterEach, expect, it, vi } from 'vitest'
import { SessionRuntime } from '../src/session/runtime.js'
import { CodingSubmissionQueue } from '../src/session/submission-queue.js'
import { CodingTurnRuntime } from '../src/session/turn-runtime.js'

const roots: string[] = []
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
})

it('releases a Pi subscription before disposing its handle once', () => {
  const events: string[] = []
  const handle = {
    session: { subscribe: () => () => events.push('unsubscribe') },
    dispose() { events.push('dispose') },
  } as unknown as HostSessionHandle
  const runtime = new SessionRuntime('agent', 'alpha')
  runtime.attach(handle)
  runtime.subscribe(handle, vi.fn())
  runtime.disposeHandle()
  runtime.disposeHandle()
  expect(events).toEqual(['unsubscribe', 'dispose'])
  expect(runtime.handle).toBeUndefined()
})

it('cleans the session turn view while retaining its change recorder across a switch', async () => {
  const execution = new CodingTurnRuntime(async () => undefined)
  const recorder = execution.changesFor('alpha')
  execution.activeTurnKey = 'turn-1'
  execution.historyTurnCount = 1
  execution.streamingAssistant = 'partial response'
  execution.changedFiles.add('main.c')
  execution.fileBackups.set('main.c', null)
  execution.clearSessionView()
  expect(execution.activeTurnKey).toBeUndefined()
  expect(execution.historyTurnCount).toBe(0)
  expect(execution.streamingAssistant).toBe('')
  expect(execution.changedFiles.size).toBe(0)
  expect(execution.fileBackups.size).toBe(0)
  expect(execution.fileSnapshotVersion).toBe(1)
  expect(execution.changes('alpha')).toBe(recorder)
  await execution.disposeAllChanges()
})

it('unlocks a repaired submission journal and clears its live queue at session close', () => {
  const root = mkdtempSync(join(tmpdir(), 'session-submissions-'))
  roots.push(root)
  const session = 'alpha'
  const folder = join(root, 'submissions', createHash('sha256').update(session).digest('hex'))
  const journal = join(folder, 'receipts.json')
  mkdirSync(folder, { recursive: true })
  writeFileSync(journal, '{')
  const queue = new CodingSubmissionQueue(root)
  const restore = () => queue.restoreSubmissions(session, [], vi.fn())
  restore()
  expect(queue.journalBroken).toBe(true)
  expect(queue.pendingFor(session, session)).toBe(true)

  writeFileSync(journal, JSON.stringify({ revision: 1, receipts: [] }))
  restore()
  expect(queue.submissions?.sessionId).toBe(session)
  expect(queue.journalBroken).toBe(false)
  expect(queue.pendingFor(session, session)).toBe(false)

  queue.sync(['steer'], ['follow up'])
  queue.durableQueue.set('request', { token: 'token', text: 'queued' })
  queue.dispatched.add('request')
  queue.cancelling = true
  expect(queue.deliveryPending()).toBe(true)
  queue.clearSession()
  expect(queue.view()).toEqual({ items: [], recovery: undefined })
  expect(queue.submissions).toBeUndefined()
  expect(queue.deliveryPending()).toBe(false)
  expect(queue.dispatched.size).toBe(0)
  expect(queue.cancelling).toBe(false)
})
