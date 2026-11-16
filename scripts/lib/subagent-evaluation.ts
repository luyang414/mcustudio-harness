/** Pure accounting for read-only delegation; parent UI usage retains its existing meaning. */
export interface UsageTotals {
  input: number
  output: number
  cacheRead: number
  cacheWrite: number
  /** Observed component sums may be partial; total is published only when complete. */
  totalTokens?: number
  costUsd?: number
  complete: boolean
  modelAttempts: number
  toolCalls?: number
}

export function object(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : {}
}

const validCount = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
const validCost = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value) && value >= 0
const keys = ['input', 'output', 'cacheRead', 'cacheWrite'] as const

function empty(): UsageTotals {
  return { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, complete: true, modelAttempts: 0, toolCalls: 0 }
}

function add(target: UsageTotals, source: Record<string, unknown>): boolean {
  let valid = true
  for (const key of keys) {
    const value = source[key]
    if (validCount(value)) target[key] += value
    else valid = false
  }
  return valid
}

function finish(value: UsageTotals): void {
  if (value.complete) value.totalTokens = value.input + value.output + value.cacheRead + value.cacheWrite
}

/** Accept plain Pi messages, not transcript envelopes. Deduplicate terminal child results by session identity. */
export function summarizeDelegation(messages: readonly unknown[], costKnown = false) {
  const parent = empty()
  const children = empty()
  const statuses: Record<string, number> = {}
  const calls = new Set<string>()
  const settled = new Set<string>()
  const childIds = new Set<string>()
  let parentCost: number | undefined = costKnown ? 0 : undefined
  let childCost: number | undefined = costKnown ? 0 : undefined
  let rejectedDelegations = 0
  for (const raw of messages) {
    const message = object(raw)
    if (message['role'] === 'assistant') {
      parent.modelAttempts += 1
      const usage = object(message['usage'])
      const valid = add(parent, usage)
      parent.complete &&= valid && keys.some(key => Number(usage[key]) > 0)
      const cost = object(usage['cost'])['total']
      parentCost = parentCost !== undefined && validCost(cost) ? parentCost + cost : undefined
      for (const block of Array.isArray(message['content']) ? message['content'] : []) {
        const item = object(block)
        if (item['type'] !== 'toolCall') continue
        parent.toolCalls! += 1
        if (item['name'] === 'Agent' && typeof item['id'] === 'string') calls.add(item['id'])
      }
    }
    if (message['role'] !== 'toolResult' || message['toolName'] !== 'Agent') continue
    if (typeof message['toolCallId'] === 'string') {
      if (settled.has(message['toolCallId'])) continue
      settled.add(message['toolCallId'])
    }
    const details = object(message['details'])
    const id = details['childSessionId']
    const status = details['status']
    if (typeof id !== 'string' || !['completed', 'error', 'aborted'].includes(String(status))) {
      // Admission errors consume no child tokens. Unidentified successful results are incomplete evidence.
      if (message['isError'] === true && typeof id !== 'string') rejectedDelegations += 1
      else children.complete = false
      continue
    }
    if (childIds.has(id)) continue
    childIds.add(id)
    statuses[String(status)] = (statuses[String(status)] ?? 0) + 1
    const usage = object(details['usage'])
    const valid = add(children, usage)
    children.complete &&= valid && usage['measured'] === true
    children.modelAttempts += validCount(usage['modelAttempts']) ? usage['modelAttempts'] : validCount(usage['turns']) ? usage['turns'] : 0
    if (children.toolCalls !== undefined && validCount(usage['toolCalls'])) children.toolCalls += usage['toolCalls']
    else delete children.toolCalls
    childCost = childCost !== undefined && validCost(usage['cost']) ? childCost + usage['cost'] : undefined
  }
  const unsettledDelegations = [...calls].filter(id => !settled.has(id)).length
  children.complete &&= unsettledDelegations === 0
  const combined: UsageTotals = {
    input: parent.input + children.input, output: parent.output + children.output,
    cacheRead: parent.cacheRead + children.cacheRead, cacheWrite: parent.cacheWrite + children.cacheWrite,
    complete: parent.complete && children.complete,
    modelAttempts: parent.modelAttempts + children.modelAttempts,
    ...(children.toolCalls === undefined ? {} : { toolCalls: parent.toolCalls! + children.toolCalls }),
  }
  if (parent.complete && parentCost !== undefined) parent.costUsd = parentCost
  if (children.complete && childCost !== undefined) children.costUsd = childCost
  if (combined.complete && parentCost !== undefined && childCost !== undefined) combined.costUsd = parentCost + childCost
  for (const value of [parent, children, combined]) finish(value)
  return { parent, children, combined, delegations: childIds.size, rejectedDelegations, unsettledDelegations, statuses }
}

export function evaluationSchedule(tasks: readonly string[], repetitions: number): { task: string; repetition: number; variant: 'baseline' | 'candidate' }[] {
  if (!Number.isSafeInteger(repetitions) || repetitions < 1 || repetitions > 10) throw new Error('repetitions must be 1–10')
  return Array.from({ length: repetitions }, (_, index) => tasks.flatMap(task =>
    (index % 2 === 0 ? ['baseline', 'candidate'] as const : ['candidate', 'baseline'] as const)
      .map(variant => ({ task, repetition: index + 1, variant })))).flat()
}
