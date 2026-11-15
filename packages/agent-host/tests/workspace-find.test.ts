import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { ApprovalLedger } from '@agent-desktop/runtime-pi'
import { createCodingTools } from '../src/coding-tools.ts'

const roots: string[] = []
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }) })

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'coding-find-'))
  roots.push(root)
  const tools = createCodingTools({ workspaceRoot: root, ledger: new ApprovalLedger() })
  const execute = (name: string, params: unknown, signal?: AbortSignal) => tools.find(tool => tool.name === name)!.execute(name, params, signal, undefined, {} as never)
  return { root, execute }
}

it('find_files 按 glob 返回相对路径并排除依赖/保护目录', async () => {
  const { root, execute } = fixture()
  mkdirSync(join(root, 'docs', 'SPEC'), { recursive: true })
  mkdirSync(join(root, 'model', 'A'), { recursive: true })
  mkdirSync(join(root, 'node_modules', 'secret'), { recursive: true })
  mkdirSync(join(root, '.mcu-desktop', 'secret'), { recursive: true })
  mkdirSync(join(root, 'sub', '.git'), { recursive: true })
  mkdirSync(join(root, 'sub', '.mcu-desktop'), { recursive: true })
  writeFileSync(join(root, 'docs', 'SPEC', 'GPIO.md'), '# gpio')
  writeFileSync(join(root, 'model', 'A', 'ui.cjs'), 'module.exports = {}')
  writeFileSync(join(root, 'model', 'ui.cjs'), 'module.exports = {}')
  writeFileSync(join(root, 'node_modules', 'secret', 'bad.md'), 'bad')
  writeFileSync(join(root, '.mcu-desktop', 'secret', 'bad.md'), 'bad')
  writeFileSync(join(root, 'sub', '.git', 'config'), 'secret')
  writeFileSync(join(root, 'sub', '.mcu-desktop', 'state.json'), '{}')
  writeFileSync(join(root, 'sub', '.ENV.local'), 'SECRET=1')

  const all = await execute('find_files', { pattern: '**/*.md' })
  expect((all.details as { paths: string[] }).paths).toEqual(['docs/SPEC/GPIO.md'])

  const ui = await execute('find_files', { pattern: '**/ui.cjs' })
  expect(JSON.stringify(ui.content)).toContain('model/A/ui.cjs')
  expect(JSON.stringify(ui.content)).toContain('model/ui.cjs')
  expect(ui.details).toMatchObject({ status: 'complete', returnedCount: 2, truncated: false })

  // 嵌套保护目录与 Windows 大小写环境文件；用户 glob 不能覆盖排除。
  for (const pattern of ['**/.git/**', '**/.mcu-desktop/**', '**/.ENV*', '*.ENV*']) {
    const result = await execute('find_files', { pattern })
    expect((result.details as { paths: string[] }).paths).toEqual([])
  }
})

it('find_files 返回上限时标记不完整，不声称穷尽', async () => {
  const { root, execute } = fixture()
  for (let index = 0; index < 5; index++) writeFileSync(join(root, `f-${index}.txt`), '')
  const result = await execute('find_files', { pattern: '*.txt', limit: 3 })
  expect(result.details).toMatchObject({ status: 'incomplete', returnedCount: 3, truncated: true })
  expect(JSON.stringify(result.content)).toMatch(/incomplete/i)
  expect(JSON.stringify(result.content)).not.toMatch(/found 5/i)
})

it('find_files 在受控 rg 不可用时返回 unavailable，不伪装空结果', async () => {
  const root = mkdtempSync(join(tmpdir(), 'coding-find-'))
  roots.push(root)
  const tools = createCodingTools({
    workspaceRoot: root,
    ledger: new ApprovalLedger(),
    rgPath: join(root, 'missing-rg.exe'),
  })
  const result = await tools.find(tool => tool.name === 'find_files')!.execute(
    'find_files', { pattern: '*.txt' }, undefined, undefined, {} as never,
  )
  expect(result.details).toMatchObject({ status: 'unavailable', returnedCount: 0 })
  expect(JSON.stringify(result.content)).toMatch(/unavailable/i)
})
