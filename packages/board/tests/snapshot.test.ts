import { expect, it } from 'vitest'
import { readApplicableBoard, readStoredBoard } from '@agent-desktop/board'

it('keeps invalid config, missing bindings, and malformed bindings distinct', () => {
  const root = 'unused-project'
  expect(readApplicableBoard(root, { invalid: true, boardBinding: {} })).toEqual({
    status: 'unavailable', reason: 'invalid-project-config',
  })
  expect(readApplicableBoard(root, {})).toEqual({ status: 'unbound' })
  expect(readApplicableBoard(root, { boardBinding: {} })).toEqual({ status: 'unavailable', reason: 'invalid-binding' })
  expect(readStoredBoard(root, {})).toEqual({ status: 'unavailable', reason: 'invalid-binding' })
})
