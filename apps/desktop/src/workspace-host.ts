import type { HostClient } from './host-client.js'

type Candidate = Pick<HostClient, 'start' | 'dispose'> & {
  view?(): { snapshot?: { session: { status: string; reason?: string; error?: string } } }
}

export async function waitForWorkspaceBoot(host: Required<Pick<Candidate, 'view'>>) {
  const deadline = Date.now() + 15_000
  for (;;) {
    const session = host.view().snapshot?.session
    if (session?.status === 'ready' || session?.status === 'failed'
      || (session?.status === 'idle' && session.reason !== undefined)) return session
    if (Date.now() >= deadline) throw new Error('Workspace session did not finish starting')
    await new Promise(resolve => setTimeout(resolve, 25))
  }
}

/** Keep the visible workspace until both the process and its Coding session are ready. */
export async function startReplacementHost<T extends Candidate>(owner: Pick<HostClient, 'start' | 'dispose'>, candidate: T): Promise<T> {
  try {
    await candidate.start()
    if (candidate.view !== undefined) {
      const session = await waitForWorkspaceBoot({ view: () => candidate.view!() })
      if (session.status !== 'ready' && session.status !== 'idle') throw new Error(session.error ?? 'Workspace session failed to start')
    }
  }
  catch (error) { await candidate.dispose(); throw error }
  await owner.dispose()
  return candidate
}
