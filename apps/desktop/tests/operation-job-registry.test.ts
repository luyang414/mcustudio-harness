import { expect, it, vi } from 'vitest'
import { OperationJobRegistry, type OperationJobControl } from '../src/operation-job-registry.ts'

it('keeps an adopted Job while processes remain and closes it only after release evidence', () => {
  let active = 2
  const control: OperationJobControl = {
    activeProcessCount: vi.fn(() => active),
    terminate: vi.fn(() => { active = 0 }),
    close: vi.fn(),
  }
  const registry = new OperationJobRegistry(control)

  registry.adopt('op-1', '9007199254740993')
  expect(registry.activeProcesses('op-1')).toBe(2)
  expect(registry.release('op-1')).toBe(false)
  expect(control.close).not.toHaveBeenCalled()
  expect(registry.has('op-1')).toBe(true)

  active = 0
  expect(registry.release('op-1')).toBe(true)
  expect(control.close).toHaveBeenCalledWith(9007199254740993n)
  expect(registry.has('op-1')).toBe(false)
})

it('can terminate a Job after its operation Host has disappeared', () => {
  const control: OperationJobControl = {
    activeProcessCount: vi.fn(() => 0),
    terminate: vi.fn(),
    close: vi.fn(),
  }
  const registry = new OperationJobRegistry(control)
  registry.adopt('op-2', '4096')
  registry.terminate('op-2', 73)
  expect(control.terminate).toHaveBeenCalledWith(4096n, 73)
})

it('rejects malformed or conflicting Job ownership without replacing the current handle', () => {
  const control: OperationJobControl = { activeProcessCount: () => 0, terminate: vi.fn(), close: vi.fn() }
  const registry = new OperationJobRegistry(control)
  expect(() => registry.adopt('op-3', '-1')).toThrow(/invalid Job handle/)
  registry.adopt('op-3', '100')
  expect(() => registry.adopt('op-3', '101')).toThrow(/already has a Job/)
  expect(registry.activeProcesses('op-3')).toBe(0)
})
