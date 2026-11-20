import { setTimeout as delay } from 'node:timers/promises'
import type { OperationJobRegistry } from './operation-job-registry.js'
import { blockingItems, type PendingOperation, type PendingSnapshot, type ReleaseEvidence } from './shell-lifecycle.js'

interface ReleaseCheck {
  readPending(): Promise<PendingSnapshot>
  retainedJobs(): readonly string[]
  timeoutMs?: number
}

/** 等待已请求停止的操作落盘。清单读不到或出现释放未知时保留核对入口。 */
export async function checkOperationRelease(check: ReleaseCheck): Promise<ReleaseEvidence> {
  const deadline = Date.now() + (check.timeoutMs ?? 2500)
  for (;;) {
    const snapshot = await check.readPending()
    const pending = blockingItems(snapshot)
    const jobs = check.retainedJobs()
    const unresolved = [...new Set([...pending.map(item => item.operationId), ...jobs])]
    if (!snapshot.known || unresolved.length === 0 || pending.some(item => item.phase === 'result_unknown') || Date.now() >= deadline) {
      return { known: snapshot.known, unresolved, jobsActive: jobs.length, hostRunning: false }
    }
    await delay(50)
  }
}

export function releaseForProjectClose(projectRoot: string, items: readonly PendingOperation[], deps: {
  readProjectPending(projectRoot: string): Promise<PendingSnapshot>
  retainedJobs(): readonly string[]
  timeoutMs?: number
}): Promise<ReleaseEvidence> {
  const builds = new Set(items.filter(item => item.kind === 'build').map(item => item.operationId))
  return checkOperationRelease({
    readPending: () => deps.readProjectPending(projectRoot),
    retainedJobs: () => deps.retainedJobs().filter(id => builds.has(id)),
    timeoutMs: deps.timeoutMs ?? 2500,
  })
}

interface ExitReleaseDependencies extends ReleaseCheck {
  operationsRunning(): boolean
  shutdownCoding(): Promise<void>
  shutdownOperations(): Promise<void>
}

export async function releaseForApplicationExit(deps: ExitReleaseDependencies): Promise<ReleaseEvidence> {
  const evidence = await checkOperationRelease(deps)
  if (!evidence.known || evidence.unresolved.length > 0) return { ...evidence, hostRunning: deps.operationsRunning() }
  await deps.shutdownCoding()
  await deps.shutdownOperations()
  return { ...evidence, hostRunning: deps.operationsRunning() }
}

/** 原 Job 的零进程读数先落盘，随后才丢弃句柄，以便落盘失败时重试。 */
export async function confirmJobRelease(
  jobs: Pick<OperationJobRegistry, 'activeProcesses' | 'release'> | undefined,
  operationId: string,
  persist: (evidence: string) => Promise<void>,
): Promise<string> {
  const active = jobs?.activeProcesses(operationId)
  if (jobs === undefined || active === undefined) throw new Error('Original Job is unavailable; resource release remains unconfirmed')
  if (active !== 0) throw new Error('Job processes are still running for this operation')
  const evidence = 'job-active-processes:0'
  await persist(evidence)
  jobs.release(operationId)
  return evidence
}
