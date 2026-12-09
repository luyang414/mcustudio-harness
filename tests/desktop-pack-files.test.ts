import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { cleanDesktopBuild, missingKnowledgeFiles, missingVendorSkillFiles, obsoleteKnowledgeFiles, stageDesktopAccountEnv } from '../scripts/lib/desktop-pack-files.mjs'
import { createRunTemp } from '../scripts/lib/run-temp.mjs'

function writeFiles(root: string, files: readonly string[]): void {
  for (const name of files) {
    const file = join(root, name)
    mkdirSync(dirname(file), { recursive: true })
    writeFileSync(file, '')
  }
}

it('stages only the public account endpoint from the repository env file', () => {
  const run = createRunTemp('pack')
  try {
    const source = join(run.path, '.env')
    writeFileSync(source, "MCU_MODEL_API_KEY=fixture-value\nMCU_ACCOUNT_API_BASE='http://studio.example.test/stage-api' # test gateway\n")
    const file = join(run.path, 'desktop-account.env')
    stageDesktopAccountEnv(run.path, source)
    expect(readFileSync(file, 'utf8')).toBe('MCU_ACCOUNT_API_BASE=http://studio.example.test/stage-api\n')
  } finally { run.dispose() }
})

it('leaves account configuration absent when the repository env file is missing', () => {
  const run = createRunTemp('pack')
  vi.stubEnv('MCU_ACCOUNT_API_BASE', 'https://release.example.test/prod-api')
  try {
    const source = join(run.path, '.env')
    expect(stageDesktopAccountEnv(run.path, source)).toBeUndefined()
    expect(existsSync(join(run.path, 'desktop-account.env'))).toBe(false)
    writeFileSync(source, 'MCU_ACCOUNT_API_BASE=http://studio.example.test/stage-api\n')
    expect(stageDesktopAccountEnv(run.path, source)).toBe('http://studio.example.test/stage-api')
    expect(readFileSync(join(run.path, 'desktop-account.env'), 'utf8')).toBe('MCU_ACCOUNT_API_BASE=http://studio.example.test/stage-api\n')
  } finally {
    vi.unstubAllEnvs()
    run.dispose()
  }
})

it('rejects unsafe account endpoints before writing package configuration', () => {
  const run = createRunTemp('pack')
  try {
    const source = join(run.path, '.env')
    const file = join(run.path, 'desktop-account.env')
    writeFileSync(source, 'MCU_ACCOUNT_API_BASE="  "\n')
    expect(stageDesktopAccountEnv(run.path, source)).toBeUndefined()
    writeFileSync(source, 'MCU_ACCOUNT_API_BASE=https://user:password@studio.example.test\n')
    expect(() => stageDesktopAccountEnv(run.path, source)).toThrow(/MCU_ACCOUNT_API_BASE/u)
    writeFileSync(source, 'MCU_ACCOUNT_API_BASE=https://studio.example.test?token=fixture\n')
    expect(() => stageDesktopAccountEnv(run.path, source)).toThrow(/MCU_ACCOUNT_API_BASE/u)
    expect(existsSync(file)).toBe(false)
  } finally { run.dispose() }
})

it('cleans generated desktop and shared package outputs before a release build', () => {
  const run = createRunTemp('pack')
  try {
    const generated = [
      'apps/desktop/lib/knowledge-browser.js',
      'apps/agent-host/lib/knowledge/runtime.js',
      'packages/agent-host/lib/workspace-path.js',
      'packages/board/lib/index.js',
      'packages/desktop-protocol/lib/project-knowledge.d.ts',
      'packages/workspace-fs/lib/index.js',
      'apps/desktop/tsconfig.tsbuildinfo',
    ]
    const source = 'apps/agent-host/src/knowledge/query-executor.ts'
    writeFiles(run.path, [...generated, source])
    cleanDesktopBuild(run.path)
    expect(generated.filter(path => existsSync(join(run.path, path)))).toEqual([])
    expect(existsSync(join(run.path, source))).toBe(true)
  } finally { run.dispose() }
})

it('requires the bundled vendor production Skill in the package stage', () => {
  const run = createRunTemp('pack')
  try {
    const skill = 'node_modules/@mcustudio/desktop-host/resources/vendor-skills/produce-mcu-knowledge/SKILL.md'
    expect(missingVendorSkillFiles(run.path)).toEqual([skill])
    writeFiles(run.path, [skill])
    expect(missingVendorSkillFiles(run.path)).toEqual([])
  } finally { run.dispose() }
})

it('rejects retired staged files and requires the new query executor and reviews', () => {
  const run = createRunTemp('pack')
  try {
    const host = 'node_modules/@mcustudio/desktop-host'
    const current = [`${host}/lib/knowledge/query-executor.js`, `${host}/resources/knowledge-reviews.json`]
    expect(missingKnowledgeFiles(run.path)).toEqual(current)
    writeFiles(run.path, [...current, 'lib/project-mcu.js', `${host}/resources/embeddedskills/example/script.py`])
    expect(missingKnowledgeFiles(run.path)).toEqual([])
    expect(obsoleteKnowledgeFiles(run.path)).toEqual([])

    const obsolete = [
      'lib/knowledge-browser.js',
      `${host}/lib/knowledge/runtime.js`,
      'node_modules/@mcustudio/desktop-protocol/lib/project-knowledge.d.ts',
    ]
    writeFiles(run.path, obsolete)
    expect(obsoleteKnowledgeFiles(run.path)).toEqual(obsolete)
  } finally { run.dispose() }
})
