export type QuitReviewPhase = 'confirm' | 'checking' | 'blocked' | 'ready'
export type QuitReviewAction = 'return' | 'stop' | 'recheck' | 'continue'

export interface QuitReviewView {
  readonly id: string
  readonly phase: QuitReviewPhase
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

export function allowsQuitReviewAction(phase: QuitReviewPhase, action: unknown): action is QuitReviewAction {
  if (phase === 'checking') return false
  if (action === 'return') return true
  return (phase === 'confirm' && action === 'stop')
    || (phase === 'blocked' && action === 'recheck')
    || (phase === 'ready' && action === 'continue')
}
