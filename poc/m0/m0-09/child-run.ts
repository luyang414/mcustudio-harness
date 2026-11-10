import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const stateDir = process.argv[2]
const runId = process.argv[3] ?? `run-${Date.now()}`
if (!stateDir) throw new Error('usage: child-run.ts <stateDir> <runId>')

mkdirSync(join(stateDir, 'runs'), { recursive: true })
mkdirSync(join(stateDir, 'proposals'), { recursive: true })

const now = new Date().toISOString()
writeFileSync(
  join(stateDir, 'runs', `${runId}.json`),
  JSON.stringify({ runId, status: 'running', pid: process.pid, startedAt: now, attempt: 1, verifierPassed: false }, null, 2),
)
writeFileSync(
  join(stateDir, 'proposals', `${runId}-p1.json`),
  JSON.stringify({ proposalId: `${runId}-p1`, runId, status: 'approved', approvedAt: now, executed: false, expiresAt: now }, null, 2),
)
writeFileSync(join(stateDir, `${runId}.ready`), 'ready')

setInterval(() => {}, 1000)
