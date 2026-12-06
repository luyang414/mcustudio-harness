import { inspectPresentedFile, matchesCodingContext, presentedPathAt, type PresentedFileStatus } from '@mcustudio/desktop-protocol'
import { liveView } from './binding'
import type { LocalDshBridge } from './transport'

const unavailable = { status: 'unavailable' } as const

export function createPresentedFileAccess(api: Pick<LocalDshBridge, 'getView' | 'workspaceFile'>) {
  return async (sessionId: string, path: string, signal?: AbortSignal, openFile?: (path: string) => void): Promise<PresentedFileStatus> => {
    try {
      const read = api.workspaceFile
      if (signal?.aborted || read === undefined) return unavailable
      const relative = presentedPathAt(path, 'path')
      const start = liveView(await api.getView())
      if (start?.sessionId !== sessionId || signal?.aborted) return unavailable
      const { workspaceId, sessionId: localSessionId } = start.context
      const result = await inspectPresentedFile(relative, request => signal?.aborted ? Promise.resolve(undefined) : read({ ...request,
        scope: { workspaceId, sessionId: localSessionId },
      }))
      const end = liveView(await api.getView())
      if (end === undefined || signal?.aborted || !matchesCodingContext(end.context.hostInstanceId, end.context, start.context)) return unavailable
      if (result.status === 'ready') openFile?.(result.absolutePath)
      return result
    } catch { return unavailable }
  }
}

export async function accessPresentedFile(sessionId: string, path: string, signal: AbortSignal, openFile?: (path: string) => void): Promise<PresentedFileStatus> {
  const access = (globalThis as { __DSH_PRESENTED_FILE__?: ReturnType<typeof createPresentedFileAccess> }).__DSH_PRESENTED_FILE__
  return access === undefined ? unavailable : access(sessionId, path, signal, openFile)
}
