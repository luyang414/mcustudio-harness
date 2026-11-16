/** App-only overrides keyed by the real provider/model route. */
export interface ModelMetadataOverride {
  readonly name?: string
  readonly contextWindow?: number
  readonly maxTokens?: number
  readonly vision?: boolean
  readonly reasoning?: false | Readonly<Record<string, string>>
}

export interface ModelOverride extends ModelMetadataOverride {
  readonly providerId: string
  readonly modelId: string
}

export const MODEL_REASONING_LEVELS = ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'] as const

function record(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : undefined
}

function validText(value: unknown, max: number): value is string {
  return typeof value === 'string' && value.trim() !== '' && value.length <= max && !value.includes('\u0000')
}

function capacity(value: unknown, min: number): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= min && value <= 4_000_000
}

/** Reject unknown fields on the write boundary, including credentials and routing fields. */
export function parseModelOverride(value: unknown): ModelOverride | undefined {
  const row = record(value)
  if (row === undefined || !Object.keys(row).every(key =>
    ['providerId', 'modelId', 'name', 'contextWindow', 'maxTokens', 'vision', 'reasoning'].includes(key))) return undefined
  const { providerId, modelId, name, contextWindow, maxTokens, vision, reasoning } = row
  if (!validText(providerId, 200) || !validText(modelId, 200)
    || (name !== undefined && !validText(name, 200))
    || (contextWindow !== undefined && !capacity(contextWindow, 1_024))
    || (maxTokens !== undefined && !capacity(maxTokens, 1))
    || (typeof contextWindow === 'number' && typeof maxTokens === 'number' && maxTokens > contextWindow)
    || (vision !== undefined && typeof vision !== 'boolean')) return undefined
  let efforts: ModelMetadataOverride['reasoning']
  if (reasoning === false) efforts = false
  else if (reasoning !== undefined) {
    const levels = record(reasoning)
    if (levels === undefined) return undefined
    const entries = Object.entries(levels)
    if (!entries.some(([level]) => level !== 'off') || !entries.every(([level, wire]) =>
      MODEL_REASONING_LEVELS.some(allowed => allowed === level) && validText(wire, 128))) return undefined
    efforts = Object.fromEntries(entries as [string, string][])
  }
  return { providerId, modelId, ...(name === undefined ? {} : { name }), ...(contextWindow === undefined ? {} : { contextWindow }),
    ...(maxTokens === undefined ? {} : { maxTokens }), ...(vision === undefined ? {} : { vision }), ...(efforts === undefined ? {} : { reasoning: efforts }) }
}

/** Read additive overrides from disk without rejecting unrelated preferences. */
export function readModelOverrides(value: unknown): ModelOverride[] {
  if (!Array.isArray(value)) return []
  const seen = new Set<string>()
  const result: ModelOverride[] = []
  for (const item of value.slice(0, 2_000)) {
    const row = parseModelOverride(item)
    if (row === undefined) continue
    const key = `${row.providerId}\u0000${row.modelId}`
    if (seen.has(key)) continue
    seen.add(key)
    if (Object.keys(row).length > 2) result.push(row)
  }
  return result
}
