export interface StudioWorkspace {
  workspaceId: string
  path: string
  sessionIds: readonly string[]
}

interface SessionSummary {
  displayTitle: string
  blank: boolean
  origin?: 'subagent'
  retainedBy: { readonly mainView?: number }
}

export interface StudioSessionCatalog {
  byId: Readonly<Record<string, SessionSummary | undefined>>
}

export function studioWorkspace<T extends StudioWorkspace>(items: readonly T[], root: string | undefined): T | undefined {
  const pathKey = (path: string) => path.replaceAll('\\', '/').replace(/\/+$/u, '').toLowerCase()
  return root === undefined ? undefined : items.find(item => pathKey(item.path) === pathKey(root))
}

export function studioSessionList(workspace: StudioWorkspace | undefined, catalog: StudioSessionCatalog,
  archivedIds: readonly string[]) {
  const selectedId = workspace?.sessionIds.find(id => (catalog.byId[id]?.retainedBy.mainView ?? 0) > 0)
  const rows = (workspace?.sessionIds ?? []).flatMap(id => {
    const session = catalog.byId[id]
    if (session === undefined || session.origin === 'subagent' || archivedIds.includes(id)
      || (session.blank && id !== selectedId)) return []
    return [{ id, title: session.blank && !session.displayTitle.trim() ? '新会话' : session.displayTitle || id }]
  })
  return { rows, selectedId }
}
