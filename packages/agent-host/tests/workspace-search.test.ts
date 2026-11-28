import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { ApprovalLedger } from '@agent-desktop/runtime-pi'
import { createCodingTools } from '../src/coding-tools.ts'

const roots: string[] = []
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }) })

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'coding-search-'))
  roots.push(root)
  const tools = createCodingTools({ workspaceRoot: root, ledger: new ApprovalLedger() })
  const execute = (name: string, params: unknown, signal?: AbortSignal) => tools.find(tool => tool.name === name)!.execute(name, params, signal, undefined, {} as never)
  return { root, execute }
}

function textOf(result: { content: readonly unknown[] }): string {
  return result.content.map(block => (block as { type?: string; text?: string }).type === 'text' ? (block as { text: string }).text : '').join('\n')
}

it('search_files 返回路径、真实行号、数量、范围和状态', async () => {
  const { root, execute } = fixture()
  writeFileSync(join(root, 'small.txt'), 'other\nneedle\n')
  const result = await execute('search_files', { pattern: 'needle' })
  expect(textOf(result)).toContain('small.txt:2: needle')
  expect(textOf(result)).toContain('Found 1 matches')
  expect(result.details).toMatchObject({ status: 'complete', returnedCount: 1, truncated: false })
  expect(String((result.details as { scope?: unknown }).scope)).toContain('path=.')
})

it('search_files 不返回嵌套保护目录和大小写变体环境文件的内容', async () => {
  const { root, execute } = fixture()
  mkdirSync(join(root, 'sub', '.git'), { recursive: true })
  mkdirSync(join(root, 'sub', '.mcu-desktop'), { recursive: true })
  writeFileSync(join(root, 'sub', '.git', 'config'), 'needle\n')
  writeFileSync(join(root, 'sub', '.mcu-desktop', 'state.txt'), 'needle\n')
  writeFileSync(join(root, 'sub', '.ENV'), 'needle\n')
  writeFileSync(join(root, 'visible.txt'), 'needle\n')
  const result = await execute('search_files', { pattern: 'needle' })
  expect(textOf(result)).toContain('visible.txt:1: needle')
  expect(textOf(result)).not.toContain('config')
  expect(textOf(result)).not.toContain('state.txt')
  expect(textOf(result)).not.toContain('.ENV')
  expect((result.details as { matchedPaths?: string[] }).matchedPaths).toEqual(['visible.txt'])
})

it('审核 P2-3：matchedPaths 固定上限 64，不随结果行数上限放大', async () => {
  const { root, execute } = fixture()
  for (let index = 0; index < 100; index += 1) writeFileSync(join(root, `f${index}.txt`), 'needle\n')
  const result = await execute('search_files', { pattern: 'needle', limit: 1000 })
  const details = result.details as { matchedPaths?: string[]; returnedCount?: number }
  expect(details.returnedCount).toBe(100)
  const firstMatchPaths = textOf(result).split('\n').slice(0, 64).map(line => line.split(':')[0])
  expect(details.matchedPaths).toEqual(firstMatchPaths)
})

it('search_files 支持 glob、context 和大小写开关', async () => {
  const { root, execute } = fixture()
  writeFileSync(join(root, 'a.ejs'), 'before\nNEEDLE\nafter\n')
  writeFileSync(join(root, 'b.cjs'), 'NEEDLE\n')
  const filtered = await execute('search_files', { pattern: 'NEEDLE', glob: '*.ejs', context: 1 })
  expect(textOf(filtered)).toContain('a.ejs:2: NEEDLE')
  expect(textOf(filtered)).toContain('a.ejs-1- before')
  expect(textOf(filtered)).toContain('a.ejs-3- after')
  expect(textOf(filtered)).not.toContain('b.cjs')
  const insensitive = await execute('search_files', { pattern: 'needle', ignoreCase: true })
  expect(textOf(insensitive)).toContain('b.cjs:1: NEEDLE')
})

it('search_files 区分完整零匹配、上限截断和取消', async () => {
  const { root, execute } = fixture()
  writeFileSync(join(root, 'a.txt'), 'other')
  const empty = await execute('search_files', { pattern: 'needle' })
  expect(empty.details).toMatchObject({ status: 'complete', returnedCount: 0 })
  expect(textOf(empty)).toMatch(/No matches found/i)

  writeFileSync(join(root, 'b.txt'), 'needle\nneedle\nneedle\n')
  const limited = await execute('search_files', { pattern: 'needle', limit: 1 })
  expect(limited.details).toMatchObject({ status: 'incomplete', returnedCount: 1, truncated: true })
  expect(textOf(limited)).toMatch(/incomplete/i)

  const controller = new AbortController()
  controller.abort()
  const cancelled = await execute('search_files', { pattern: 'needle' }, controller.signal)
  expect(cancelled.details).toMatchObject({ status: 'cancelled', returnedCount: 0 })
})

it('search_files 拒绝过长模式并对不可用后端返回 unavailable', async () => {
  const { execute } = fixture()
  await expect(execute('search_files', { pattern: 'x'.repeat(1025) })).rejects.toThrow(/pattern.*long|maximum/i)

  const missingRoot = mkdtempSync(join(tmpdir(), 'coding-search-'))
  roots.push(missingRoot)
  const tools = createCodingTools({ workspaceRoot: missingRoot, ledger: new ApprovalLedger(), rgPath: join(missingRoot, 'missing-rg.exe') })
  const result = await tools.find(tool => tool.name === 'search_files')!.execute(
    'search_files', { pattern: 'needle' }, undefined, undefined, {} as never,
  )
  expect(result.details).toMatchObject({ status: 'unavailable', returnedCount: 0 })
  expect(textOf(result)).toMatch(/unavailable/i)
})
