import { spawn } from 'node:child_process'
import { mkdtempSync, existsSync, readFileSync, rmSync, symlinkSync, truncateSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'
import { EventStoreError, SemanticEventStore } from '../src/index.ts'

const roots: string[] = []
const repoRoot = dirname(dirname(dirname(dirname(fileURLToPath(import.meta.url)))))

function temp(prefix: string): string {
  const root = mkdtempSync(join(tmpdir(), prefix))
  roots.push(root)
  return root
}

afterEach(() => {
  for (const root of roots.splice(0)) {
    try {
      rmSync(root, { recursive: true, force: true })
    } catch {
      // 宿主删除保护可能拦截
    }
  }
})

/** 子进程脚本：两个进程同时追加，验证 wx 锁和 seq 链。 */
const CHILD = `
import { SemanticEventStore } from ${JSON.stringify(pathToFileURL(join(repoRoot, 'packages/event-store/src/index.ts')).href)}
const [root, sessionId, count] = process.argv.slice(2)
const store = SemanticEventStore.open(root)
for (let index = 0; index < Number(count); index += 1) {
  store.append(sessionId, 'run.started', { runId: 'r-' + process.pid + '-' + index, worker: process.pid })
}
`

function runChild(script: string, args: string[]): Promise<number> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ['--import', 'tsx', script, ...args], {
      cwd: repoRoot,
      stdio: 'ignore',
    })
    child.on('error', reject)
    child.on('exit', (code) => resolve(code ?? -1))
  })
}

describe('持久化加固：wx 锁 / fsync / 撕裂尾部', () => {
  it('两个真实进程并发追加：seq 连续且哈希链完整', async () => {
    const root = temp('mcu-evt-proc-')
    const script = join(root, 'child.ts')
    writeFileSync(script, CHILD, 'utf8')
    const [first, second] = await Promise.all([
      runChild(script, [root, 's1', '15']),
      runChild(script, [root, 's1', '15']),
    ])
    expect({ first, second }).toEqual({ first: 0, second: 0 })

    const store = SemanticEventStore.open(root)
    const events = store.read('s1')
    expect(events).toHaveLength(30)
    expect(events.map((event) => event.seq)).toEqual(Array.from({ length: 30 }, (_, index) => index + 1))
    expect(store.verify('s1')).toMatchObject({ ok: true, count: 30 })
    expect(existsSync(join(root, 's1', 'events.lock'))).toBe(false)
  }, 60_000)

  it('末尾半行只截断到最后完整行，下一条事件链继续有效', () => {
    const root = temp('mcu-evt-tail-')
    const store = SemanticEventStore.open(root)
    store.append('s1', 'run.started', { runId: 'r1' })
    const second = store.append('s1', 'run.started', { runId: 'r2' })
    const file = join(root, 's1', 'events.jsonl')
    const text = readFileSync(file, 'utf8')
    truncateSync(file, Buffer.byteLength(text, 'utf8') - 12)

    const afterTear = SemanticEventStore.open(root).verify('s1')
    expect(afterTear.truncatedTail).toBe(true)

    const repaired = SemanticEventStore.open(root)
    const appended = repaired.append('s1', 'run.started', { runId: 'r3' })
    expect(appended.seq).toBe(2)
    expect(appended.prevHash).toBe(second.prevHash)
    expect(repaired.verify('s1')).toMatchObject({ ok: true, count: 2, truncatedTail: false })
  })

  it('junction 把会话目录指到根外：读写都拒绝且不落盘', () => {
    const root = temp('mcu-evt-junction-')
    const outside = temp('mcu-evt-outside-')
    symlinkSync(outside, join(root, 'evil'), 'junction')
    const store = SemanticEventStore.open(root)
    expect(() => store.append('evil', 'run.started', { runId: 'r1' })).toThrow(EventStoreError)
    expect(() => store.append('evil', 'run.started', { runId: 'r1' })).toThrow(/escapes store root/)
    expect(() => store.read('evil')).toThrow(/escapes store root/)
    expect(existsSync(join(outside, 'events.jsonl'))).toBe(false)
  })
})

describe('HMAC 签名', () => {
  it('签名有效时 verify 通过；篡改 payload 或签名都被检出', () => {
    const root = temp('mcu-evt-hmac-')
    const store = SemanticEventStore.open(root, { signingKey: 'test-key' })
    store.append('s1', 'run.started', { runId: 'r1' })
    expect(store.verify('s1').ok).toBe(true)

    const file = join(root, 's1', 'events.jsonl')
    const original = readFileSync(file, 'utf8')
    writeFileSync(file, original.replace('r1', 'r2'), 'utf8')
    expect(store.verify('s1').reason).toBe('hash mismatch')

    writeFileSync(file, original, 'utf8')
    const tamperedSig = original.replace(/"sig":"[0-9a-f]+"/u, `"sig":"${'0'.repeat(64)}"`)
    writeFileSync(file, tamperedSig, 'utf8')
    expect(store.verify('s1').reason).toBe('signature mismatch')

    const wrongKey = SemanticEventStore.open(root, { signingKey: 'other-key' })
    writeFileSync(file, original, 'utf8')
    expect(wrongKey.verify('s1').reason).toBe('signature mismatch')
  })
})
