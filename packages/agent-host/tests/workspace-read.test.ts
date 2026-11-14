import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { ApprovalLedger } from '@agent-desktop/runtime-pi'
import { createCodingTools } from '../src/coding-tools.ts'

const roots: string[] = []
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }) })

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'coding-read-'))
  roots.push(root)
  const tools = createCodingTools({ workspaceRoot: root, ledger: new ApprovalLedger() })
  const execute = (name: string, params: unknown, signal?: AbortSignal) => tools.find(tool => tool.name === name)!.execute(name, params, signal, undefined, {} as never)
  return { root, execute }
}

function textOf(result: { content: readonly unknown[] }): string {
  return result.content.map(block => (block as { type?: string; text?: string }).type === 'text' ? (block as { text: string }).text : '').join('\n')
}

it('返回真实路径、从 1 开始的行号、显示范围和继续位置', async () => {
  const { root, execute } = fixture()
  writeFileSync(join(root, 'lines.txt'), 'first\nsecond\nthird\nfourth\n')
  const result = await execute('read_file', { path: 'lines.txt', offset: 2, limit: 2 })
  const text = textOf(result)
  expect(text).toContain('<file path="lines.txt" lines="2-3">')
  expect(text).toContain('2: second')
  expect(text).toContain('3: third')
  expect(text).not.toContain('1: first')
  expect(text).toContain('Use offset=4 to continue.')
  expect(result.details).toMatchObject({ path: 'lines.txt', startLine: 2, endLine: 3, eof: false, truncated: true, nextOffset: 4 })
})

it('完整读完才提供总行数，空文件与 EOF 明确', async () => {
  const { root, execute } = fixture()
  writeFileSync(join(root, 'lines.txt'), 'a\r\nb\r\nc')
  const all = await execute('read_file', { path: 'lines.txt' })
  expect(textOf(all)).toContain('1: a\n2: b\n3: c')
  expect(all.details).toMatchObject({ startLine: 1, endLine: 3, eof: true, truncated: false, totalLines: 3 })
  expect(textOf(all)).toContain('End of file - total 3 lines')

  writeFileSync(join(root, 'empty.txt'), '')
  const empty = await execute('read_file', { path: 'empty.txt' })
  expect(empty.details).toMatchObject({ eof: true, truncated: false, totalLines: 0 })
  expect(textOf(empty)).toContain('End of file - total 0 lines')
})

it.each(['\n', '\r\n'])('字节上限后的正文范围与继续位置一致，分页不丢行 (%j)', async eol => {
  const { root, execute } = fixture()
  writeFileSync(join(root, 'capped.txt'), Array.from({ length: 200 }, () => 'x'.repeat(1000)).join(eol))
  const first = await execute('read_file', { path: 'capped.txt', limit: 200 })
  expect(textOf(first)).toContain('<file path="capped.txt" lines="1-48" total="200">')
  expect(textOf(first)).toContain('(Output capped. Showing lines 1-48. Use offset=49 to continue.)')
  expect(first.details).toMatchObject({ endLine: 48, eof: false, truncated: true, nextOffset: 49, totalLines: 200 })
  const seen: number[] = []
  let result = first
  for (;;) {
    const text = textOf(result)
    expect(Buffer.byteLength(text, 'utf8')).toBeLessThanOrEqual(48 * 1024)
    seen.push(...[...text.matchAll(/^(\d+): /gmu)].map(match => Number(match[1])))
    const details = result.details as { nextOffset?: number }
    if (details.nextOffset === undefined) break
    expect(text).toContain(`Use offset=${details.nextOffset} to continue.`)
    result = await execute('read_file', { path: 'capped.txt', offset: details.nextOffset, limit: 200 })
  }
  expect(seen).toEqual(Array.from({ length: 200 }, (_, index) => index + 1))
  expect(textOf(result)).toContain('End of file - total 200 lines')
})

it('拒绝非法 offset/limit 与越过 EOF，二进制明确失败', async () => {
  const { root, execute } = fixture()
  writeFileSync(join(root, 'a.txt'), 'one\ntwo\n')
  await expect(execute('read_file', { path: 'a.txt', offset: 0 })).rejects.toThrow(/offset/)
  await expect(execute('read_file', { path: 'a.txt', limit: 0 })).rejects.toThrow(/limit/)
  await expect(execute('read_file', { path: 'a.txt', offset: 99 })).rejects.toThrow(/beyond end/)
  writeFileSync(join(root, 'bin.dat'), 'a\0b')
  await expect(execute('read_file', { path: 'bin.dat' })).rejects.toThrow(/binary/)
})

it('超长单行标记截断，不把剩余内容冒充下一行', async () => {
  const { root, execute } = fixture()
  writeFileSync(join(root, 'long.txt'), `${'x'.repeat(5000)}\nnext\n`)
  const result = await execute('read_file', { path: 'long.txt', limit: 1 })
  expect(textOf(result)).toMatch(/line truncated/i)
  expect(result.details).toMatchObject({ truncated: true, lineTruncated: true })
})

it('大于旧 512KiB 的文件可以只读窄窗口', async () => {
  const { root, execute } = fixture()
  const lines = Array.from({ length: 70_000 }, (_, index) => `line-${index}`)
  writeFileSync(join(root, 'large.txt'), lines.join('\n'))
  const result = await execute('read_file', { path: 'large.txt', offset: 60_000, limit: 3 })
  expect(textOf(result)).toContain('60000: line-59999')
  expect(textOf(result)).toContain('60002: line-60001')
  expect(result.details).toMatchObject({ startLine: 60_000, endLine: 60_002, eof: false, truncated: true, nextOffset: 60_003 })
})
