/** In-memory background command jobs: bounded output, status, wait and kill. */
import { randomUUID } from 'node:crypto'
import type { CommandOutput } from '@agent-desktop/sandbox'
import { pageForUntrustedRead } from './bounded-result.js'

export type BackgroundJobStatus = 'running' | 'stopping' | 'completed' | 'killed' | 'failed'

export interface BackgroundJobSnapshot {
  readonly id: string
  readonly kind: 'bash'
  readonly label: string
  readonly status: BackgroundJobStatus
  readonly detail?: string
  readonly startedAt: number
  readonly finishedAt?: number
  readonly output: { readonly total: number; readonly earliest: number }
}

export interface BackgroundJobRead {
  readonly text: string
  readonly job: BackgroundJobSnapshot
  readonly truncated: boolean
  /** More retained text remains for the next page; the cursor did not skip it. */
  readonly hasMore: boolean
}

export interface BackgroundJobStart {
  readonly label: string
  readonly command: string
  readonly args: readonly string[]
  readonly cwd: string
  readonly start: (signal: AbortSignal, onOutput: (output: CommandOutput) => void) => Promise<{ exitCode: number | null; timedOut: boolean }>
  readonly dispose?: () => void
}

interface JobRecord {
  readonly id: string
  readonly label: string
  readonly startedAt: number
  readonly controller: AbortController
  readonly settled: Promise<void>
  readonly resolveSettled: () => void
  status: BackgroundJobStatus
  detail: string | undefined
  finishedAt: number | undefined
  killReason: string | undefined
  stdout: string
  stderr: string
  lastStdout: string
  lastStderr: string
  cursorStdout: number
  cursorStderr: number
  truncated: boolean
  trimmedBytes: number
}

const MAX_ACTIVE_JOBS = 10
const MAX_OUTPUT_BYTES = 256 * 1024
/** Leave room for the untrusted wrapper and status line under the 64 KiB model bound. */
export const MAX_JOB_OUTPUT_READ_BYTES = 48 * 1024

function bytes(text: string): number {
  return Buffer.byteLength(text, 'utf8')
}

function outputTotal(job: JobRecord): number {
  return bytes(job.stdout) + bytes(job.stderr)
}

function appendDelta(job: JobRecord, target: 'stdout' | 'stderr', next: string): void {
  const previous = target === 'stdout' ? job.lastStdout : job.lastStderr
  if (next === previous) return
  const delta = next.startsWith(previous) ? next.slice(previous.length) : next
  if (target === 'stdout') {
    job.stdout += delta
    job.lastStdout = next
  } else {
    job.stderr += delta
    job.lastStderr = next
  }
  // The executor already caps each stream. Trim total retained output defensively.
  while (outputTotal(job) > MAX_OUTPUT_BYTES && (job.stdout.length > 0 || job.stderr.length > 0)) {
    job.truncated = true
    if (job.stdout.length > 0) {
      const removed = job.stdout.slice(0, 1)
      job.stdout = job.stdout.slice(1)
      job.trimmedBytes += Buffer.byteLength(removed, 'utf8')
      job.cursorStdout = Math.max(0, job.cursorStdout - removed.length)
    } else {
      const removed = job.stderr.slice(0, 1)
      job.stderr = job.stderr.slice(1)
      job.trimmedBytes += Buffer.byteLength(removed, 'utf8')
      job.cursorStderr = Math.max(0, job.cursorStderr - removed.length)
    }
  }
}

export class BackgroundJobManager {
  private readonly jobs = new Map<string, JobRecord>()

  /** Start a job and return its stable id immediately; start failures settle the job as failed. */
  start(input: BackgroundJobStart): string {
    const active = [...this.jobs.values()].filter(job => job.status === 'running' || job.status === 'stopping').length
    if (active >= MAX_ACTIVE_JOBS) throw new Error(`background job limit reached (${MAX_ACTIVE_JOBS}); use job_kill or wait for a job to finish`)
    const id = `bash-${randomUUID().replaceAll('-', '').slice(0, 16)}`
    let resolveSettled!: () => void
    const settled = new Promise<void>(resolve => { resolveSettled = resolve })
    const job: JobRecord = {
      id, label: input.label, startedAt: Date.now(), controller: new AbortController(), settled, resolveSettled,
      status: 'running', detail: undefined, finishedAt: undefined, killReason: undefined,
      stdout: '', stderr: '', lastStdout: '', lastStderr: '', cursorStdout: 0, cursorStderr: 0, truncated: false, trimmedBytes: 0,
    }
    this.jobs.set(id, job)
    let cleaned = false
    const cleanup = (): void => {
      if (cleaned) return
      cleaned = true
      try { input.dispose?.() } catch { /* cleanup must not change terminal state */ }
    }
    const finish = (status: BackgroundJobStatus, detail?: string): void => {
      if (job.status === 'completed' || job.status === 'killed' || job.status === 'failed') return
      job.status = status
      job.detail = detail === undefined ? undefined : detail.replace(/[\r\n\]]+/gu, ' ').slice(0, 1000)
      job.finishedAt = Date.now()
      cleanup()
      job.resolveSettled()
    }
    void Promise.resolve()
      .then(() => input.start(job.controller.signal, output => {
        job.truncated ||= output.truncated
        appendDelta(job, 'stdout', output.stdout)
        appendDelta(job, 'stderr', output.stderr)
      }))
      .then(result => {
        if (job.status === 'stopping' || job.controller.signal.aborted) finish('killed', job.killReason ?? 'cancelled')
        else if (result.timedOut) finish('failed', 'timeout')
        else finish('completed', `exit code: ${result.exitCode ?? 'null'}`)
      }, error => {
        const message = error instanceof Error ? error.message : String(error)
        finish(job.controller.signal.aborted ? 'killed' : 'failed', job.controller.signal.aborted ? job.killReason ?? 'cancelled' : message)
      })
    return id
  }

  list(): readonly BackgroundJobSnapshot[] {
    return [...this.jobs.values()].sort((left, right) => left.startedAt - right.startedAt).map(job => this.snapshot(job))
  }

  get(id: string): BackgroundJobSnapshot {
    return this.snapshot(this.expect(id))
  }

  /** Read output since the previous model read; a page never advances over text it did not return. */
  read(id: string, maxBytes = MAX_JOB_OUTPUT_READ_BYTES): BackgroundJobRead {
    const job = this.expect(id)
    if (!Number.isSafeInteger(maxBytes) || maxBytes < 1) throw new Error('maxBytes must be a positive integer')
    const stdoutPending = job.stdout.slice(job.cursorStdout)
    const stderrPending = job.stderr.slice(job.cursorStderr)
    const stdoutChars = Array.from(stdoutPending)
    const stdoutPage = pageForUntrustedRead(stdoutChars, 0, stdoutChars.length, maxBytes)
    let stdout = stdoutPage.text
    let stderr = ''
    let more = stdoutPage.nextOffset < stdoutChars.length
    job.cursorStdout += stdout.length
    if (!more && stderrPending !== '') {
      const remainingBytes = maxBytes - bytes(stdout)
      if (remainingBytes > 0) {
        const stderrChars = Array.from(stderrPending)
        const stderrPage = pageForUntrustedRead(stderrChars, 0, stderrChars.length, remainingBytes)
        stderr = stderrPage.text
        more = stderrPage.nextOffset < stderrChars.length
        job.cursorStderr += stderr.length
      }
    }
    const sections = [stdout, stderr === '' ? '' : `[stderr]\n${stderr}`].filter(Boolean)
    return { text: sections.join('\n'), job: this.snapshot(job), truncated: job.truncated, hasMore: more }
  }

  async waitFor(id: string, timeoutMs: number, signal?: AbortSignal): Promise<BackgroundJobSnapshot> {
    if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1) throw new Error('timeout_ms must be a positive integer')
    const job = this.expect(id)
    if (job.status !== 'running' && job.status !== 'stopping') return this.snapshot(job)
    if (signal?.aborted) throw new Error('wait aborted')
    await new Promise<void>((resolve, reject) => {
      let timer: ReturnType<typeof setTimeout> | undefined
      const cleanup = (): void => {
        if (timer !== undefined) clearTimeout(timer)
        signal?.removeEventListener('abort', onAbort)
      }
      const onAbort = (): void => { cleanup(); reject(new Error('wait aborted')) }
      timer = setTimeout(() => { cleanup(); resolve() }, timeoutMs)
      signal?.addEventListener('abort', onAbort, { once: true })
      void job.settled.then(() => { cleanup(); resolve() })
    })
    return this.snapshot(job)
  }

  kill(id: string, reason?: string): 'requested' | 'already-finished' {
    const job = this.expect(id)
    if (job.status !== 'running' && job.status !== 'stopping') return 'already-finished'
    job.killReason = reason
    job.status = 'stopping'
    job.controller.abort(reason)
    return 'requested'
  }

  /** Cancel every live job and wait for its process to exit before the session is discarded. */
  async dispose(): Promise<void> {
    const active = [...this.jobs.values()].filter(job => job.status === 'running' || job.status === 'stopping')
    for (const job of active) job.controller.abort('session closed')
    await Promise.all(active.map(job => job.settled))
    this.jobs.clear()
  }

  private expect(id: string): JobRecord {
    const job = this.jobs.get(id)
    if (job === undefined) throw new Error(`unknown background job: ${id}`)
    return job
  }

  private snapshot(job: JobRecord): BackgroundJobSnapshot {
    return {
      id: job.id,
      kind: 'bash',
      label: job.label,
      status: job.status,
      ...(job.detail === undefined ? {} : { detail: job.detail }),
      startedAt: job.startedAt,
      ...(job.finishedAt === undefined ? {} : { finishedAt: job.finishedAt }),
      output: { total: outputTotal(job), earliest: job.trimmedBytes },
    }
  }
}
