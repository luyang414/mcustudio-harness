import type { CodingActionContext, CodingTurnChangesDiffResult, CodingTurnChangesSummaryResult, DesktopView } from '@mcustudio/desktop-protocol'
import { dshSessionId } from './session-id.js'

/** The local bridge methods the DSH changed-files routes need. */
export interface TurnChangesBridge {
  getView(): Promise<DesktopView>
  codingTurnChangesSummary?(request: CodingActionContext & { seq: number }): Promise<CodingTurnChangesSummaryResult | undefined>
  codingTurnChangesDiff?(request: CodingActionContext & { seq: number; index: number }): Promise<CodingTurnChangesDiffResult | undefined>
}

const missing = (): Response => new Response(null, { status: 404 })
const unavailableStatus = { 'snapshot-missing': 410, 'snapshot-corrupt': 422, 'write-failed': 503, 'storage-limit': 413 } as const
const unavailableMessage = {
  [unavailableStatus['snapshot-missing']]: 'history.snapshotMissing',
  [unavailableStatus['snapshot-corrupt']]: 'history.snapshotCorrupt',
  [unavailableStatus['write-failed']]: 'history.writeFailed',
  [unavailableStatus['storage-limit']]: 'history.storageLimit',
} as const

export type TurnChangesUnavailableMessage = typeof unavailableMessage[keyof typeof unavailableMessage]

export function turnChangesUnavailableMessage(status: number): TurnChangesUnavailableMessage | undefined {
  return unavailableMessage[status as keyof typeof unavailableMessage]
}

export function isTurnChangesUnavailableMessage(value: unknown): value is TurnChangesUnavailableMessage {
  return Object.values(unavailableMessage).some(message => value === message)
}

function responseFor(result: CodingTurnChangesSummaryResult | CodingTurnChangesDiffResult | undefined): Response {
  if (result === undefined) return missing()
  const status = 'kind' in result && result.kind === 'unavailable' ? unavailableStatus[result.reason] : 200
  return new Response(JSON.stringify(result), { status, headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' } })
}

function requestUrl(input: RequestInfo | URL): URL | undefined {
  try {
    return new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url, 'dsh-local://app/index.html')
  } catch {
    return undefined
  }
}

function integer(value: string | null): number | undefined {
  if (value === null || !/^\d+$/u.test(value)) return undefined
  const parsed = Number(value)
  return Number.isSafeInteger(parsed) && parsed >= 0 ? parsed : undefined
}

export function turnChangesContext(view: DesktopView | undefined, requested: string | null): CodingActionContext | undefined {
  const coding = view?.snapshot?.coding
  if (view?.connection !== 'connected' || view.hostInstanceId === undefined || coding === undefined
    || dshSessionId(coding.workspaceId, coding.sessionId) !== requested) return undefined
  return { hostInstanceId: view.hostInstanceId, workspaceId: coding.workspaceId, sessionId: coding.sessionId }
}

/**
 * Serve the changed-files card's authenticated reads from the local Host.
 * `ui-deliverables` uses relative `api/changes.*` fetches; the DSH preview CSP
 * forbids network connections, so these are answered from the preload bridge
 * instead of the `dsh-local:` protocol.
 */
export function createTurnChangesFetch(bridge: TurnChangesBridge) {
  return async function turnChangesFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response | undefined> {
    const method = init?.method ?? (input instanceof Request ? input.method : 'GET')
    if (method !== 'GET') return undefined
    const url = requestUrl(input)
    if (url === undefined || url.protocol !== 'dsh-local:' || url.host !== 'app') return undefined
    if (url.pathname !== '/api/changes.summary' && url.pathname !== '/api/changes.diff') return undefined
    const requested = url.searchParams.get('sessionId')
    const seq = integer(url.searchParams.get('seq'))
    if (requested === null || seq === undefined) return missing()
    const context = turnChangesContext(await bridge.getView(), requested)
    if (context === undefined) return missing()
    const index = integer(url.searchParams.get('index'))
    const result = url.pathname === '/api/changes.summary'
      ? await bridge.codingTurnChangesSummary?.({ ...context, seq })
      : index === undefined ? undefined : await bridge.codingTurnChangesDiff?.({ ...context, seq, index })
    if (turnChangesContext(await bridge.getView(), requested)?.hostInstanceId !== context.hostInstanceId) return missing()
    return responseFor(result)
  }
}
