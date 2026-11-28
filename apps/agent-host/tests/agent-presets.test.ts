import { describe, expect, it } from 'vitest'
import {
  AGENT_PRESETS,
  DEFAULT_AGENT_PRESET,
  agentPresetRoster,
  resolveRequestedAgentPreset,
  resolveSavedAgentPreset,
  savedAgentPresetProblem,
} from '../src/agent-presets/index.ts'

describe('Agent preset registry', () => {
  it('exposes standard and mcu with mcu as the only default', () => {
    expect(DEFAULT_AGENT_PRESET).toBe('mcu')
    expect(AGENT_PRESETS.map((preset) => preset.id)).toEqual(['standard', 'mcu'])
    const roster = agentPresetRoster()
    expect(roster.map((preset) => preset.id)).toEqual(['standard', 'mcu'])
    expect(roster.filter((preset) => preset.isDefault).map((preset) => preset.id)).toEqual(['mcu'])
    expect(roster[0]?.name).toBeUndefined()
    expect(roster[1]?.name).toBe('MCU 开发')
  })

  it('resolves the default and rejects unknown explicit requests', () => {
    expect(resolveRequestedAgentPreset(undefined)).toMatchObject({ ok: true, preset: { id: 'mcu' } })
    expect(resolveRequestedAgentPreset('standard')).toMatchObject({ ok: true, preset: { id: 'standard' } })
    expect(resolveRequestedAgentPreset('knowledge')).toMatchObject({ ok: false, code: 'agent-preset/not-found' })
    expect(resolveRequestedAgentPreset('')).toMatchObject({ ok: false, code: 'agent-preset/invalid' })
  })

  it('keeps unknown saved values unavailable instead of falling back', () => {
    expect(resolveSavedAgentPreset(undefined)).toMatchObject({ ok: true, preset: { id: 'mcu' } })
    expect(resolveSavedAgentPreset('template')).toMatchObject({ ok: false, code: 'agent-preset/unavailable' })
    expect(savedAgentPresetProblem('template')).toContain('unavailable')
    expect(savedAgentPresetProblem('mcu')).toBeUndefined()
  })
})
