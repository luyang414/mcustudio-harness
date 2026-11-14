import { createHmac, randomBytes } from 'node:crypto'
import { canonicalJson } from '@agent-desktop/event-store'
import type { ContextWithSystemEvent } from '@earendil-works/pi-coding-agent'

function record(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : undefined
}

function label(value: unknown): string | undefined {
  return typeof value === 'string' && /^[a-z0-9_.:/-]{1,160}$/iu.test(value) ? value : undefined
}

export function requestRoute(provider: unknown, api: unknown, model: unknown, effort?: unknown) {
  const p = label(provider)
  const a = label(api)
  const m = label(model)
  const e = label(effort)
  if (p === undefined || a === undefined || m === undefined) return undefined
  return { provider: p, api: a, model: m, ...(e === undefined ? {} : { effort: e }) }
}

const roles = new Set(['system', 'user', 'assistant', 'toolResult', 'custom', 'compactionSummary', 'branchSummary', 'bashExecution'])
const blocks = new Set(['text', 'image', 'thinking', 'toolCall'])

/** Only counts and keyed, process-local identifiers survive the provider boundary. */
export function createRequestEvidence() {
  const key = randomBytes(32)
  const versionOf = (value: unknown): string | undefined => {
    try { return createHmac('sha256', key).update(canonicalJson(value)).digest('hex') }
    catch { return undefined }
  }
  type Shape = ReturnType<typeof describe>
  function describe(messages: ContextWithSystemEvent['messages']) {
    const roleCounts: Record<string, number> = {}
    const blockCounts: Record<string, number> = {}
    const systems: unknown[] = []
    for (const message of messages) {
      const role = roles.has(message.role) ? message.role : 'other'
      roleCounts[role] = (roleCounts[role] ?? 0) + 1
      if (message.role === 'system') systems.push({ content: message.content, sections: message.sections ?? {} })
      if (!('content' in message) || !Array.isArray(message.content)) continue
      for (const value of message.content) {
        const type = record(value)?.['type']
        const block = typeof type === 'string' && blocks.has(type) ? type : 'other'
        blockCounts[block] = (blockCounts[block] ?? 0) + 1
      }
    }
    return { roles: roleCounts, blocks: blockCounts, systemVersion: versionOf(systems)! }
  }
  let shape: Shape | undefined
  return {
    prepare(messages: ContextWithSystemEvent['messages']) { shape = describe(messages) },
    clear() { shape = undefined },
    request(payload: unknown, configuredRoute: ReturnType<typeof requestRoute>, historyLeaf?: string | null, compactionEntry?: string) {
      const tools = record(payload)?.['tools']
      const toolSchemaVersion = Array.isArray(tools) ? versionOf(tools) : undefined
      return {
        version: 1,
        ...(configuredRoute === undefined ? {} : { configuredRoute }),
        ...shape,
        ...(typeof historyLeaf !== 'string' ? {} : { historyLeaf }),
        ...(compactionEntry === undefined ? {} : { compactionEntry }),
        ...(!Array.isArray(tools) ? {} : { toolCount: tools.length }),
        ...(toolSchemaVersion === undefined ? {} : { toolSchemaVersion }),
      }
    },
  }
}
