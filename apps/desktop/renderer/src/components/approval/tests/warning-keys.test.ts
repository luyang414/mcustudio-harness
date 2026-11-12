import { describe, expect, it } from 'vitest'
import { createCompositionGuard } from '../approval-keys'
import {
  handleWarningEscape,
  readWarningEscape,
  type WarningKeyHandlerEvent,
} from '../warning-keys'

function escape(overrides: Partial<WarningKeyHandlerEvent> = {}) {
  let prevented = 0
  let stopped = 0
  let closed = 0
  const event: WarningKeyHandlerEvent = {
    key: 'Escape',
    repeat: false,
    defaultPrevented: false,
    ctrlKey: false,
    altKey: false,
    metaKey: false,
    shiftKey: false,
    compositionGuarded: false,
    preventDefault: () => { prevented += 1 },
    stopPropagation: () => { stopped += 1 },
    ...overrides,
  }
  const outcome = handleWarningEscape(event, () => { closed += 1 })
  return { event, outcome, prevented, stopped, closed }
}

describe('risk notice Esc layer', () => {
  it('closes only the notice and swallows the event before the card sees it', () => {
    const result = escape()
    expect(result.outcome).toEqual({ consume: true, dismiss: true })
    expect(result.closed).toBe(1)
    expect(result.prevented).toBe(1)
    expect(result.stopped).toBe(1)
  })

  it('consumes a repeated Esc without closing', () => {
    const result = escape({ repeat: true })
    expect(result.outcome).toEqual({ consume: true, dismiss: false })
    expect(result.closed).toBe(0)
    expect(result.stopped).toBe(1)
  })

  it.each(['ctrlKey', 'altKey', 'metaKey', 'shiftKey'] as const)(
    'ignores Escape with %s',
    (modifier) => {
      expect(escape({ [modifier]: true }).closed).toBe(0)
    },
  )

  it('ignores IME, modal layers, already-handled events and other keys', () => {
    expect(escape({ compositionGuarded: true }).closed).toBe(0)
    expect(escape({ behindModal: true }).closed).toBe(0)
    expect(escape({ defaultPrevented: true }).closed).toBe(0)
    expect(escape({ key: 'Enter' }).closed).toBe(0)
    expect(escape({ key: 'a' }).prevented).toBe(0)
  })

  it('keeps the card safe right after compositionend, then closes on the next Esc', () => {
    const guard = createCompositionGuard()
    guard.start()
    guard.end()
    const guarded = escape({ compositionGuarded: guard.guards({ isComposing: false, keyCode: 13 }) })
    expect(guarded.closed).toBe(0)
    expect(readWarningEscape({
      key: 'Escape', repeat: false, defaultPrevented: false,
      ctrlKey: false, altKey: false, metaKey: false, shiftKey: false,
      compositionGuarded: guard.guards({ isComposing: false, keyCode: 27 }),
    })).toEqual({ consume: true, dismiss: true })
  })
})
