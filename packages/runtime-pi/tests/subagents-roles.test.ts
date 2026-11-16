import { expect, it } from 'vitest'
import { childSystemPrompt, READ_ONLY_SUBAGENT_ROLES, subagentRole } from '../src/subagents/roles.ts'

it('exposes only the three approved read-only roles', () => {
  expect(READ_ONLY_SUBAGENT_ROLES.map(role => role.name)).toEqual(['scout', 'planner', 'reviewer'])
  expect(subagentRole('worker')).toBeUndefined()
})

it('requires evidence in every child prompt and rejects a change review without change evidence', () => {
  const reviewer = subagentRole('reviewer')
  expect(reviewer).toBeDefined()
  const prompt = childSystemPrompt(reviewer!, 'C:/work')
  expect(prompt).toContain('path:line')
  expect(prompt).toContain('missing-change-evidence')
  expect(prompt).toContain('Preserve declared contracts')
  expect(prompt).toContain('distinguish a maximum')
  expect(prompt).toContain('do not claim the change introduced a problem')
  expect(prompt).toContain('Working directory: C:/work')
  expect(prompt).not.toContain('exec_command')
})
