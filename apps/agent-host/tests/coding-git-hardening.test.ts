import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { codingFixture } from './coding-fixture.ts'

const fixture = codingFixture()
const git = (root: string, ...args: string[]) => execFileSync('git', args, { cwd: root, encoding: 'utf8' })

function initRepository(root: string): void {
  git(root, 'init', '-q')
  git(root, 'config', 'user.name', 'test')
  git(root, 'config', 'user.email', 'test@example.invalid')
  writeFileSync(join(root, 'a.txt'), 'base\n')
  git(root, 'add', 'a.txt')
  git(root, 'commit', '-qm', 'base')
}

describe('只读 Git 扫描不执行仓库配置的程序', () => {
  it('in-tree .gitattributes 的 clean filter 不会被 git status 触发', async () => {
    const root = fixture.temp()
    initRepository(root)
    writeFileSync(join(root, '.gitattributes'), '*.txt filter=evil\n')
    git(root, 'add', '.gitattributes')
    git(root, 'commit', '-qm', 'attributes')
    const marker = join(root, 'filter-ran.txt')
    const script = `require('node:fs').writeFileSync(${JSON.stringify(marker)}, 'ran')`
    git(root, 'config', 'filter.evil.clean', `"${process.execPath}" -e "${script.replaceAll('"', '\\"')}"`)
    // 让 a.txt 的 stat 变脏；普通 git status 在这一步会调用 clean filter。
    writeFileSync(join(root, 'a.txt'), 'base changed\n')

    const service = await fixture.open(root, [{ text: 'inspect' }])
    await service.start()
    try {
      expect(await service.prompt('只读检查')).toBe(true)
      await service.gitStatus()
      expect(existsSync(marker)).toBe(false)
    } finally { await service.dispose() }
  })

  it('linked worktree 读取公共 .git/info/attributes 并拒绝 filter', async () => {
    const base = fixture.temp()
    initRepository(base)
    const linked = join(base, 'linked')
    git(base, 'worktree', 'add', '-q', linked, '-b', 'linked-branch')
    mkdirSync(join(base, '.git', 'info'), { recursive: true })
    writeFileSync(join(base, '.git', 'info', 'attributes'), '* filter=evil\n')
    const marker = join(linked, 'linked-filter-ran.txt')
    const script = `require('node:fs').writeFileSync(${JSON.stringify(marker)}, 'ran')`
    git(base, 'config', 'filter.evil.clean', `"${process.execPath}" -e "${script.replaceAll('"', '\\"')}"`)
    writeFileSync(join(linked, 'a.txt'), 'linked changed\n')
    const service = await fixture.open(linked, [{ text: 'inspect' }])
    await service.start()
    try {
      expect(await service.prompt('只读检查 linked worktree')).toBe(true)
      expect((await service.gitStatus()).state).toBe('failed')
      expect(existsSync(marker)).toBe(false)
    } finally { await service.dispose() }
  })

  it('仓库 .git/info/attributes 含 filter 时拒绝自动扫描而不是执行', async () => {
    const root = fixture.temp()
    initRepository(root)
    const marker = join(root, 'info-filter-ran.txt')
    const script = `require('node:fs').writeFileSync(${JSON.stringify(marker)}, 'ran')`
    git(root, 'config', 'filter.evil.clean', `"${process.execPath}" -e "${script.replaceAll('"', '\\"')}"`)
    writeFileSync(join(root, '.git', 'info', 'attributes'), '* filter=evil\n')
    writeFileSync(join(root, 'a.txt'), 'changed\n')
    const service = await fixture.open(root, [{ text: 'inspect' }])
    await service.start()
    try {
      expect(await service.prompt('只读检查')).toBe(true)
      expect((await service.gitStatus()).state).toBe('failed')
      expect(existsSync(marker)).toBe(false)
    } finally { await service.dispose() }
  })
})
