import type { BackgroundJobManager } from '@agent-desktop/agent-host'
import type { HostSessionHandle } from '@agent-desktop/runtime-pi'
import { sessionFileFor } from '../coding-session-catalog.js'

/** The current Pi handle and its event subscription belong to the selected session. */
export class SessionRuntime {
  private identity: { id: string; file: string }
  private currentHandle: HostSessionHandle | undefined
  private unsubscribeEvents: (() => void) | undefined
  jobs: BackgroundJobManager | undefined

  constructor(private readonly agentDir: string, id: string) {
    this.identity = { id, file: sessionFileFor(agentDir, id) }
  }

  get id(): string { return this.identity.id }
  get file(): string { return this.identity.file }
  get handle(): HostSessionHandle | undefined { return this.currentHandle }

  select(id: string): void {
    this.identity = { id, file: sessionFileFor(this.agentDir, id) }
  }

  attach(handle: HostSessionHandle): void {
    this.currentHandle = handle
  }

  subscribe(handle: HostSessionHandle, listener: Parameters<HostSessionHandle['session']['subscribe']>[0]): void {
    this.unsubscribeEvents = handle.session.subscribe(listener)
  }

  unsubscribe(): void {
    this.unsubscribeEvents?.()
    this.unsubscribeEvents = undefined
  }

  disposeHandle(): void {
    this.unsubscribe()
    this.currentHandle?.dispose()
    this.currentHandle = undefined
  }

  async disposeJobs(): Promise<void> {
    await this.jobs?.dispose()
    this.jobs = undefined
  }
}
