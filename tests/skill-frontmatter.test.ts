import { expect, it } from 'vitest'
import { parseSkillFrontmatter } from '../scripts/lib/skill-frontmatter.ts'

const skill = (frontmatter: string): string => `---\n${frontmatter}\n---\n\n# Skill\n`

it('parses folded descriptions and metadata', () => {
  const parsed = parseSkillFrontmatter(skill('name: demo\ndescription: >-\n  first line\n  second line\nmetadata:\n  keywords: "a, b"'))
  expect(parsed.error).toBeUndefined()
  expect(parsed.data['description']).toBe('first line second line')
  expect(parsed.data['metadata']).toEqual({ keywords: 'a, b' })
})

it('rejects duplicate metadata keys', () => {
  const parsed = parseSkillFrontmatter(skill('name: demo\ndescription: demo\nmetadata:\n  keywords: a\n  keywords: b'))
  expect(parsed.error).toContain('Map keys must be unique')
})

it('keeps an unquoted numeric metadata value for the type check', () => {
  const parsed = parseSkillFrontmatter(skill('name: demo\ndescription: demo\nmetadata:\n  keywords: 123'))
  expect(parsed.error).toBeUndefined()
  expect(parsed.data['metadata']).toEqual({ keywords: 123 })
})

it('rejects an unterminated quoted description', () => {
  const parsed = parseSkillFrontmatter(skill('name: demo\ndescription: "unterminated'))
  expect(parsed.error).toContain('Missing closing')
})

it('rejects missing frontmatter', () => {
  expect(parseSkillFrontmatter('# no frontmatter').error).toContain('missing frontmatter')
})
