import type { CodingActionContext } from '@agent-desktop/desktop-protocol'
import type { LocalDshBridge } from './transport'

export function nativeOpenTransport(api: LocalDshBridge, context: () => CodingActionContext | undefined) {
  let icons: Record<string, string> = {}
  const readyContext = async (): Promise<CodingActionContext | undefined> => {
    const current = context()
    if (current !== undefined) return current
    return new Promise(resolve => {
      let dispose = () => {}
      let settled = false
      const finish = (value?: CodingActionContext) => { if (settled) return; settled = true; clearTimeout(timer); dispose(); resolve(value) }
      const accept = (view: Awaited<ReturnType<LocalDshBridge['getView']>>) => {
        const coding = view.snapshot?.coding
        if (view.connection === 'connected' && view.hostInstanceId !== undefined && coding !== undefined) {
          finish({ hostInstanceId: view.hostInstanceId, workspaceId: coding.workspaceId, sessionId: coding.sessionId })
        }
      }
      const timer = setTimeout(() => finish(), 5_000)
      dispose = api.onView(accept)
      void api.getView().then(accept, () => finish())
    })
  }
  return {
    icon: (id: string) => icons[id] ?? '',
    async fetch(input: string | URL, init?: RequestInit): Promise<Response> {
      const scope = await readyContext()
      if (scope === undefined || api.nativeOpen === undefined) return new Response(null, { status: 503 })
      try {
        if (String(input) === 'open-in-app/apps') {
          const value = await api.nativeOpen({ kind: 'catalog', context: scope }) as { apps: readonly string[]; icons: Record<string, string> }
          icons = value.icons
          return Response.json({ apps: value.apps })
        }
        if (String(input) !== 'open-in-app/open' || init?.method !== 'POST' || typeof init.body !== 'string') return new Response(null, { status: 400 })
        const request = JSON.parse(init.body) as { app: string; path: string }
        await api.nativeOpen({ kind: 'open', context: scope, app: request.app, path: request.path })
        return new Response(null, { status: 204 })
      } catch { return new Response(null, { status: 400 }) }
    },
  }
}
