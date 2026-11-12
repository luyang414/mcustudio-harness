import { describe, expect, it } from 'vitest'
import {
  INITIAL_HOST_CURSOR,
  beginHostInstance,
  decideHostEvent,
  decideView,
  parseDesktopView,
  parseSnapshot,
} from '@agent-desktop/desktop-protocol'
import type { EventFrame } from '@agent-desktop/desktop-protocol'
import { expectErr, expectOk, snapshotRecord } from './fixture.js'

function event(seq: number, hostInstanceId: string): EventFrame {
  return {
    t: 'event',
    hostInstanceId,
    seq,
    snapshot: expectOk(parseSnapshot(snapshotRecord())),
  }
}

describe('decideHostEvent', () => {
  it('accepts the first event of an instance', () => {
    const decision = decideHostEvent(INITIAL_HOST_CURSOR, event(0, 'host-1'))
    if (!decision.accept) throw new Error('expected accept')
    expect(decision.gap).toBe(false)
    expect(decision.cursor).toEqual({ hostInstanceId: 'host-1', seq: 0 })
  })

  it('accepts increasing seq and flags a gap', () => {
    const cursor = { hostInstanceId: 'host-1', seq: 4 }
    const adjacent = decideHostEvent(cursor, event(5, 'host-1'))
    if (!adjacent.accept) throw new Error('expected accept')
    expect(adjacent.gap).toBe(false)

    const jumped = decideHostEvent(cursor, event(7, 'host-1'))
    if (!jumped.accept) throw new Error('expected accept')
    expect(jumped.gap).toBe(true)
  })

  it('rejects duplicate and older seq', () => {
    const cursor = { hostInstanceId: 'host-1', seq: 5 }
    expect(decideHostEvent(cursor, event(5, 'host-1'))).toEqual({
      accept: false,
      reason: 'stale-seq',
    })
    expect(decideHostEvent(cursor, event(3, 'host-1'))).toEqual({
      accept: false,
      reason: 'stale-seq',
    })
  })

  it('rejects frames from a previous instance', () => {
    const accepted = decideHostEvent(beginHostInstance('host-1'), event(0, 'host-1'))
    if (!accepted.accept) throw new Error('expected accept')
    expect(decideHostEvent(accepted.cursor, event(0, 'host-0'))).toEqual({
      accept: false,
      reason: 'stale-instance',
    })
  })

  it('accepts a lower seq after switching instance', () => {
    const decision = decideHostEvent(beginHostInstance('host-2'), event(0, 'host-2'))
    if (!decision.accept) throw new Error('expected accept')
    expect(decision.cursor).toEqual({ hostInstanceId: 'host-2', seq: 0 })
  })
})

describe('decideView', () => {
  const first = { viewRevision: 1, connection: 'connected' as const }
  const same = { viewRevision: 1, connection: 'disconnected' as const }
  const next = { viewRevision: 2, connection: 'connected' as const }

  it('accepts the first view', () => {
    expect(decideView(undefined, first)).toEqual({ accept: true })
  })

  it('accepts only a higher revision', () => {
    expect(decideView(first, next)).toEqual({ accept: true })
    expect(decideView(first, same)).toEqual({ accept: false, reason: 'stale-revision' })
    expect(decideView(next, first)).toEqual({ accept: false, reason: 'stale-revision' })
  })
})

describe('parseDesktopView', () => {
  it('accepts a connected view with a snapshot', () => {
    const view = expectOk(
      parseDesktopView({
        viewRevision: 3,
        connection: 'connected',
        hostInstanceId: 'host-1',
        host: { pid: 4242 },
        snapshot: snapshotRecord(),
      }),
    )
    expect(view.host?.pid).toBe(4242)
    expect(view.snapshot?.pending[0]?.runId).toBe('run-1')
  })

  it('does not carry an actionable snapshot on disconnect', () => {
    const view = expectOk(
      parseDesktopView({ viewRevision: 4, connection: 'disconnected', snapshot: undefined }),
    )
    expect(view.snapshot).toBeUndefined()

    const error = expectErr(
      parseDesktopView({ viewRevision: 4, connection: 'disconnected', snapshot: snapshotRecord() }),
    )
    expect(error.path).toBe('view.snapshot')
  })

  it('rejects negative revisions and unknown connection states', () => {
    expect(expectErr(parseDesktopView({ viewRevision: -1, connection: 'connected' })).path).toBe(
      'view.viewRevision',
    )
    expect(expectErr(parseDesktopView({ viewRevision: 1, connection: 'sleeping' })).path).toBe(
      'view.connection',
    )
  })
})
