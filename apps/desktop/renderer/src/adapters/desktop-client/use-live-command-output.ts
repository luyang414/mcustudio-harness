import { useSyncExternalStore } from 'react'
import type { LiveCommandOutputSource } from './live-command-output'

const emptySubscribe = () => () => {}
const emptySnapshot = () => undefined

/** Build seam consumed by the original BashRow; previews have no live source. */
export function useLiveCommandOutput(sessionId: string, callId: string) {
  const source = (globalThis as { __DSH_COMMAND_OUTPUT__?: LiveCommandOutputSource }).__DSH_COMMAND_OUTPUT__
  return useSyncExternalStore(source?.subscribe ?? emptySubscribe, () => source?.getSnapshot(sessionId, callId), emptySnapshot)
}
