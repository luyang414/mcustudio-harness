import { describe, expect, it } from 'vitest'
import {
  createCompositionGuard,
  handleApprovalKey,
  readApprovalKey,
  type ApprovalDecision,
  type ApprovalKeyHandlerEvent,
  type ApprovalKeyTarget,
} from '../approval-keys'

const emptyTarget: ApprovalKeyTarget = { closest: () => null, contains: () => false }
const cardTarget: ApprovalKeyTarget = { closest: () => null, contains: () => true }

function press(overrides: Partial<ApprovalKeyHandlerEvent> = {}) {
  let prevented = 0
  let stopped = 0
  const event: ApprovalKeyHandlerEvent = {
    key: 'Enter',
    repeat: false,
    ctrlKey: false,
    metaKey: false,
    altKey: false,
    shiftKey: false,
    defaultPrevented: false,
    isComposing: false,
    keyCode: 13,
    composing: false,
    compositionEnded: false,
    target: emptyTarget,
    currentTarget: cardTarget,
    activeElement: emptyTarget,
    preventDefault: () => { prevented += 1 },
    stopPropagation: () => { stopped += 1 },
    ...overrides,
  }
  const decisions: ApprovalDecision[] = []
  const outcome = handleApprovalKey(event, (decision) => decisions.push(decision))
  return { event, outcome, decisions, prevented, stopped }
}

/** `closest()` answers only for the named CSS token, like a real focused element. */
function matchingTarget(token: string): ApprovalKeyTarget {
  return {
    closest: (selectors) => (selectors.includes(token) ? {} : null),
    contains: () => false,
  }
}

describe('scoped approval keys (DSH-B1-03 behavior)', () => {
  it('allows once on Enter and rejects once on Escape inside the card', () => {
    expect(press().decisions).toEqual(['allow'])
    expect(press({ key: 'Escape' }).decisions).toEqual(['reject'])
    const enter = press()
    expect(enter.prevented).toBe(1)
    expect(enter.stopped).toBe(1)
  })

  it('ignores keys when focus is outside the card scope', () => {
    const result = press({ currentTarget: { closest: () => null, contains: () => false } })
    expect(result.outcome).toEqual({ consume: false, decision: null })
    expect(result.decisions).toEqual([])
    expect(result.prevented).toBe(0)
  })

  it.each(['input', 'textarea', 'select', 'contenteditable'])(
    'ignores keys from %s',
    (token) => {
      expect(press({ target: matchingTarget(token) }).decisions).toEqual([])
    },
  )

  it('skips Enter on an interactive target so a button click is not doubled', () => {
    expect(press({ target: matchingTarget('button') }).decisions).toEqual([])
    expect(press({ target: matchingTarget('a[href]') }).decisions).toEqual([])
    expect(press({ target: matchingTarget('[role="button"]') }).decisions).toEqual([])
  })

  it('still lets Escape work when an interactive element has focus', () => {
    expect(press({ key: 'Escape', target: matchingTarget('button') }).decisions).toEqual(['reject'])
  })

  it.each(['ctrlKey', 'metaKey', 'altKey', 'shiftKey'] as const)(
    'ignores %s combinations',
    (modifier) => {
      expect(press({ [modifier]: true }).decisions).toEqual([])
    },
  )

  it('ignores defaultPrevented and unrelated keys', () => {
    expect(press({ defaultPrevented: true }).decisions).toEqual([])
    expect(press({ key: 'a' }).decisions).toEqual([])
  })

  it.each([
    ['repeat', { repeat: true }],
    ['composition in progress', { composing: true }],
    ['composition just ended', { compositionEnded: true }],
    ['native isComposing', { isComposing: true }],
    ['IME keyCode 229', { keyCode: 229 }],
  ] as const)('consumes but does not answer during %s', (_name, override) => {
    const result = press(override)
    expect(result.outcome).toEqual({ consume: true, decision: null })
    expect(result.decisions).toEqual([])
    expect(result.prevented).toBe(1)
    expect(result.stopped).toBe(1)
  })

  it('readApprovalKey is pure and does not mutate the event', () => {
    const result = press()
    expect(readApprovalKey(result.event)).toEqual({ consume: true, decision: 'allow' })
    expect(result.prevented).toBe(1)
  })
})

describe('composition lifetime guard', () => {
  it('guards the closing keydown and clears on keyup', () => {
    const guard = createCompositionGuard()
    expect(guard.guards({ isComposing: false, keyCode: 13 })).toBe(false)
    guard.start()
    expect(guard.guards({ isComposing: false, keyCode: 13 })).toBe(true)
    guard.end()
    expect(guard.guards({ isComposing: false, keyCode: 13 })).toBe(true)
    expect(guard.guards({ isComposing: false, keyCode: 13 })).toBe(false)
    guard.end()
    guard.release()
    expect(guard.guards({ isComposing: false, keyCode: 13 })).toBe(false)
  })

  it('guards native IME events and resets on window blur', () => {
    const guard = createCompositionGuard()
    expect(guard.guards({ isComposing: true, keyCode: 13 })).toBe(true)
    expect(guard.guards({ isComposing: false, keyCode: 229 })).toBe(true)
    guard.start()
    guard.blur()
    expect(guard.guards({ isComposing: false, keyCode: 13 })).toBe(false)
  })
})
