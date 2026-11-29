import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { spawn } from 'node:child_process'
import { afterEach, expect, it } from 'vitest'
import { readAndValidateSessionLog, readHostSessionHistory } from '../src/session-history.ts'
import { forkHostSession } from '../src/session.ts'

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

// A synchronous Pi traversal cannot be interrupted by a test timeout in its own thread.
function readInBoundedProcess(file: string): Promise<string> {
  const module = new URL('../src/session-history.ts', import.meta.url).href
  const script = `import { readHostSessionHistory } from ${JSON.stringify(module)};
    process.stdout.write('ready\\n');
    try { await readHostSessionHistory(process.argv[1]); process.stdout.write('accepted\\n') }
    catch (error) { process.stdout.write(error.code + '\\n') }`
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ['--import', 'tsx', '--input-type=module', '--eval', script, file], { stdio: ['ignore', 'pipe', 'pipe'] })
    let output = ''; let errors = ''; let ready = false
    const timeout = () => { child.kill(); reject(new Error('History traversal did not terminate')) }
    let timer = setTimeout(timeout, 15_000)
    child.stdout.on('data', chunk => {
      output += String(chunk)
      if (!ready && output.includes('ready\n')) { ready = true; clearTimeout(timer); timer = setTimeout(timeout, 3000) }
    })
    child.stderr.on('data', chunk => { errors += String(chunk) })
    child.on('error', error => { clearTimeout(timer); reject(error) })
    child.on('close', code => { clearTimeout(timer); if (code === 0) resolve(output); else reject(new Error(errors || `History worker exited ${code}`)) })
  })
}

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

it.each([
  ['self parent', [msg('a', 'a', 'cycle')]],
  ['two-entry cycle', [msg('a', 'b', 'cycle'), msg('b', 'a', 'cycle')]],
  ['cycle outside the visible branch', [msg('a', 'b', 'cycle'), msg('b', 'a', 'cycle'), msg('c', null, 'visible')]],
])('rejects %s before Pi traverses the graph and preserves the file', async (_name, entries) => {
  const file = fixture([header, ...entries])
  const original = readFileSync(file)
  expect(await readInBoundedProcess(file)).toBe('ready\ninvalid-log\n')
  expect(readFileSync(file)).toEqual(original)
})

it('active recovery shares the same graph validation and rejects a self-parent', async () => {
  const file = fixture([header, msg('a', 'a', 'cycle')])
  await expect(readAndValidateSessionLog(file)).rejects.toMatchObject({ code: 'invalid-log' })
})

it('fork validates the parent graph before Pi traverses it', async () => {
  const file = fixture([header, msg('a', 'a', 'cycle')])
  const target = join(join(file, '..'), 'fork.jsonl')
  await expect(forkHostSession(file, target, 'a', '.')).rejects.toMatchObject({ code: 'invalid-log' })
})

it('discards the staged Pi branch when the final path cannot be written', async () => {
  const file = fixture([header, msg('a', null, 'source')])
  const root = dirname(file)
  await expect(forkHostSession(file, join(root, `${'x'.repeat(300)}.jsonl`), 'a', root)).rejects.toThrow()
  expect(readdirSync(root)).toEqual(['history.jsonl'])
})

it.each([
  ['duplicate entry IDs', [msg('a', null, 'one'), msg('a', null, 'two')]],
  ['missing parent', [msg('a', 'missing', 'orphan')]],
  ['missing parent outside the visible branch', [msg('a', 'missing', 'orphan'), msg('b', null, 'visible')]],
  ['empty ID', [msg('', null, 'empty')]],
  ['invalid parent type', [{ ...msg('a', null, 'invalid'), parentId: 1 }]],
])('rejects %s without changing the source', async (_name, entries) => {
  const file = fixture([header, ...entries])
  const original = readFileSync(file)
  await expect(readHostSessionHistory(file)).rejects.toMatchObject({ code: 'invalid-log' })
  expect(readFileSync(file)).toEqual(original)
})

it('retains Pi migration for legacy linear history without modifying it', async () => {
  const file = fixture([{ ...header, version: 1 }, { type: 'message', timestamp: header.timestamp, message: { role: 'user', content: 'legacy', timestamp: 1 } }])
  const original = readFileSync(file)
  expect((await readHostSessionHistory(file)).messages).toHaveLength(1)
  expect(readFileSync(file)).toEqual(original)
})

it.each([
  ['2026-11-13T00:00:00Z', 1794528000000],
  [1234, 1234],
  ['invalid date', undefined],
  [null, undefined],
])('returns the finite header creation time for %s', async (timestamp, expected) => {
  const file = fixture([{ ...header, timestamp }, msg('a', null, 'one')])
  expect((await readHostSessionHistory(file)).createdAt).toBe(expected)
})
