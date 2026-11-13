import { mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { createLifecycleDiagnostics, diagnosticError } from '../src/lifecycle-diagnostics.ts'

const roots: string[] = []
const root = () => { const path = mkdtempSync(join(tmpdir(), 'mcu-diagnostics-')); roots.push(path); return path }
afterEach(() => { for (const path of roots.splice(0)) rmSync(path, { recursive: true, force: true }) })

it('synchronously records goal and process boundaries without payloads or error messages', () => {
  const path = root()
  const record = createLifecycleDiagnostics(path)
  const input = { operation: 'resume', sessionId: 'desktop-session', workspaceId: 'workspace-123',
    objective: 'private objective', apiKey: 'private credential', text: 'private prompt' }
  record('goal.request', input)
  const error = Object.assign(new Error('private credential\n    at private-message (C:/secret.ts:1:1)'), { code: 'EPIPE' })
  record('main.fatal', diagnosticError(error))
  const raw = readFileSync(join(path, 'desktop-lifecycle.jsonl'), 'utf8')
  const rows = raw.trim().split('\n').map(line => JSON.parse(line))
  expect(rows[0]).toMatchObject({ event: 'goal.request', operation: 'resume', sessionId: 'desktop-session', workspaceId: 'workspace-123', pid: process.pid })
  expect(rows[1]).toMatchObject({ event: 'main.fatal', errorName: 'Error', errorCode: 'EPIPE' })
  expect(rows[1].stack.length).toBeGreaterThan(0)
  expect(raw).not.toContain('private')
  expect(Number.isNaN(Date.parse(rows[0].at))).toBe(false)
})

it('bounds disk usage with one rotated log while retaining the latest exit event', () => {
  const path = root()
  const record = createLifecycleDiagnostics(path, 1024)
  for (let i = 0; i < 100; i++) record('host.exit', { hostPid: i, exitCode: 1 })
  record('main.exit', { exitCode: 7 })
  const files = readdirSync(path)
  expect(files.sort()).toEqual(['desktop-lifecycle.jsonl', 'desktop-lifecycle.previous.jsonl'])
  for (const file of files) expect(statSync(join(path, file)).size).toBeLessThan(1200)
  const last = readFileSync(join(path, 'desktop-lifecycle.jsonl'), 'utf8').trim().split('\n').at(-1)!
  expect(JSON.parse(last)).toMatchObject({ event: 'main.exit', exitCode: 7 })
})

it('diagnostic write failures do not throw into window or Host lifecycle', () => {
  const path = join(root(), 'occupied')
  writeFileSync(path, 'file')
  const record = createLifecycleDiagnostics(path)
  expect(() => record('main.start')).not.toThrow()
  expect(diagnosticError({ message: 'private rejection', token: 'credential' })).toEqual({ errorName: 'UnknownError' })
})
