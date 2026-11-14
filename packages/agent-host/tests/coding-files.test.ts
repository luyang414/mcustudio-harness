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
  expect(visible).toContain('2: first\n3: second')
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

it('目录截断在模型可见正文中给出范围与收窄方法，等于上限时保持完整', async () => {
  const { root, execute } = fixture()
  for (let i = 0; i < 1000; i++) writeFileSync(join(root, `f-${i}`), '')
  const complete = await execute('list_files', {})
  expect(complete.details).toMatchObject({ count: 1000, truncated: false })
  expect(JSON.stringify(complete.content)).not.toMatch(/listing capped/iu)
  writeFileSync(join(root, 'overflow'), '')
  const capped = await execute('list_files', {})
  expect(capped.details).toMatchObject({ count: 1000, truncated: true, totalCount: 1001 })
  const visible = JSON.stringify(capped.content)
  expect(visible).toMatch(/listing capped.*1000.*1001/iu)
  expect(visible).toContain('find_files')
})

it('search_files 与 find_files 通过 coding 工具注册并返回可读结果', async () => {
  const { root, execute } = fixture()
  writeFileSync(join(root, 'small.txt'), 'other\nneedle\n')
  const search = await execute('search_files', { pattern: 'needle' })
  expect(JSON.stringify(search.content)).toContain('small.txt:2: needle')
  expect(search.details).toMatchObject({ status: 'complete', returnedCount: 1, truncated: false })
  const found = await execute('find_files', { pattern: '*.txt' })
  expect((found.details as { paths: string[] }).paths).toContain('small.txt')
  expect(found.details).toMatchObject({ status: 'complete', truncated: false })
})
