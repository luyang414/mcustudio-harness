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
  it('exposes standard, mcu and knowledge with mcu as the only default', () => {
    expect(DEFAULT_AGENT_PRESET).toBe('mcu')
    expect(AGENT_PRESETS.map((preset) => preset.id)).toEqual(['standard', 'mcu', 'knowledge'])
    const roster = agentPresetRoster()
    expect(roster.map((preset) => preset.id)).toEqual(['standard', 'mcu', 'knowledge'])
    expect(roster.filter((preset) => preset.isDefault).map((preset) => preset.id)).toEqual(['mcu'])
    expect(roster[0]?.name).toBeUndefined()
    expect(roster[1]?.name).toBe('MCU 开发')
    expect(roster[2]?.name).toBe('厂商知识制作')
    expect(roster[2]?.content).toContain('vendorSkills: true')
  })

  it('resolves the default and rejects unknown explicit requests', () => {
    expect(resolveRequestedAgentPreset(undefined)).toMatchObject({ ok: true, preset: { id: 'mcu' } })
    expect(resolveRequestedAgentPreset('standard')).toMatchObject({ ok: true, preset: { id: 'standard' } })
    expect(resolveRequestedAgentPreset('knowledge')).toMatchObject({ ok: true, preset: { id: 'knowledge' } })
    expect(resolveRequestedAgentPreset('template')).toMatchObject({ ok: false, code: 'agent-preset/not-found' })
    expect(resolveRequestedAgentPreset('')).toMatchObject({ ok: false, code: 'agent-preset/invalid' })
  })

  it('keeps unknown saved values unavailable instead of falling back', () => {
    expect(resolveSavedAgentPreset(undefined)).toMatchObject({ ok: true, preset: { id: 'mcu' } })
    expect(resolveSavedAgentPreset('template')).toMatchObject({ ok: false, code: 'agent-preset/unavailable' })
    expect(savedAgentPresetProblem('template')).toContain('unavailable')
    expect(savedAgentPresetProblem('mcu')).toBeUndefined()
  })
})
