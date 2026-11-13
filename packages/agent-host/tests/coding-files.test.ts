import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { ApprovalLedger, wrapUntrusted } from '@agent-desktop/runtime-pi'
import { createCodingTools } from '../src/coding-tools.ts'

const roots: string[] = []
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }) })
function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'coding-files-'))
  roots.push(root)
  const tools = createCodingTools({ workspaceRoot: root, ledger: new ApprovalLedger() })
  const execute = (name: string, params: unknown, signal?: AbortSignal) => tools.find(tool => tool.name === name)!.execute(name, params, signal, undefined, {} as never)
  return { root, execute }
}

it.each(['\r\n', '\n'])('读取后多行编辑兼容换行并保留文件原有换行 (%j)', async eol => {
  const { root, execute } = fixture()
  const before = ['头部', 'first', 'second', '尾部', ''].join(eol)
  writeFileSync(join(root, 'lines.txt'), before)
  const read = await execute('read_file', { path: 'lines.txt' })
  const visible = wrapUntrusted('tool:read_file', read.content.flatMap(block => block.type === 'text' ? [block.text] : []).join('\n'))
  expect(visible).toContain('first\nsecond\n')
  const result = await execute('edit_file', { path: 'lines.txt', edits: [{ oldText: 'first\nsecond\n', newText: 'new\nlines\n' }] })
  const after = ['头部', 'new', 'lines', '尾部', ''].join(eol)
  expect(readFileSync(join(root, 'lines.txt'), 'utf8')).toBe(after)
  expect(result.details).toMatchObject({ fileDiffs: [{ oldText: before, newText: after }] })
})

it('换行归一化后的重复仍拒绝，空格差异不模糊匹配，失败不写盘', async () => {
  const { root, execute } = fixture()
  const before = 'a\r\nb\r\n---\na\nb\n'
  writeFileSync(join(root, 'mixed.txt'), before)
  await expect(execute('edit_file', { path: 'mixed.txt', edits: [{ oldText: 'a\nb\n', newText: 'c\n' }] })).rejects.toThrow(/not unique/)
  await expect(execute('edit_file', { path: 'mixed.txt', edits: [{ oldText: 'a \nb', newText: 'c' }] })).rejects.toThrow(/not found/)
  expect(readFileSync(join(root, 'mixed.txt'), 'utf8')).toBe(before)
})

it('编辑混合换行文件只改变匹配区域，新增行采用该区域换行', async () => {
  const { root, execute } = fixture()
  writeFileSync(join(root, 'mixed.txt'), 'prefix\nfirst\r\nsecond\r\nsuffix\n')
  await execute('edit_file', { path: 'mixed.txt', edits: [{ oldText: 'first\nsecond', newText: 'new\nlines' }] })
  expect(readFileSync(join(root, 'mixed.txt'), 'utf8')).toBe('prefix\nnew\r\nlines\r\nsuffix\n')
})

it('缺少目录时说明同名 ZIP 尚未解压，不伪造目录内容或自动解压', async () => {
  const { root, execute } = fixture()
  writeFileSync(join(root, 'Libraries.zip'), 'archive')
  await expect(execute('list_files', { path: 'Libraries' })).rejects.toThrow(/Libraries\.zip.*解压/u)
  expect(existsSync(join(root, 'Libraries'))).toBe(false)
})

it('删除空目录但拒绝非空目录和工作区根目录', async () => {
  const { root, execute } = fixture()
  mkdirSync(join(root, 'empty'))
  mkdirSync(join(root, 'full'))
  writeFileSync(join(root, 'full/file.txt'), 'keep')
  await expect(execute('delete_file', { path: 'empty' })).resolves.toMatchObject({ details: { path: 'empty' } })
  expect(existsSync(join(root, 'empty'))).toBe(false)
  await expect(execute('delete_file', { path: 'full' })).rejects.toThrow()
  expect(readFileSync(join(root, 'full/file.txt'), 'utf8')).toBe('keep')
  await expect(execute('delete_file', { path: '.' })).rejects.toThrow()
})

it('目录列表显式报告截断，等于上限时保持完整', async () => {
  const { root, execute } = fixture()
  for (let i = 0; i < 1000; i++) writeFileSync(join(root, `f-${i}`), '')
  expect((await execute('list_files', {})).details).toMatchObject({ count: 1000, truncated: false })
  writeFileSync(join(root, 'overflow'), '')
  expect((await execute('list_files', {})).details).toMatchObject({ count: 1000, truncated: true })
})

it('搜索跳过超大文件和二进制，保留其他匹配并报告遗漏', async () => {
  const { root, execute } = fixture()
  writeFileSync(join(root, 'big.txt'), 'needle\n' + 'x'.repeat(1024 * 1024))
  writeFileSync(join(root, 'binary.bin'), 'needle\0binary')
  writeFileSync(join(root, 'small.txt'), 'other\nneedle\n')
  const result = await execute('search_files', { pattern: 'needle' })
  expect(result.content).toEqual([{ type: 'text', text: expect.stringContaining('small.txt:2: needle') }])
  expect(JSON.stringify(result.content)).toMatch(/incomplete.*2.*narrow/i)
  expect(result.details).toMatchObject({ matches: 1, truncated: true, skippedFiles: 2 })
})

it('搜索拒绝过长正则并在危险回溯超时后仍能继续搜索', async () => {
  const { root, execute } = fixture()
  await expect(execute('search_files', { pattern: 'x'.repeat(1025) })).rejects.toThrow(/pattern.*long/i)
  writeFileSync(join(root, 'backtrack.txt'), 'a'.repeat(100_000) + '!')
  await expect(execute('search_files', { pattern: '(a+)+$' })).rejects.toThrow(/timed out/i)
  writeFileSync(join(root, 'small.txt'), 'needle')
  expect((await execute('search_files', { pattern: 'needle', path: 'small.txt' })).content).toEqual([{ type: 'text', text: 'small.txt:1: needle' }])
}, 10_000)

it('搜索服从取消，不再派发匹配', async () => {
  const { execute } = fixture()
  const controller = new AbortController()
  controller.abort()
  await expect(execute('search_files', { pattern: 'needle' }, controller.signal)).rejects.toThrow(/abort/i)
})

it('正则正在回溯时取消能终止 Worker，Host 定时器仍能运行', async () => {
  const { root, execute } = fixture()
  writeFileSync(join(root, 'backtrack.txt'), 'a'.repeat(100_000) + '!')
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), 100)
  try { await expect(execute('search_files', { pattern: '(a+)+$' }, controller.signal)).rejects.toThrow(/abort/i) }
  finally { clearTimeout(timer) }
})

it('扫描预算耗尽与匹配输出截短显式标记不完整', async () => {
  const { root, execute } = fixture()
  const bulk = 'x'.repeat(1024 * 1024)
  for (let i = 0; i < 17; i++) writeFileSync(join(root, `part-${i}.txt`), bulk)
  const limited = await execute('search_files', { pattern: 'needle' })
  expect(limited.details).toMatchObject({ matches: 0, truncated: true })
  expect(JSON.stringify(limited.content)).toMatch(/incomplete.*narrow/i)
  expect(JSON.stringify(limited.content)).toMatch(/absence/i)
  writeFileSync(join(root, 'match.txt'), 'needle' + 'x'.repeat(3000))
  const clipped = await execute('search_files', { pattern: 'needle', path: 'match.txt' })
  expect(clipped.details).toMatchObject({ matches: 1, truncated: true })
  expect(JSON.stringify(clipped.content).length).toBeLessThan(2300)
})

it('完整零匹配搜索也向模型返回可读结果', async () => {
  const { root, execute } = fixture()
  writeFileSync(join(root, 'small.txt'), 'other')
  const result = await execute('search_files', { pattern: 'needle' })
  expect(result.details).toMatchObject({ matches: 0, truncated: false, skippedFiles: 0 })
  expect(JSON.stringify(result.content)).toMatch(/no matches/i)
  expect(JSON.stringify(result.content)).not.toMatch(/incomplete/i)
})
