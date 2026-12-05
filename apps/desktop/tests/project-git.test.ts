import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { initializeProjectGit } from '../src/project-git.js'

const roots: string[] = []

function project(): string {
  const root = mkdtempSync(join(tmpdir(), 'mcustudio-project-git-'))
  roots.push(root)
  // Avoid walking into a parent repository and keep the injected init unused.
  mkdirSync(join(root, '.git'))
  return root
}

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

describe('initializeProjectGit', () => {
  it('writes managed ignore rules for a new project', async () => {
    const root = project()
    expect(await initializeProjectGit(root, async () => {})).toBeUndefined()
    const ignore = readFileSync(join(root, '.gitignore'), 'utf8')
    expect(ignore).toContain('# McuStudio: generated embedded skill state')
    expect(ignore).toContain('/.mcustudio/embeddedskills/state/')
    expect(ignore).toContain('/.mcustudio/embeddedskills/build/')
    expect(ignore).toContain('/.mcustudio/embeddedskills/logs/')
    expect(ignore).toContain('/.mcustudio/embeddedskills/evidence/')
    expect(ignore).toContain('/.mcustudio/embeddedskills/*.lock')
  })

  it('preserves template rules and appends managed rules once', async () => {
    const root = project()
    writeFileSync(join(root, '.gitignore'), '/custom-output/\n')
    expect(await initializeProjectGit(root, async () => {})).toBeUndefined()
    const first = readFileSync(join(root, '.gitignore'), 'utf8')
    expect(first).toContain('/custom-output/')
    expect(first).toContain('/.mcustudio/embeddedskills/build/')

    expect(await initializeProjectGit(root, async () => {})).toBeUndefined()
    expect(readFileSync(join(root, '.gitignore'), 'utf8')).toBe(first)
    expect(first.split('# McuStudio: generated embedded skill state')).toHaveLength(2)
  })
})
