import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, readdirSync, utimesSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'
import { KnowledgeAssetStore } from '@agent-desktop/knowledge-assets'
import { buildSyntheticHardwarePackage, syntheticConfirmation } from '@agent-desktop/knowledge-assets/testing'
import { cleanupTemps, counterInstalls, FIXED_NOW, temp } from './helpers.ts'

const repoRoot = dirname(dirname(dirname(dirname(fileURLToPath(import.meta.url)))))

/**
 * Cross-process probe: it must observe `store_busy` while another process owns
 * the index lock, even if that lock is older than its stale window.
 */
const PROBE = `
import { writeFileSync } from 'node:fs'
import { KnowledgeAssetStore } from ${JSON.stringify(pathToFileURL(join(repoRoot, 'packages/knowledge-assets/src/index.ts')).href)}

const [root, outFile, mode, staleMs, waitMs, target, planDigest] = process.argv.slice(2)
const finish = payload => { writeFileSync(outFile, JSON.stringify(payload)); process.exit(0) }
try {
  const store = KnowledgeAssetStore.open({ root, lock: { staleMs: Number(staleMs), waitMs: Number(waitMs) } })
  if (mode === 'recover') store.recover()
  else if (mode === 'preflight') await store.preflightImport({ kind: 'hardware', sourceDirectory: target })
  else await store.commitImport({
    candidate_id: target,
    plan_digest: planDigest,
    confirmation: { confirmed: true, confirmed_at: '2026-11-20T00:00:00.000Z', confirmed_by: 'lock probe' },
  })
  finish({ code: 'unexpected-success' })
} catch (error) {
  finish({ code: (error && error.code) || 'error', message: String((error && error.message) || error) })
}
`

afterEach(() => {
  cleanupTemps()
})

interface ProbeResult {
  readonly code: string
  readonly message?: string
}

function probe(
  probeFile: string,
  root: string,
  profile: { staleMs: number; waitMs: number },
  mode: 'recover' | 'preflight' | 'commit',
  target = '',
  planDigest = '',
): Promise<ProbeResult> {
  const outFile = join(dirname(probeFile), `${mode}-${Math.random().toString(16).slice(2)}.json`)
  return new Promise((resolve, reject) => {
    const child = spawn(
      process.execPath,
      ['--import', 'tsx', probeFile, root, outFile, mode, String(profile.staleMs), String(profile.waitMs), target, planDigest],
      { cwd: repoRoot, stdio: 'ignore' },
    )
    child.on('error', reject)
    child.on('close', (code) => {
      try {
        resolve(JSON.parse(readFileSync(outFile, 'utf8')) as ProbeResult)
      } catch {
        reject(new Error(`lock probe (${mode}) exited with ${code} without a result file`))
      }
    })
  })
}

function storeAt(root: string, options: { staleMs?: number; waitMs?: number; hooks?: Parameters<typeof KnowledgeAssetStore.open>[0]['hooks'] } = {}): KnowledgeAssetStore {
  return KnowledgeAssetStore.open({
    root,
    now: FIXED_NOW,
    installId: counterInstalls(),
    validateDataSchema: false,
    lock: {
      ...(options.staleMs === undefined ? {} : { staleMs: options.staleMs }),
      ...(options.waitMs === undefined ? {} : { waitMs: options.waitMs }),
    },
    ...(options.hooks === undefined ? {} : { hooks: options.hooks }),
  })
}

function readdirStaging(root: string): string[] {
  const staging = join(root, '.staging')
  if (!existsSync(staging)) return []
  return readdirSync(staging)
}

describe('index lock scope', () => {
  it('protects a live staging owner past the default stale window from recovery, commit and preflight', async () => {
    const root = temp('kb-root-')
    const workspace = temp('kb-src-')
    const built = buildSyntheticHardwarePackage(join(workspace, 'candidate'))
    const probeDir = temp('kb-probe-')
    const probeFile = join(probeDir, 'probe.mjs')
    writeFileSync(probeFile, PROBE, 'utf8')
    const staleMs = 250
    const waitMs = 600
    let stagedCandidate = ''
    let stagingSurvived = false
    let lockSurvived = false
    let probes: ProbeResult[] = []
    const store = storeAt(root, {
      staleMs,
      waitMs,
      hooks: {
        afterStaging: async (context) => {
          stagedCandidate = context.candidate_id
          // Age the live lock record beyond the default 30s stale window. A waiter
          // must still see a live pid and refuse to take the lock over.
          writeFileSync(join(root, '.index.lock'), JSON.stringify({ pid: process.pid, at: Date.now() - 31_000 }), 'utf8')
          await new Promise(resolve => setTimeout(resolve, staleMs + 250))
          stagingSurvived = existsSync(join(root, '.staging', context.candidate_id))
          probes = await Promise.all([
            probe(probeFile, root, { staleMs, waitMs }, 'recover'),
            probe(probeFile, root, { staleMs, waitMs }, 'commit', context.candidate_id, `sha256:${'0'.repeat(64)}`),
            probe(probeFile, root, { staleMs, waitMs }, 'preflight', built.directory),
          ])
          stagingSurvived = stagingSurvived && existsSync(join(root, '.staging', context.candidate_id))
          lockSurvived = existsSync(join(root, '.index.lock'))
        },
      },
    })
    const plan = await store.preflightImport({ kind: 'hardware', sourceDirectory: built.directory })
    expect(plan.action).toBe('install')
    expect(probes.map(result => result.code)).toEqual(['store_busy', 'store_busy', 'store_busy'])
    expect(stagingSurvived).toBe(true)
    expect(lockSurvived).toBe(true)
    expect(existsSync(join(root, '.staging', stagedCandidate))).toBe(true)
    expect(store.list()).toEqual([])
    const receipt = await store.commitImport({
      candidate_id: plan.candidate_id,
      plan_digest: plan.plan_digest,
      confirmation: syntheticConfirmation(),
    })
    expect(receipt.status).toBe('installed')
  })

  it('serializes same-content preflights without deleting each other’s staging', async () => {
    const root = temp('kb-root-')
    const workspace = temp('kb-src-')
    const built = buildSyntheticHardwarePackage(join(workspace, 'candidate'))
    const store = storeAt(root)
    const first = await store.preflightImport({ kind: 'hardware', sourceDirectory: built.directory })
    const second = await store.preflightImport({ kind: 'hardware', sourceDirectory: built.directory })
    expect(second.action).toBe('install')
    expect(second.candidate_id).toBe(first.candidate_id)
    expect(readdirStaging(root)).toHaveLength(1)
    // The earlier plan stays committable: the replacement staged identical bytes.
    const receipt = await store.commitImport({
      candidate_id: first.candidate_id,
      plan_digest: first.plan_digest,
      confirmation: syntheticConfirmation(),
    })
    expect(receipt.status).toBe('installed')
    expect(store.list()).toHaveLength(1)
  })

  it('releases the lock on cancellation, rejection and hook failure', async () => {
    const root = temp('kb-root-')
    const workspace = temp('kb-src-')
    const built = buildSyntheticHardwarePackage(join(workspace, 'candidate'))
    const store = storeAt(root, { staleMs: 200, waitMs: 250 })
    const controller = new AbortController()
    controller.abort()
    await expect(store.preflightImport({ kind: 'hardware', sourceDirectory: built.directory, signal: controller.signal }))
      .rejects.toMatchObject({ code: 'cancelled' })
    expect(() => store.recover()).not.toThrow()

    const emptyCandidate = join(workspace, 'empty-candidate')
    mkdirSync(emptyCandidate)
    const rejected = await store.preflightImport({ kind: 'hardware', sourceDirectory: emptyCandidate })
    expect(rejected.action).toBe('rejected')
    expect(() => store.recover()).not.toThrow()

    const hookRoot = temp('kb-root-')
    const failing = storeAt(hookRoot, {
      staleMs: 200,
      waitMs: 250,
      hooks: {
        afterStaging: () => {
          throw new Error('simulated hook failure')
        },
      },
    })
    await expect(failing.preflightImport({ kind: 'hardware', sourceDirectory: built.directory }))
      .rejects.toThrow(/simulated hook failure/u)
    // If the lock leaked, recovery would return store_busy instead of sweeping.
    const recovery = failing.recover()
    expect(recovery.removed_staging).toHaveLength(1)
  })

  it('reclaims a lock only when its owner process is gone', () => {
    const root = temp('kb-root-')
    const store = storeAt(root, { staleMs: 500, waitMs: 300 })
    const lockPath = join(root, '.index.lock')
    // Beyond any plausible pid on Windows/Linux, so liveness proves it dead.
    writeFileSync(lockPath, JSON.stringify({ pid: 2_147_483_600, at: Date.now() }), 'utf8')
    const report = store.recover()
    expect(report.index_revision).toBe(0)
    expect(existsSync(lockPath)).toBe(false)
  })

  it('reclaims an unreadable lock file only after the stale window', () => {
    const root = temp('kb-root-')
    const store = storeAt(root, { staleMs: 250, waitMs: 200 })
    const lockPath = join(root, '.index.lock')
    writeFileSync(lockPath, '{half-written', 'utf8')
    expect(() => store.recover()).toThrow(expect.objectContaining({ code: 'store_busy' }))
    const old = new Date(Date.now() - 5_000)
    utimesSync(lockPath, old, old)
    const report = store.recover()
    expect(report.index_revision).toBe(0)
    expect(existsSync(lockPath)).toBe(false)
  })
})
