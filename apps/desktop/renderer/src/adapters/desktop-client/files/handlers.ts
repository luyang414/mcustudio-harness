import { MAX_WORKSPACE_LINES, scopedWorkspaceFileRequestAt, type DesktopView, type ScopedWorkspaceFileRequest,
  type WorkspaceFileResult, type WorkspaceFileScope } from '@agent-desktop/desktop-protocol'
import { liveView } from '../binding'
import { failure, pollDelay, record, streamDenied, success, type RecordValue } from '../rpc'

type FileEndpoint = 'workspaceFiles/list' | 'workspaceFiles/stat' | 'workspaceFiles/read' | 'workspaceFiles/readBytes'

interface WorkspaceFileHandlersDeps {
  workspaceFile(input: ScopedWorkspaceFileRequest): Promise<WorkspaceFileResult | undefined> | undefined
  current(): DesktopView | undefined
  views(signal: AbortSignal): AsyncIterable<DesktopView>
  isActivating(workspaceId: string): boolean
}

export function createWorkspaceFileHandlers(deps: WorkspaceFileHandlersDeps) {
  let readableTransitionWorkspace: string | undefined

  function setReadableTransition(workspaceId: string | undefined): void {
    readableTransitionWorkspace = workspaceId
  }

  async function read(input: ScopedWorkspaceFileRequest, signal: AbortSignal) {
    signal.throwIfAborted()
    const { workspaceId } = input.scope
    const switching = deps.isActivating(workspaceId) && liveView(deps.current())?.context.workspaceId !== workspaceId
    const result = await deps.workspaceFile(input)
    signal.throwIfAborted()
    if (result?.kind === input.kind) return result
    if (!switching) return undefined
    // A preview can mount before Main has validated the target window.
    // Retry when Main allows file reads or the final workspace view arrives.
    for await (const view of deps.views(signal)) {
      if (readableTransitionWorkspace === workspaceId || liveView(view)?.context.workspaceId === workspaceId) {
        signal.throwIfAborted()
        const retry = await deps.workspaceFile(input)
        signal.throwIfAborted()
        return retry?.kind === input.kind ? retry : undefined
      }
      if (!deps.isActivating(workspaceId) || view.connection === 'disconnected') break
    }
    signal.throwIfAborted()
    return undefined
  }

  async function call(endpoint: FileEndpoint, scope: WorkspaceFileScope, request: RecordValue, signal: AbortSignal) {
    const kind = endpoint.slice('workspaceFiles/'.length)
    const range = record(request['range'])
    const options = record(request['options'])
    const bytes = record(options?.['range'])
    try {
      const input = scopedWorkspaceFileRequestAt({ kind, scope, path: request['path'],
        offset: kind === 'read' ? range?.['offset'] ?? 1 : bytes?.['offset'] ?? 0,
        limit: range?.['limit'] ?? MAX_WORKSPACE_LINES, length: bytes?.['length'], baseFile: options?.['baseFile'],
      })
      const result = await read(input, signal)
      if (result === undefined || (result.kind === 'stat' && 'absent' in result)) return failure('无法预览此工作区路径。')
      if (result.kind === 'readBytes') {
        const { kind: _kind, base64, ...window } = result
        return success({ ...window, data: Uint8Array.from(atob(base64), c => c.charCodeAt(0)) })
      }
      const { kind: _kind, ...value } = result
      return success(value)
    } catch { return failure('无法预览此工作区路径。') }
  }

  async function* changes(scope: WorkspaceFileScope, path: string, signal: AbortSignal) {
    const input = scopedWorkspaceFileRequestAt({ kind: 'stat', scope, path })
    const first = await read(input, signal)
    if (first?.kind !== 'stat') throw streamDenied('无法观察此工作区路径。')
    let previous = 'version' in first ? first.version : undefined
    yield { kind: 'ready' }
    while (!signal.aborted) {
      await pollDelay(signal)
      if (signal.aborted) break
      const next = await read(input, signal)
      if (next?.kind !== 'stat') break
      const version = 'version' in next ? next.version : undefined
      if (version === previous) continue
      previous = version
      yield { kind: 'change', change: { absolutePath: next.absolutePath, ...(version === undefined ? { absent: true } : { version }) } }
    }
  }

  return { call, changes, read, setReadableTransition }
}
