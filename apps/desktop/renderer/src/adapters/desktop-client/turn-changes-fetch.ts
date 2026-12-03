import type { CodingTurnChangesDiff, CodingTurnChangesSummary, DesktopView } from '@agent-desktop/desktop-protocol'
import { dshSessionId } from './session-id'

/** The local bridge methods the DSH changed-files routes need. */
export interface TurnChangesBridge {
  getView(): Promise<DesktopView>
  codingTurnChangesSummary?(seq: number): Promise<CodingTurnChangesSummary | undefined>
  codingTurnChangesDiff?(request: { seq: number; index: number }): Promise<CodingTurnChangesDiff | undefined>
}

const json = (value: unknown): Response => new Response(JSON.stringify(value), {
  status: 200, headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' },
})
const missing = (): Response => new Response(null, { status: 404 })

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

/** Whether the request names the active DSH session. */
async function activeSession(bridge: TurnChangesBridge, requested: string | null): Promise<boolean> {
  if (requested === null) return false
  const view = await bridge.getView()
  const coding = view.snapshot?.coding
  return view.connection === 'connected' && coding !== undefined
    && dshSessionId(coding.workspaceId, coding.sessionId) === requested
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
    if (!await activeSession(bridge, url.searchParams.get('sessionId'))) return missing()
    const seq = integer(url.searchParams.get('seq'))
    if (seq === undefined) return missing()
    if (url.pathname === '/api/changes.summary') {
      if (bridge.codingTurnChangesSummary === undefined) return missing()
      const summary = await bridge.codingTurnChangesSummary(seq)
      if (!await activeSession(bridge, url.searchParams.get('sessionId'))) return missing()
      return summary === undefined ? missing() : json(summary)
    }
    const index = integer(url.searchParams.get('index'))
    if (index === undefined || bridge.codingTurnChangesDiff === undefined) return missing()
    const diff = await bridge.codingTurnChangesDiff({ seq, index })
    if (!await activeSession(bridge, url.searchParams.get('sessionId'))) return missing()
    return diff === undefined ? missing() : json(diff)
  }
}
