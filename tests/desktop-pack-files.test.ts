import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { expect, it } from 'vitest'
import { cleanDesktopBuild, missingKnowledgeFiles, obsoleteKnowledgeFiles, stageDesktopAccountEnv } from '../scripts/lib/desktop-pack-files.mjs'
import { createRunTemp } from '../scripts/lib/run-temp.mjs'

function writeFiles(root: string, files: readonly string[]): void {
  for (const name of files) {
    const file = join(root, name)
    mkdirSync(dirname(file), { recursive: true })
    writeFileSync(file, '')
  }
}

it('stages only the explicitly configured public account endpoint', () => {
  const run = createRunTemp('pack')
  try {
    const file = join(run.path, 'desktop-account.env')
    stageDesktopAccountEnv(run.path, undefined)
    expect(existsSync(file)).toBe(false)
    expect(() => stageDesktopAccountEnv(run.path, 'https://user:password@studio.example.test')).toThrow(/MCU_ACCOUNT_API_BASE/u)
    expect(() => stageDesktopAccountEnv(run.path, 'https://studio.example.test?token=private')).toThrow(/MCU_ACCOUNT_API_BASE/u)
    stageDesktopAccountEnv(run.path, 'http://studio.example.test/stage-api')
    expect(readFileSync(file, 'utf8')).toBe('MCU_ACCOUNT_API_BASE=http://studio.example.test/stage-api\n')
  } finally { run.dispose() }
})

it('cleans generated desktop, Host and protocol outputs before a release build', () => {
  const run = createRunTemp('pack')
  try {
    const generated = [
      'apps/desktop/lib/knowledge-browser.js',
      'apps/agent-host/lib/knowledge/runtime.js',
      'packages/desktop-protocol/lib/project-knowledge.d.ts',
      'apps/desktop/tsconfig.tsbuildinfo',
    ]
    const source = 'apps/agent-host/src/knowledge/query-executor.ts'
    writeFiles(run.path, [...generated, source])
    cleanDesktopBuild(run.path)
    expect(generated.filter(path => existsSync(join(run.path, path)))).toEqual([])
    expect(existsSync(join(run.path, source))).toBe(true)
  } finally { run.dispose() }
})

it('rejects retired staged files and requires the new query executor and reviews', () => {
  const run = createRunTemp('pack')
  try {
    const host = 'node_modules/@agent-desktop/desktop-host'
    const current = [`${host}/lib/knowledge/query-executor.js`, `${host}/resources/knowledge-reviews.json`]
    expect(missingKnowledgeFiles(run.path)).toEqual(current)
    writeFiles(run.path, [...current, 'lib/project-mcu.js', `${host}/resources/embeddedskills/example/script.py`])
    expect(missingKnowledgeFiles(run.path)).toEqual([])
    expect(obsoleteKnowledgeFiles(run.path)).toEqual([])

    const obsolete = [
      'lib/knowledge-browser.js',
      `${host}/lib/knowledge/runtime.js`,
      'node_modules/@agent-desktop/desktop-protocol/lib/project-knowledge.d.ts',
    ]
    writeFiles(run.path, obsolete)
    expect(obsoleteKnowledgeFiles(run.path)).toEqual(obsolete)
  } finally { run.dispose() }
})
