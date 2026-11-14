import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { readHostSessionHistory } from '../src/session-history.ts'

const roots: string[] = []
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }) })
function fixture(lines: unknown[]) {
  const root = mkdtempSync(join(tmpdir(), 'history-query-')); roots.push(root)
  const file = join(root, 'history.jsonl')
  writeFileSync(file, lines.map(line => JSON.stringify(line)).join('\n'))
  return file
}
const header = { type: 'session', version: 3, id: 'session', timestamp: '2026-11-13T00:00:00Z', cwd: '.' }
const msg = (id: string, parentId: string | null, text: string) => ({ type: 'message', id, parentId, timestamp: '2026-11-13T00:00:00Z', message: { role: 'user', content: text, timestamp: 1 } })

it('reads the actual visible Pi branch without repairing or rewriting an unterminated log', async () => {
  const file = fixture([header, msg('a', null, 'one'), msg('b', 'a', 'old branch'), msg('c', 'a', 'new branch')])
  const original = readFileSync(file)
  const result = await readHostSessionHistory(file)
  expect(result.messages.map(entry => entry.id)).toEqual(['a', 'c'])
  expect(readFileSync(file)).toEqual(original)
})

it('distinguishes unreadable, corrupt, bounded and cancelled reads', async () => {
  const file = fixture([header, msg('a', null, 'one')])
  await expect(readHostSessionHistory(file, { maxBytes: 1 })).rejects.toMatchObject({ code: 'scan-limit' })
  const controller = new AbortController(); controller.abort()
  await expect(readHostSessionHistory(file, { signal: controller.signal })).rejects.toMatchObject({ code: 'cancelled' })
  writeFileSync(file, `${JSON.stringify(header)}\n{broken}\n`)
  await expect(readHostSessionHistory(file)).rejects.toMatchObject({ code: 'invalid-log' })
  await expect(readHostSessionHistory(join(file, 'missing'))).rejects.toMatchObject({ code: 'unreadable' })
})
