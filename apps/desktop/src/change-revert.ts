import { matchesCodingContext, parseHostParams, type CodingActionContext, type CodingChangePreview, type DshRevertReceipt } from '@agent-desktop/desktop-protocol'
import type { HostClient } from './host-client.js'

type RevertHost = Pick<HostClient, 'instanceId' | 'call'> & {
  snapshot(): { coding?: Pick<CodingActionContext, 'workspaceId' | 'sessionId'> } | undefined
}

export async function revertCodingChanges(
  payload: unknown,
  getHost: () => RevertHost,
  trusted: () => boolean,
  confirm: (preview: CodingChangePreview) => Promise<boolean>,
  available: () => boolean,
): Promise<DshRevertReceipt> {
  const unavailable = { reverted: [], conflicts: [], code: 'changes/revert-unavailable' } as const
  const stale = { reverted: [], conflicts: [], code: 'changes/revision-stale' } as const
  if (!trusted() || !available() || typeof payload !== 'object' || payload === null || Array.isArray(payload)) {
    return unavailable
  }
  const fields = payload as Record<string, unknown>
  const parsed = parseHostParams('codingAction', { ...fields, kind: 'revertChanges' })
  if (!parsed.ok || parsed.value.kind !== 'revertChanges' || parsed.value.revision.length > 128) {
    return unavailable
  }

  const action = parsed.value
  const owner = getHost()
  const stillActive = (): boolean =>
    getHost() === owner && matchesCodingContext(owner.instanceId, owner.snapshot()?.coding, action.context)
  if (!stillActive()) return stale

  const changes = await owner.call('codingChanges', action.context).catch(() => undefined)
  if (!trusted()) throw new Error('Untrusted DSH frame')
  if (!available() || !stillActive()) return stale
  if (changes === undefined || !changes.revert.allowed
    || !changes.revert.files.some(file => file.origin === 'file-tool' && file.revertible)) return unavailable
  if (changes.revert.revision !== action.revision) return stale
  const accepted = await confirm(changes.revert).catch(() => false)
  if (!trusted()) throw new Error('Untrusted DSH frame')
  if (!accepted) return { outcome: 'cancelled' }
  if (!available() || !stillActive()) return stale

  // A transport error after dispatch cannot tell us whether Host already wrote files.
  const result = await owner.call('codingAction', action).catch(() => undefined)
  if (!trusted()) throw new Error('Untrusted DSH frame')
  const receipt = result?.sessionId === action.context.sessionId ? result.revertChanges : undefined
  if (receipt === undefined) return { outcome: 'unknown' }
  if (stillActive()) return receipt
  if (receipt.code !== undefined) return { outcome: 'rejected' }
  return { outcome: 'completed', revertedCount: receipt.reverted.length, conflictCount: receipt.conflicts.length }
}
