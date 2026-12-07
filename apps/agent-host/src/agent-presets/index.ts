/**
 * Built-in Agent preset registry for Coding sessions.
 *
 * Presets are code-defined compositions, not workspace resources: a preset
 * chooses prompt sections, tool groups and bundled skill roots, but never
 * grants permissions, MCP trust, project-resource trust or model access.
 */
import type { AgentPresetView } from '@mcustudio/desktop-protocol'

/** Presets that can compose a Coding session in this release. */
export type AgentPresetId = 'standard' | 'mcu' | 'knowledge'

/** Reserved identities that stay out of the selectable roster until implemented. */
export type ReservedAgentPresetId = 'template'

/** Capabilities a preset may add to the common Coding composition. */
export interface AgentPresetCapabilities {
  readonly embeddedSkills: boolean
  readonly knowledge: 'none' | 'query'
  readonly vendorSkills: boolean
}

/** One built-in composition definition. */
export interface AgentPresetDefinition {
  readonly id: AgentPresetId
  readonly name?: string
  readonly description?: string
  readonly promptVariant: AgentPresetId
  readonly capabilities: AgentPresetCapabilities
}

/** Safe default when no user preference is stored or it is not selectable. */
export const DEFAULT_AGENT_PRESET: AgentPresetId = 'mcu'

/** Whether an untrusted value names a selectable built-in preset. */
export function isAgentPresetId(value: unknown): value is AgentPresetId {
  return AGENT_PRESETS.some((preset) => preset.id === value)
}

function presetContent(preset: AgentPresetDefinition): string {
  return [
    `id: ${preset.id}`,
    ...(preset.description === undefined ? [] : [`description: ${preset.description}`]),
    'capabilities:',
    `  embeddedSkills: ${preset.capabilities.embeddedSkills}`,
    `  knowledge: ${preset.capabilities.knowledge}`,
    `  vendorSkills: ${preset.capabilities.vendorSkills}`,
  ].join('\n')
}

/** The only presets this release exposes. */
export const AGENT_PRESETS: readonly AgentPresetDefinition[] = [
  {
    id: 'standard',
    promptVariant: 'standard',
    capabilities: {
      embeddedSkills: false,
      knowledge: 'none',
      vendorSkills: false,
    },
  },
  {
    id: 'mcu',
    name: 'MCU 开发',
    description: '固件工程开发，使用随附嵌入式 Skill 和知识能力。',
    promptVariant: 'mcu',
    capabilities: {
      embeddedSkills: true,
      knowledge: 'query',
      vendorSkills: false,
    },
  },
  {
    id: 'knowledge',
    name: '厂商知识制作',
    description: '从厂商设计仓的原厂资料和 SDK 制作可安装的知识包。',
    promptVariant: 'knowledge',
    capabilities: {
      embeddedSkills: false,
      knowledge: 'none',
      vendorSkills: true,
    },
  },
]

export type AgentPresetResolution =
  | { readonly ok: true; readonly preset: AgentPresetDefinition }
  | { readonly ok: false; readonly code: 'agent-preset/invalid' | 'agent-preset/not-found' | 'agent-preset/unavailable'; readonly message: string }

function malformed(id: string): boolean {
  return id.trim() === '' || id.length > 128
}

/**
 * Resolve a requested preset. Unknown or reserved identities are reported as
 * not found so an explicit request is visible instead of falling back.
 * @param id - Requested preset identity; undefined selects the default.
 * @returns The definition or a typed failure.
 */
export function resolveRequestedAgentPreset(id: string | undefined): AgentPresetResolution {
  if (id === undefined) {
    const preset = AGENT_PRESETS.find((row) => row.id === DEFAULT_AGENT_PRESET)
    return preset === undefined
      ? { ok: false, code: 'agent-preset/unavailable', message: 'The default Agent preset is unavailable.' }
      : { ok: true, preset }
  }
  if (malformed(id)) return { ok: false, code: 'agent-preset/invalid', message: 'The Agent preset id is invalid.' }
  const preset = AGENT_PRESETS.find((row) => row.id === id)
  return preset === undefined
    ? { ok: false, code: 'agent-preset/not-found', message: `Agent preset ${id} is not available.` }
    : { ok: true, preset }
}

/**
 * Resolve a preset stored with an existing session. A missing legacy value
 * means MCU; an unknown saved value stays unavailable and must not be silently
 * rewritten to the default.
 * @param id - Saved preset identity.
 * @returns The definition or an unavailable failure.
 */
export function resolveSavedAgentPreset(id: string | undefined): AgentPresetResolution {
  if (id === undefined) return resolveRequestedAgentPreset(DEFAULT_AGENT_PRESET)
  if (malformed(id)) return { ok: false, code: 'agent-preset/unavailable', message: 'The saved Agent preset id is invalid.' }
  const preset = AGENT_PRESETS.find((row) => row.id === id)
  return preset === undefined
    ? { ok: false, code: 'agent-preset/unavailable', message: `Saved Agent preset ${id} is unavailable.` }
    : { ok: true, preset }
}

/**
 * Return the selectable roster. `standard` omits display copy so DSH can use
 * its built-in locale; MCU publishes its own copy.
 * @param defaultId - Effective new-session default; only a registered id is honored.
 * @returns Roster rows with exactly one default.
 */
export function agentPresetRoster(defaultId: string = DEFAULT_AGENT_PRESET): readonly AgentPresetView[] {
  const effectiveDefault = isAgentPresetId(defaultId) ? defaultId : DEFAULT_AGENT_PRESET
  return AGENT_PRESETS.map((preset) => ({
    id: preset.id,
    ...(preset.name === undefined ? {} : { name: preset.name }),
    ...(preset.description === undefined ? {} : { description: preset.description }),
    isDefault: preset.id === effectiveDefault,
    content: presetContent(preset),
  }))
}

/**
 * Explain why a saved preset cannot compose a session.
 * @param id - Saved preset identity.
 * @returns A display reason, or undefined when the preset is usable.
 */
export function savedAgentPresetProblem(id: string | undefined): string | undefined {
  const resolved = resolveSavedAgentPreset(id)
  return resolved.ok ? undefined : resolved.message
}
