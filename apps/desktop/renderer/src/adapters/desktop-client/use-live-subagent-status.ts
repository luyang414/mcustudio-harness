import { useSyncExternalStore } from 'react'
import type { LiveSubagentStatusSource } from './live-subagent-status'

const emptySubscribe = () => () => {}
const emptySnapshot = () => undefined

/** Build seam for the DSH subagent row. Unrelated and recorded cards don't subscribe. */
export function useLiveSubagentStatus(sessionId: string, callId: string, active: boolean) {
  const source = active ? (globalThis as { __DSH_SUBAGENT_STATUS__?: LiveSubagentStatusSource }).__DSH_SUBAGENT_STATUS__ : undefined
  return useSyncExternalStore(source?.subscribe ?? emptySubscribe, () => source?.getSnapshot(sessionId, callId), emptySnapshot)
}
