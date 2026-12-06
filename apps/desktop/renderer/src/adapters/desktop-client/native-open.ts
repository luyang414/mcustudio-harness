import type { CodingActionContext } from '@mcustudio/desktop-protocol'
import type { createDshTransport, LocalDshBridge } from './transport'

export function nativeOpenTransport(api: LocalDshBridge, context: () => CodingActionContext | undefined,
  rpc: Pick<ReturnType<typeof createDshTransport>['rpc'], 'call'>) {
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
      if (api.nativeOpen === undefined) return new Response(null, { status: 503 })
      try {
        if (String(input) === 'open-in-app/apps') {
          const scope = await readyContext()
          if (scope === undefined) return new Response(null, { status: 503 })
          const value = await api.nativeOpen({ kind: 'catalog', context: scope }) as { apps: readonly string[]; icons: Record<string, string> }
          icons = value.icons
          return Response.json({ apps: value.apps })
        }
        if (String(input) !== 'open-in-app/open' || init?.method !== 'POST' || typeof init.body !== 'string') return new Response(null, { status: 400 })
        const request = JSON.parse(init.body) as { app?: unknown; path?: unknown } | null
        if (typeof request?.app !== 'string' || typeof request.path !== 'string') return new Response(null, { status: 400 })
        const timeout = AbortSignal.timeout(5_000)
        const signal = init.signal == null ? timeout : AbortSignal.any([init.signal, timeout])
        const result = await rpc.call('/api', 'session/openWorkspacePath', { args: { path: request.path, application: request.app } }, signal)
        return new Response(null, { status: result.ok ? 204 : result.error.code === 'workspace/busy' ? 409 : 400 })
      } catch { return new Response(null, { status: 400 }) }
    },
  }
}
