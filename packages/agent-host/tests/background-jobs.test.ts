import { spawn } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { ApprovalLedger, MAX_UNTRUSTED_BYTES, neutralizeReservedMarkers } from '@agent-desktop/runtime-pi'
import { BackgroundJobManager } from '../src/background-jobs.ts'
import { createCodingTools } from '../src/coding-tools.ts'

const roots: string[] = []
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }) })

async function waitForStatus(manager: BackgroundJobManager, id: string, status: string, timeout = 5000): Promise<void> {
  const deadline = Date.now() + timeout
  while (Date.now() < deadline) {
    if (manager.get(id).status === status) return
    await new Promise(resolve => setTimeout(resolve, 20))
  }
  throw new Error(`job ${id} did not reach ${status}: ${manager.get(id).status}`)
}

it('collects background output incrementally and settles with the exit code', async () => {
  const manager = new BackgroundJobManager()
  try {
    const id = manager.start({
      label: 'fixture output',
      command: process.execPath,
      args: [],
      cwd: process.cwd(),
      start: async (_signal, onOutput) => {
        let stdout = ''
        const child = spawn(process.execPath, ['-e', "process.stdout.write('first\\n'); setTimeout(()=>process.stdout.write('second\\n'), 60)"], { stdio: ['ignore', 'pipe', 'pipe'] })
        child.stdout.on('data', chunk => { stdout += chunk.toString('utf8'); onOutput({ stdout, stderr: '', truncated: false }) })
        return await new Promise((resolve, reject) => {
          child.on('error', reject)
          child.on('close', code => resolve({ exitCode: code, timedOut: false }))
        })
      },
    })
    await waitForStatus(manager, id, 'completed')
    const first = manager.read(id)
    expect(first.text).toContain('first')
    expect(first.text).toContain('second')
    expect(first.job).toMatchObject({ status: 'completed', detail: 'exit code: 0' })
    expect(manager.read(id).text).toBe('')
    expect(manager.list()).toEqual([expect.objectContaining({ id, kind: 'bash', status: 'completed' })])
  } finally { await manager.dispose() }
})

it('pages by sanitized output budget so reserved markers cannot hide unread text', async () => {
  const manager = new BackgroundJobManager()
  try {
    const payload = '[mcu-status]'.repeat(4500)
    const id = manager.start({
      label: 'sanitized paging', command: process.execPath, args: [], cwd: process.cwd(),
      start: async (_signal, onOutput) => {
        onOutput({ stdout: payload, stderr: '', truncated: false })
        return { exitCode: 0, timedOut: false }
      },
    })
    await waitForStatus(manager, id, 'completed')
    let text = ''
    let pages = 0
    for (;;) {
      const page = manager.read(id)
      expect(Buffer.byteLength(neutralizeReservedMarkers(page.text), 'utf8')).toBeLessThanOrEqual(MAX_UNTRUSTED_BYTES)
      text += page.text
      pages += 1
      if (!page.hasMore) break
      expect(pages).toBeLessThan(20)
    }
    expect(text).toBe(payload)
    expect(pages).toBeGreaterThan(1)
  } finally { await manager.dispose() }
})

it('pages large output without advancing the cursor over undelivered bytes', async () => {
  const manager = new BackgroundJobManager()
  try {
    const payload = 'x'.repeat(20_000)
    const id = manager.start({
      label: 'paged output', command: process.execPath, args: [], cwd: process.cwd(),
      start: async (_signal, onOutput) => {
        onOutput({ stdout: payload, stderr: '', truncated: false })
        return { exitCode: 0, timedOut: false }
      },
    })
    await waitForStatus(manager, id, 'completed')
    const first = manager.read(id, 100)
    expect(Buffer.byteLength(first.text, 'utf8')).toBeLessThanOrEqual(100)
    expect(first.truncated).toBe(false)
    expect(first.hasMore).toBe(true)
    const rest = manager.read(id, 100_000)
    expect(rest.truncated).toBe(false)
    expect(rest.hasMore).toBe(false)
    expect(first.text + rest.text).toBe(payload)
  } finally { await manager.dispose() }
})

it('supports bounded waits and kills a live process', async () => {
  const manager = new BackgroundJobManager()
  try {
    const id = manager.start({
      label: 'fixture long process',
      command: process.execPath,
      args: [],
      cwd: process.cwd(),
      start: async (signal, onOutput) => {
        const child = spawn(process.execPath, ['-e', "process.stdout.write('ready\\n'); setInterval(()=>{}, 1000)"], { stdio: ['ignore', 'pipe', 'pipe'] })
        let stdout = ''
        child.stdout.on('data', chunk => { stdout += chunk.toString('utf8'); onOutput({ stdout, stderr: '', truncated: false }) })
        signal.addEventListener('abort', () => child.kill('SIGKILL'), { once: true })
        return await new Promise((resolve, reject) => {
          child.on('error', reject)
          child.on('close', code => resolve({ exitCode: code, timedOut: false }))
        })
      },
    })
    await waitForStatus(manager, id, 'running')
    expect((await manager.waitFor(id, 20)).status).toBe('running')
    let seen = ''
    const outputDeadline = Date.now() + 1000
    while (Date.now() < outputDeadline && !seen.includes('ready')) {
      seen += manager.read(id).text
      await new Promise(resolve => setTimeout(resolve, 20))
    }
    expect(seen).toContain('ready')
    expect(manager.kill(id, 'test cleanup')).toBe('requested')
    await waitForStatus(manager, id, 'killed')
    expect(manager.get(id).detail).toBe('test cleanup')
    expect(manager.kill(id)).toBe('already-finished')
  } finally { await manager.dispose() }
})

it('starts exec_command in the background and reads it through job_output', async () => {
  const root = mkdtempSync(join(tmpdir(), 'coding-background-tool-'))
  roots.push(root)
  writeFileSync(join(root, 'run.cjs'), "console.log('bg-start'); setTimeout(()=>console.log('bg-done'), 120)\n")
  const params = { command: 'node', args: ['run.cjs'], run_in_background: true }
  const ledger = new ApprovalLedger()
  ledger.approve('start-bg', ApprovalLedger.hash(params))
  const tools = createCodingTools({ workspaceRoot: root, ledger, mode: 'danger-full-access', ticketFor: () => process.execPath })
  const command = tools.find(tool => tool.name === 'exec_command')!
  const started = await command.execute('start-bg', params, undefined, undefined, {} as never)
  const jobId = (started.details as { jobId?: string }).jobId
  expect(jobId).toMatch(/^bash-/u)
  expect(started.content[0]).toMatchObject({ type: 'text', text: expect.stringContaining(jobId!) })

  const read = tools.find(tool => tool.name === 'job_output')!
  const output = await read.execute('read-bg', { job_id: jobId, wait: true, timeout_ms: 5000 }, undefined, undefined, {} as never)
  expect((output.content[0] as { text: string }).text).toContain('bg-start')
  expect((output.content[0] as { text: string }).text).toContain('bg-done')
  expect((output.content[0] as { text: string }).text).toMatch(/\[status: completed, exit code: 0\]/u)
  const listed = await tools.find(tool => tool.name === 'job_list')!.execute('list-bg', {}, undefined, undefined, {} as never)
  expect((listed.content[0] as { text: string }).text).toContain(jobId!)
})
