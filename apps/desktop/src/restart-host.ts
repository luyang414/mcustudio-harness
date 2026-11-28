import { waitForPendingHostExits } from './host-client.js'
import { startReplacementHost } from './workspace-host.js'

/** 重启 Host 所需的最小候选接口；测试可用替身控制启动时序。 */
export interface RestartCandidate {
  start(): Promise<void>
  dispose(): Promise<void>
  readonly connected: boolean
  view?(): { snapshot?: { session: { status: string; reason?: string; error?: string } } }
}

export interface RestartHostOptions<T extends RestartCandidate> {
  readonly owner: T
  readonly create: () => T
  readonly isBusy: () => boolean
  readonly setBusy: (busy: boolean) => void
  readonly current: () => T
  readonly workspace: () => string
  readonly activeTasks: () => Promise<{ tasks: readonly unknown[]; known: boolean }>
  readonly adopt: (next: T) => void
  readonly onView: () => void
}

/**
 * 重启与工作区切换共用调用方的忙锁；新 Host 启动期间锁保持占用，
 * 写回前再核对当前 Host/工作区，避免旧项目迟到的结果覆盖新项目。
 */
export async function restartHostWithLock<T extends RestartCandidate>(options: RestartHostOptions<T>): Promise<boolean> {
  if (options.isBusy()) return false
  const ownerWorkspace = options.workspace()
  options.setBusy(true)
  try {
    await waitForPendingHostExits()
    if (options.current() !== options.owner || options.workspace() !== ownerWorkspace) return false
    if (options.owner.connected) {
      const { tasks, known } = await options.activeTasks()
      if (!known || tasks.length > 0) return false
    }
    const replacement = await startReplacementHost(options.owner, options.create())
    if (options.current() !== options.owner || options.workspace() !== ownerWorkspace) {
      await replacement.dispose()
      return false
    }
    options.adopt(replacement)
    options.onView()
    return replacement.connected
  } catch {
    return false
  } finally {
    options.setBusy(false)
  }
}
