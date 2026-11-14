import type { CodingActionContext } from './coding.js'
import type { CodingActionResult } from './frames.js'

export interface DshRevertRequest {
  readonly context: CodingActionContext
  readonly revision: string
}

/** Only an active context receives file names. A detached receipt carries counts or an outcome. */
export type DshRevertReceipt =
  | NonNullable<CodingActionResult['revertChanges']>
  | { readonly outcome: 'completed'; readonly revertedCount: number; readonly conflictCount: number }
  | { readonly outcome: 'cancelled' | 'rejected' | 'unknown' }
