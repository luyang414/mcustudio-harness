import { describe, expect, it } from 'vitest'
import { loadRepositories, parseRepositories, repositoriesFilePath, repositoryMenuItems, type RepositoryEntry } from '../src/repositories.js'

const sample = (extra: Partial<RepositoryEntry> = {}): RepositoryEntry => ({
  id: 'harness', name: 'McuStudio Harness', role: '产品代码', status: 'active', path: 'D:/WorkSpace/mcu/mcustudio-harness', ...extra,
})

describe('parseRepositories', () => {
  it('parses a valid registry', () => {
    const list = parseRepositories(JSON.stringify({ repositories: [sample(), sample({ id: 'design', path: 'D:/d', url: 'https://example.com' })] }))
    expect(list).toHaveLength(2)
    expect(list[1]).toMatchObject({ id: 'design', url: 'https://example.com' })
  })

  it('drops an empty url and rejects dup/invalid', () => {
    expect(parseRepositories(JSON.stringify({ repositories: [sample({ url: '' })] }))[0]!.url).toBeUndefined()
    expect(() => parseRepositories(JSON.stringify({ repositories: [sample(), sample()] }))).toThrow(/duplicate/u)
    expect(() => parseRepositories(JSON.stringify({ repositories: [sample({ status: 'unknown' as never })] }))).toThrow(/status/u)
    expect(() => parseRepositories('[]')).toThrow()
  })
})

describe('loadRepositories', () => {
  it('returns empty for missing file or bad content', () => {
    expect(loadRepositories('missing.json', () => false)).toEqual([])
    expect(loadRepositories('bad.json', () => true)).toEqual([])
  })
})

describe('repositoriesFilePath', () => {
  it('honours env override', () => {
    expect(repositoriesFilePath('C:/app', undefined, { MCU_REPOSITORIES_FILE: 'D:/x.json' } as NodeJS.ProcessEnv)).toBe('D:/x.json')
  })
})

describe('repositoryMenuItems', () => {
  it('opens folder when it exists, link when only url, disabled otherwise', () => {
    const calls: string[] = []
    const exists = (p: string) => p === 'D:/present'
    const items = repositoryMenuItems(
      [
        sample({ path: 'D:/present' }),
        sample({ id: 'r2', name: 'R2', path: 'D:/gone', url: 'https://e.com' }),
        sample({ id: 'r3', name: 'R3', path: 'D:/gone2' }),
      ],
      {
        openFolder: (p) => calls.push('folder:' + p),
        openUrl: (u) => calls.push('url:' + u),
        unavailable: (e) => calls.push('missing:' + e.id),
      },
      'zh', exists,
    )
    expect(items).toHaveLength(3)
    expect(items[0]!.enabled).toBe(true)
    expect(items[1]!.enabled).toBe(true)
    expect(items[2]!.enabled).toBe(false)
    ;(items[0]!.click as () => void)()
    ;(items[1]!.click as () => void)()
    expect(calls).toEqual(['folder:D:/present', 'url:https://e.com'])
  })
})
