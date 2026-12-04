import type { CodingAgentPresetErrorCode } from '@agent-desktop/desktop-protocol'
import { resolveRequestedAgentPreset, resolveSavedAgentPreset, type AgentPresetDefinition } from '../agent-presets/index.js'
import type { CodingSessionIndexRow } from '../coding-session-catalog.js'

export type AgentPresetActionFailure = {
  readonly ok: false
  readonly code: CodingAgentPresetErrorCode
  readonly message: string
}
export type AgentPresetChangeResult = { readonly ok: true } | AgentPresetActionFailure

export interface SessionCloseOptions {
  readonly preserveAttachments?: boolean
}

interface SessionReplacement {
  readonly savedPreset: AgentPresetDefinition
  readonly newPreset: AgentPresetDefinition | undefined
}

export interface SessionLifecycleDeps {
  currentSession(): string
  session(id: string): CodingSessionIndexRow | undefined
  replacementFor(id: string): string | undefined
  savedPresetProblem(row: CodingSessionIndexRow): string | undefined
  switchBlockReason(): string | undefined
  settleFinalizing(): Promise<void> | undefined
  disposed(): boolean
  acquireFirstTurnGate(): Promise<() => void>
  hasHistory(): boolean
  keepCurrent(preset: AgentPresetDefinition): boolean
  delivering(): boolean
  queuePending(id: string): boolean
  replaceSession(target: CodingSessionIndexRow, options: SessionReplacement, close: (options?: SessionCloseOptions) => Promise<void>): Promise<AgentPresetChangeResult>
  disposeSession(options: SessionCloseOptions): Promise<void>
  removeStoredSession(id: string): void
}

interface SwitchOptions {
  readonly forceReopen?: boolean
  readonly removingActiveSession?: boolean
}

function failure(code: CodingAgentPresetErrorCode, message: string): AgentPresetActionFailure {
  return { ok: false, code, message }
}

const busyMessage = 'The Coding session is not ready for a preset change.'

/** Serializes switches and deletes, and shares a close while its resources are being released. */
export class SessionLifecycle {
  private changes: Promise<unknown> = Promise.resolve()
  private closing: Promise<void> | undefined

  constructor(private readonly deps: SessionLifecycleDeps) {}

  close(options: SessionCloseOptions = {}): Promise<void> {
    if (this.closing !== undefined) return this.closing
    let resolve!: () => void
    let reject!: (error: unknown) => void
    const promise = new Promise<void>((onResolve, onReject) => {
      resolve = onResolve
      reject = onReject
    })
    this.closing = promise
    void (async () => {
      try {
        await this.deps.disposeSession(options)
        resolve()
      } catch (error) {
        reject(error)
      } finally {
        this.closing = undefined
      }
    })()
    return promise
  }

  switchTo(id: string, preset?: string, forceReopen = false): Promise<AgentPresetChangeResult> {
    return this.enqueue(() => this.switchOne(id, preset, { forceReopen }))
  }

  remove(id: string): Promise<boolean> {
    return this.enqueue(async () => {
      const settling = this.deps.settleFinalizing()
      if (settling !== undefined) await settling
      if (this.deps.disposed() || this.deps.switchBlockReason() !== undefined || this.deps.session(id) === undefined) return false
      const replacement = this.deps.replacementFor(id)
      if (replacement === undefined) return false
      if (id === this.deps.currentSession() && !(await this.switchOne(replacement, undefined, { removingActiveSession: true })).ok) return false
      this.deps.removeStoredSession(id)
      return true
    })
  }

  private enqueue<T>(change: () => Promise<T>): Promise<T> {
    const result = this.changes.then(change)
    this.changes = result.catch(() => undefined)
    return result
  }

  private target(id: string): { ok: true; row: CodingSessionIndexRow; preset: AgentPresetDefinition } | AgentPresetActionFailure {
    const row = this.deps.session(id)
    if (row === undefined) return failure('agent-preset/not-found', 'The target session does not exist.')
    const problem = this.deps.savedPresetProblem(row)
    if (problem !== undefined) return failure('agent-preset/unavailable', problem)
    const saved = resolveSavedAgentPreset(row.agentPreset)
    if (!saved.ok) return failure('agent-preset/unavailable', saved.message)
    return { ok: true, row, preset: saved.preset }
  }

  private presetBlock(row: CodingSessionIndexRow): AgentPresetActionFailure | undefined {
    if (row.id === this.deps.currentSession()) {
      if (this.deps.hasHistory()) return failure('agent-preset/locked', 'The first turn has started; the preset is locked.')
    } else if (row.blank !== true) {
      return failure('agent-preset/locked', 'Only a blank target session can change preset.')
    }
    if (this.deps.queuePending(row.id)) return failure('agent-preset/busy', busyMessage)
    return undefined
  }

  private async switchOne(id: string, requestedPreset: string | undefined, options: SwitchOptions): Promise<AgentPresetChangeResult> {
    const settling = this.deps.settleFinalizing()
    if (settling !== undefined) await settling
    const initialBlock = this.deps.switchBlockReason()
    if (initialBlock !== undefined) return failure('agent-preset/busy', initialBlock)
    const initial = this.target(id)
    if (!initial.ok) return initial
    const requested = requestedPreset === undefined ? undefined : resolveRequestedAgentPreset(requestedPreset)
    if (requested !== undefined && !requested.ok) return failure(requested.code, requested.message)
    const candidate = requested?.preset
    if (candidate !== undefined && candidate.id !== initial.preset.id) {
      const blocked = this.presetBlock(initial.row)
      if (blocked !== undefined) return blocked
    }

    const release = await this.deps.acquireFirstTurnGate()
    try {
      const finalizing = this.deps.settleFinalizing()
      if (finalizing !== undefined) await finalizing
      const block = this.deps.switchBlockReason()
      if (block !== undefined) return failure('agent-preset/busy', block)
      const target = this.target(id)
      if (!target.ok) return target
      const newPreset = candidate?.id === target.preset.id ? undefined : candidate
      if (newPreset !== undefined) {
        const blocked = this.presetBlock(target.row)
        if (blocked !== undefined) return blocked
      }
      const current = this.deps.currentSession()
      if (id === current && newPreset === undefined && options.forceReopen !== true && this.deps.keepCurrent(target.preset)) return { ok: true }
      if (this.deps.delivering() || (options.removingActiveSession === true && this.deps.queuePending(current))) {
        return failure('agent-preset/busy', '当前会话仍有待投递消息，请先处理队列。')
      }
      return await this.deps.replaceSession(target.row, { savedPreset: target.preset, newPreset }, close => this.close(close))
    } finally {
      release()
    }
  }
}
