export type PlatformQuitPhase = 'confirm' | 'checking' | 'blocked' | 'ready'
export type PlatformQuitAction = 'return' | 'stop' | 'recheck' | 'continue'

export interface PlatformQuitView {
  readonly id: string
  readonly phase: PlatformQuitPhase
  readonly snapshot: {
    readonly known: boolean
    readonly items: readonly {
      readonly operationId: string
      readonly projectRoot: string
      readonly phase: string
      readonly kind?: 'build' | 'agent' | 'approval'
    }[]
  }
  readonly detail?: string
}

export function allowsPlatformQuitAction(phase: PlatformQuitPhase, action: unknown): action is PlatformQuitAction {
  if (phase === 'checking') return false
  if (action === 'return') return true
  return (phase === 'confirm' && action === 'stop')
    || (phase === 'blocked' && action === 'recheck')
    || (phase === 'ready' && action === 'continue')
}
