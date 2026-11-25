/**
 * Prompt bundle versioning (SP-14).
 *
 * The version is a canonical content hash over the effective static prefix:
 * the system prompt plus the tool declarations (name, description, parameters)
 * plus the skill catalog entries (name, description). Dynamic suffixes and
 * loaded skill bodies are excluded because they change per request or turn.
 *
 * A stable hash lets evaluation baselines, prompt-cache audits, and session
 * history agree on exactly which prompt/tool/skill-index bundle produced a
 * response. It is deliberately a content hash, not a hand-maintained semver.
 */
import { createHash } from 'node:crypto'

export interface PromptBundleInput {
  readonly systemPrompt: string
  readonly tools?: readonly unknown[]
  readonly skillCatalog?: readonly unknown[]
}

function sortValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortValue)
  if (value !== null && typeof value === 'object') {
    const source = value as Record<string, unknown>
    const sorted: Record<string, unknown> = {}
    for (const key of Object.keys(source).sort()) {
      const item = source[key]
      if (typeof item === 'function' || typeof item === 'undefined') continue
      sorted[key] = sortValue(item)
    }
    return sorted
  }
  return value
}

/** Deterministic JSON with object keys sorted; functions and undefined dropped. */
export function canonicalPromptJson(value: unknown): string {
  return JSON.stringify(sortValue(value))
}

export function promptBundleVersion(input: PromptBundleInput): string {
  const payload = canonicalPromptJson({
    format: 'mcustudio-prompt-bundle/0.1',
    system_prompt: input.systemPrompt,
    tools: input.tools ?? [],
    skill_catalog: input.skillCatalog ?? [],
  })
  return `sha256:${createHash('sha256').update(payload, 'utf8').digest('hex')}`
}
