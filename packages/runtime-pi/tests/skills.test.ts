import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { readSkillKeywords, loadSkillIndex } from '../src/skills.ts'
import { searchSkillCatalog } from '../src/skill-catalog.ts'

const roots: string[] = []

function skillFile(frontmatter: string): string {
  const root = mkdtempSync(join(tmpdir(), 'skill-keywords-'))
  roots.push(root)
  const file = join(root, 'SKILL.md')
  writeFileSync(file, `---\n${frontmatter}\n---\n\n# Skill\n`, 'utf8')
  return file
}

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
})

it('reads top-level inline keywords', () => {
  expect(readSkillKeywords(skillFile('name: demo\ndescription: demo\nkeywords: [串口, COM 口, UART]'))).toEqual(['串口', 'COM 口', 'UART'])
})

it('reads metadata.keywords as a comma-separated string', () => {
  expect(readSkillKeywords(skillFile('name: demo\ndescription: demo\nmetadata:\n  keywords: "串口, COM 口, UART"'))).toEqual(['串口', 'COM 口', 'UART'])
})

it('reads metadata keywords before a legacy top-level list', () => {
  expect(readSkillKeywords(skillFile('name: demo\ndescription: demo\nkeywords: [旧词]\nmetadata:\n  keywords: "新词, 另一个词"'))).toEqual(['新词', '另一个词'])
})

it('reads a block keyword list', () => {
  expect(readSkillKeywords(skillFile('name: demo\ndescription: demo\nkeywords:\n  - 串口\n  - UART'))).toEqual(['串口', 'UART'])
})

it('reads a legacy same-indent list and retrieves the Skill', () => {
  const root = mkdtempSync(join(tmpdir(), 'legacy-keywords-'))
  roots.push(root)
  const dir = join(root, 'legacy-skill')
  mkdirSync(dir)
  const file = join(dir, 'SKILL.md')
  writeFileSync(file, '---\nname: legacy-skill\ndescription: Demo Skill\nkeywords:\n- alpha\n- beta\n---\n\n# Legacy\n', 'utf8')
  expect(readSkillKeywords(file)).toEqual(['alpha', 'beta'])
  const skills = loadSkillIndex({ cwd: root, agentDir: root, skillPaths: [root] }).skills
  expect(searchSkillCatalog(skills, 'alpha', 8).map(skill => skill.name)).toEqual(['legacy-skill'])
})

it('reads inline metadata maps and folded keyword strings, and retrieves both', () => {
  const root = mkdtempSync(join(tmpdir(), 'yaml-keywords-'))
  roots.push(root)
  for (const [name, frontmatter, query] of [
    ['inline-skill', 'metadata: { keywords: "wiretest, another" }', 'wiretest'],
    ['folded-skill', 'keywords: >-\n  foldedterm, another', 'foldedterm'],
  ] as const) {
    const dir = join(root, name)
    mkdirSync(dir)
    writeFileSync(join(dir, 'SKILL.md'), `---\nname: ${name}\ndescription: Demo Skill\n${frontmatter}\n---\n\n# Demo\n`, 'utf8')
    const skills = loadSkillIndex({ cwd: root, agentDir: root, skillPaths: [root] }).skills
    expect(searchSkillCatalog(skills, query, 8).map(skill => skill.name)).toContain(name)
  }
})

it('normalizes CRLF and missing files', () => {
  const file = skillFile('name: demo\ndescription: demo\nmetadata:\n  keywords: "串口, UART"')
  writeFileSync(file, readFileSync(file, 'utf8').replaceAll('\n', '\r\n'), 'utf8')
  expect(readSkillKeywords(file)).toEqual(['串口', 'UART'])
  expect(readSkillKeywords(join(tmpdir(), 'missing-skill.md'))).toEqual([])
})
