import { createHash } from 'node:crypto'
import { existsSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import * as preferences from '../src/preferences.ts'
import { codingFixture } from './coding-fixture.ts'

const fixture = codingFixture()
const rules = 'Follow the active target.\n'
const sha256 = createHash('sha256').update(rules).digest('hex')

it('takes the root rules digest only from a unique planned file and its matching input', () => {
  const file = { target: 'AGENTS.md', kind: 'file' }
  const input = { target: 'AGENTS.md', sha256: `sha256:${'0'.repeat(64)}`, renderedSha256: `sha256:${sha256}` }
  expect(preferences.plannedProjectInstructionsSha256({ files: [file], inputs: [input] })).toBe(sha256)
  expect(preferences.plannedProjectInstructionsSha256({ files: [file, file], inputs: [input] })).toBeNull()
  expect(preferences.plannedProjectInstructionsSha256({ files: [file], inputs: [{ ...input, renderedSha256: 'invalid' }] })).toBeNull()
  expect(preferences.plannedProjectInstructionsSha256({ files: [{ ...file, target: 'nested/AGENTS.md' }], inputs: [input] })).toBeUndefined()
})

it('registers only matching bytes, preserves existing grants, and keeps retries idempotent', () => {
  const directory = fixture.temp()
  const root = fixture.temp()
  const other = fixture.temp()
  const env = { MCU_PREFERENCE_DIR: directory }
  const file = join(directory, 'project-resource-grants.json')
  const prefs = { workspaces: [{ root: other, files: [{ path: 'CLAUDE.md', sha256 }] }] }
  writeFileSync(file, JSON.stringify(prefs))
  writeFileSync(join(root, 'AGENTS.md'), 'mismatched')
  const register = () => preferences.grantGeneratedProjectInstructions(root, sha256, directory, () => undefined)
  expect(register).toThrow()
  expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual(prefs)
  writeFileSync(join(root, 'AGENTS.md'), rules)
  register()
  register()
  expect(preferences.readProjectResourceGrants(root, env)).toEqual([{ path: 'AGENTS.md' }])
  expect(preferences.readProjectResourceGrants(other, env)).toEqual(prefs.workspaces[0]?.files)
  expect(JSON.parse(readFileSync(file, 'utf8')).workspaces).toHaveLength(2)
  expect(JSON.parse(readFileSync(file, 'utf8')).workspaces[1]?.root).toBe(realpathSync(root))
  writeFileSync(file, 'bad json')
  expect(register).toThrow()
  expect(readFileSync(file, 'utf8')).toBe('bad json')
})

it('keeps workspace-local preferences from granting model context', () => {
  const root = fixture.temp()
  writeFileSync(join(root, 'AGENTS.md'), rules)
  expect(() => preferences.grantGeneratedProjectInstructions(root, sha256, root, () => undefined)).toThrow()
  expect(existsSync(join(root, 'project-resource-grants.json'))).toBe(false)
})
