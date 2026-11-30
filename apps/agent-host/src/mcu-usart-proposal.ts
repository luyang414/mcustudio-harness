/**
 * USART1 只读 proposal 的入参校验。
 *
 * 工具只记录本轮建议，不写文件；实际写入仍走现有编辑工具和真实 Diff。
 * 会话、轮次身份由 Pi 的工具调用记录绑定，不进入模型可伪造的参数。
 */
export interface UsartProposal {
  readonly instance: 'USART1'
  readonly pins: {
    readonly before: readonly string[]
    readonly after: readonly string[]
  }
  readonly clock: {
    readonly before: string
    readonly after: string
  }
  readonly baud?: {
    readonly before: number
    readonly after: number
  }
  readonly reason: string
}

const PIN = /^P[A-Z]\d{1,2}$/u

function record(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : undefined
}

function pins(value: unknown, name: string): readonly string[] {
  if (!Array.isArray(value) || value.length > 4) throw new Error(`${name} must be an array of 0-4 pins`)
  if (!value.every(item => typeof item === 'string' && PIN.test(item))) throw new Error(`${name} contains an invalid pin`)
  return [...new Set(value)]
}

export function parseUsartProposal(input: unknown): UsartProposal {
  const row = record(input)
  if (row === undefined) throw new Error('proposal must be an object')
  if (row['instance'] !== 'USART1') throw new Error('proposal.instance must be USART1')
  const pinRow = record(row['pins'])
  const clockRow = record(row['clock'])
  const reason = typeof row['reason'] === 'string' ? row['reason'].trim() : ''
  if (pinRow === undefined || clockRow === undefined) throw new Error('proposal requires pins and clock')
  if (typeof clockRow['before'] !== 'string' || typeof clockRow['after'] !== 'string'
    || clockRow['before'] === '' || clockRow['after'] === '') throw new Error('proposal.clock requires before and after')
  const baudRow = record(row['baud'])
  let baud: { before: number; after: number } | undefined
  if (baudRow !== undefined) {
    const before = baudRow['before']
    const after = baudRow['after']
    if (typeof before !== 'number' || !Number.isSafeInteger(before) || before <= 0
      || typeof after !== 'number' || !Number.isSafeInteger(after) || after <= 0) throw new Error('proposal.baud requires positive integers')
    baud = { before, after }
  }
  if (reason === '' || reason.length > 2048) throw new Error('proposal.reason must be 1-2048 characters')
  return {
    instance: 'USART1',
    pins: { before: pins(pinRow['before'], 'proposal.pins.before'), after: pins(pinRow['after'], 'proposal.pins.after') },
    clock: { before: clockRow['before'], after: clockRow['after'] },
    ...(baud === undefined ? {} : { baud }),
    reason,
  }
}
