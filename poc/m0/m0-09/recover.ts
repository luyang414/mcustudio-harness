import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { assert, report, step } from '../harness/assert.ts'
import { repoRoot } from '../harness/env.ts'
import { runtimeRoot } from '../harness/session.ts'

const stateDir = join(runtimeRoot, 'work-m0-09/state')
const evidenceDir = join(repoRoot, 'poc/m0/m0-09/evidence')
rmSync(stateDir, { recursive: true, force: true })
mkdirSync(join(stateDir, 'runs'), { recursive: true })
mkdirSync(join(stateDir, 'proposals'), { recursive: true })
mkdirSync(evidenceDir, { recursive: true })

interface RunRecord {
  runId: string
  status: string
  pid: number
  startedAt: string
  attempt: number
  verifierPassed: boolean
  reason?: string
}

interface ProposalRecord {
  proposalId: string
  runId: string
  status: string
  approvedAt: string
  executed: boolean
  expiresAt: string
  reason?: string
}

function readJson<T>(file: string): T {
  return JSON.parse(readFileSync(file, 'utf8')) as T
}

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

function recover(): { runs: RunRecord[]; proposals: ProposalRecord[]; actions: string[] } {
  const actions: string[] = []
  const runs = readdirSync(join(stateDir, 'runs')).map((name) => readJson<RunRecord>(join(stateDir, 'runs', name)))
  const proposals = readdirSync(join(stateDir, 'proposals')).map((name) =>
    readJson<ProposalRecord>(join(stateDir, 'proposals', name)),
  )

  for (const run of runs) {
    if (run.status === 'running' && !isAlive(run.pid)) {
      run.status = 'interrupted'
      run.reason = 'orphan-run: process exited without settle'
      actions.push(`${run.runId}: running -> interrupted`)
    }
    if (run.status === 'done' && !run.verifierPassed) {
      run.status = 'failed'
      run.reason = 'done without verifier.passed'
      actions.push(`${run.runId}: done -> failed (no verifier evidence)`)
    }
    writeFileSync(join(stateDir, 'runs', `${run.runId}.json`), JSON.stringify(run, null, 2))
  }

  for (const proposal of proposals) {
    const run = runs.find((item) => item.runId === proposal.runId)
    if (proposal.status === 'approved' && !proposal.executed && run?.status !== 'done') {
      proposal.status = 'invalidated'
      proposal.reason = 'run not completed; approval must be re-issued'
      actions.push(`${proposal.proposalId}: approved -> invalidated`)
    }
    writeFileSync(join(stateDir, 'proposals', `${proposal.proposalId}.json`), JSON.stringify(proposal, null, 2))
  }

  return { runs, proposals, actions }
}

try {
  await step('orphan run and stale approval are detected after crash', async () => {
    const child = spawn(process.execPath, ['--import', 'tsx', join(repoRoot, 'poc/m0/m0-09/child-run.ts'), stateDir, 'run-crash'], {
      stdio: 'ignore',
      cwd: repoRoot,
    })
    const ready = join(stateDir, 'run-crash.ready')
    for (let i = 0; i < 100 && !existsSync(ready); i += 1) {
      await new Promise((done) => setTimeout(done, 100))
    }
    assert(existsSync(ready), 'child did not initialize state in time')
    child.kill('SIGKILL')
    await new Promise((done) => setTimeout(done, 500))

    const result = recover()
    const run = result.runs.find((item) => item.runId === 'run-crash')
    const proposal = result.proposals.find((item) => item.runId === 'run-crash')
    assert(run?.status === 'interrupted', `expected interrupted, got ${run?.status}`)
    assert(proposal?.status === 'invalidated', `expected invalidated, got ${proposal?.status}`)
    writeFileSync(join(evidenceDir, 'recovery.json'), `${JSON.stringify(result, null, 2)}\n`, 'utf8')
  })

  await step('negative: done without verifier evidence is corrected, not trusted', async () => {
    writeFileSync(
      join(stateDir, 'runs', 'run-fake-done.json'),
      JSON.stringify({ runId: 'run-fake-done', status: 'done', pid: process.pid, startedAt: new Date().toISOString(), attempt: 1, verifierPassed: false }, null, 2),
    )
    const result = recover()
    const run = result.runs.find((item) => item.runId === 'run-fake-done')
    assert(run?.status === 'failed', `expected failed, got ${run?.status}`)
    assert((run.reason ?? '').includes('verifier'), 'missing verifier reason')
    writeFileSync(join(evidenceDir, 'recovery-negative.json'), `${JSON.stringify(result.actions, null, 2)}\n`, 'utf8')
  })

  report(true)
} catch (error) {
  console.error(error)
  report(false)
}
