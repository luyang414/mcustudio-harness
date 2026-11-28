import { expect, it } from 'vitest'
import { canonicalSkillName } from '../src/skill-aliases.ts'

it('resolves renamed Skill aliases but leaves canonical names untouched', () => {
  expect(canonicalSkillName('workflow')).toBe('firmware-workflow')
  expect(canonicalSkillName('can')).toBe('can-bus')
  expect(canonicalSkillName('net')).toBe('network-debug')
  expect(canonicalSkillName('visa')).toBe('instrument-control')
  expect(canonicalSkillName('embedded-product-workflow')).toBe('embedded-product-planning')
  expect(canonicalSkillName('terminal')).toBe('terminal-session')
  expect(canonicalSkillName('firmware-workflow')).toBe('firmware-workflow')
  expect(canonicalSkillName('serial')).toBe('serial')
})
