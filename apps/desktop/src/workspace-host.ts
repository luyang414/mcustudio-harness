import type { HostClient } from './host-client.js'

type Candidate = Pick<HostClient, 'start' | 'dispose'> & {
  view?(): { snapshot?: { session: { status: string; reason?: string; error?: string } } }
}

/** Keep the visible workspace until both the process and its Coding session are ready. */
export async function startReplacementHost<T extends Candidate>(owner: Pick<HostClient, 'start' | 'dispose'>, candidate: T): Promise<T> {
  try {
    await candidate.start()
    if (candidate.view !== undefined) {
      const deadline = Date.now() + 15_000
      for (;;) {
        const status = candidate.view().snapshot?.session
        if (status?.status === 'ready') break
        if (status?.status === 'failed') throw new Error(status.error ?? 'Workspace session failed to start')
        // idle + model-not-configured / model-credential-missing 是正常可进入状态：
        // 必须先切到目标工作区，用户才能在那里修正模型配置。
        if (status?.status === 'idle') break
        if (Date.now() >= deadline) throw new Error('Workspace session did not become ready')
        await new Promise(resolve => setTimeout(resolve, 25))
      }
    }
  }
  catch (error) { await candidate.dispose(); throw error }
  await owner.dispose()
  return candidate
}
