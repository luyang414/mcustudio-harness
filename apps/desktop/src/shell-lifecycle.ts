import type { ProjectWindowRegistry } from './project-window-registry.js'

export type ShellEventKind =
  | 'project.opened'
  | 'project.focused'
  | 'project.moved'
  | 'window.close.requested'
  | 'window.close.confirm'
  | 'window.close.kept'
  | 'window.close.allowed'
  | 'window.close.stop.start'
  | 'window.close.stop.done'
  | 'window.close.stop.failed'
  | 'home.ensure.start'
  | 'home.ensure.ok'
  | 'home.ensure.failed'
  | 'windows.all-closed'
  | 'quit.request'
  | 'quit.coalesced'
  | 'quit.enumerate'
  | 'quit.confirm'
  | 'quit.return'
  | 'quit.stop.start'
  | 'quit.stop.done'
  | 'quit.release.check'
  | 'quit.allowed'
  | 'quit.blocked'

export interface ShellEvent {
  readonly seq: number
  readonly at: string
  readonly kind: ShellEventKind
  readonly detail?: Record<string, unknown>
}

export interface PendingAgentTurn {
  readonly hostInstanceId: string
  readonly workspaceId: string
  readonly sessionId: string
  readonly turnId: string
}

/** 退出时需要处置的一项未完成操作；projectRoot 在窗口已关闭时仍然保留。 */
export interface PendingOperation {
  readonly operationId: string
  readonly projectRoot: string
  readonly phase: string
  /** build 由操作 Host 记录；agent / approval 来自 Coding Host。 */
  readonly kind?: 'build' | 'agent' | 'approval'
  readonly turn?: PendingAgentTurn
  /** false 表示已有释放证据的历史记录：可以显示，但不拦退出。 */
  readonly blocking?: boolean
}

export interface PendingSnapshot {
  /** false 表示无法枚举（Host 失联、查询失败），不能当成清单为空。 */
  readonly known: boolean
  readonly items: readonly PendingOperation[]
}

export interface ReleaseEvidence {
  readonly known: boolean
  readonly jobsActive: number
  readonly hostRunning: boolean
  readonly unresolved: readonly string[]
}

export type QuitChoice = 'return' | 'stop'

/**
 * 关窗决定：
 * - keep：保留窗口（返回处理 / 等待结束 / 用户取消）；
 * - close：不停止任何操作，直接关窗（后台任务继续）；
 * - stop：先取消或停止该工程的操作、核实释放，再关窗。
 */
export type ProjectCloseDecision = 'keep' | 'close' | 'stop'

export interface DiagnosticInput {
  readonly title: string
  readonly message: string
  readonly detail?: string
}

export interface ShellLifecycleDeps {
  readonly windows: ProjectWindowRegistry
  /** 打开或聚焦唯一首页；返回 false 表示打不开。 */
  ensureHome(): Promise<boolean>
  /** 关闭工程窗前的用户确认；只在实际有待处置项或清单未知时调用。 */
  confirmProjectWindowClose(input: { projectRoot: string; pending: PendingSnapshot }): Promise<ProjectCloseDecision>
  /** 只枚举该工程的未完成项（关窗用）。 */
  listProjectPending(projectRoot: string): Promise<PendingSnapshot>
  /** 枚举本机全部未完成项（退出用，不按当前工程过滤）。 */
  listAllPending(): Promise<PendingSnapshot>
  /** 只停止该工程确认过的操作；其他工程与全局客户端保持运行。 */
  stopProjectOperations(items: readonly PendingOperation[]): Promise<void>
  /** 停止全应用操作；只用于显式退出。 */
  stopOperations(items: readonly PendingOperation[]): Promise<void>
  /** 工程关闭只读该工程的释放结果。 */
  projectReleaseEvidence(projectRoot: string, items: readonly PendingOperation[]): Promise<ReleaseEvidence>
  /** 从持久化记录和宿主停机结果核对应用是否可退出。 */
  exitReleaseEvidence(items: readonly PendingOperation[]): Promise<ReleaseEvidence>
  confirmQuit(input: { known: boolean; items: readonly PendingOperation[] }): Promise<QuitChoice>
  reviewQuitRelease?(snapshot: PendingSnapshot): Promise<boolean>
  closeWindow(windowId: string): void
  focusWindow(windowId: string): void
  /** 进入退出流程后停止接收新操作，用于复查前的派发关口。 */
  beginShutdown?(): void
  /** 返回等待时恢复接收与派发；只撤销本生命周期关掉的闸口。 */
  endShutdown?(): void
  showDiagnostic?(input: DiagnosticInput): Promise<void>
  /** 唯一放行实际退出的位置。 */
  allowQuit(): void
  emit?(event: ShellEvent): void
  now?(): Date
}

export type CloseOutcome = 'closed' | 'kept'

/** 只有 blocking !== false 的项才拦关窗与退出；带释放证据的历史记录不拦。 */
export function blockingItems(snapshot: PendingSnapshot): PendingOperation[] {
  return snapshot.items.filter(item => item.blocking !== false)
}

/**
 * 桌面壳生命周期：工程窗关闭、首页承接、显式退出。
 * 只做决策与顺序，窗口、对话框、Host 和 Job 都由注入的依赖执行，便于单测与受控运行。
 */
export class ShellLifecycle {
  private seq = 0
  private quit: Promise<boolean> | undefined
  private allowed = false
  private gated = false

  constructor(private readonly deps: ShellLifecycleDeps) {}

  get exiting(): boolean {
    return this.allowed
  }

  emit(kind: ShellEventKind, detail?: Record<string, unknown>): void {
    const at = (this.deps.now?.() ?? new Date()).toISOString()
    this.deps.emit?.({ seq: (this.seq += 1), at, kind, ...(detail === undefined ? {} : { detail }) })
  }

  /** 打开工程窗口：同一工程已有窗口时只聚焦，不新建。 */
  openProjectWindow(projectRoot: string, windowId: string): { windowId: string; focused: boolean; projectKey: string } {
    const result = this.deps.windows.openProject(projectRoot, windowId)
    if (result.focused) {
      if (result.windowId !== windowId) this.deps.focusWindow(result.windowId)
      this.emit('project.focused', { projectKey: result.projectKey, windowId: result.windowId, requested: windowId })
    } else {
      this.emit('project.opened', { projectKey: result.projectKey, windowId: result.windowId })
    }
    return result
  }

  /** 窗口切换到另一个工程：更新登记归属；目标工程已有窗口时聚焦那个窗口。 */
  moveWindowToProject(windowId: string, projectRoot: string): { projectKey: string; windowId: string; focused: boolean } {
    const result = this.deps.windows.reassignProject(windowId, projectRoot)
    if (result.focused) {
      this.deps.focusWindow(result.windowId)
      this.emit('project.focused', { projectKey: result.projectKey, windowId: result.windowId, requested: windowId, reason: 'workspace-switch' })
      return result
    }
    this.emit('project.moved', { projectKey: result.projectKey, windowId: result.windowId })
    return result
  }

  /**
   * 关闭工程窗口：
   * 1. 先看**这个工程**的活动——每个工程窗都要判断，不只是最后一个；
   * 2. 有待处置项或清单未知时让用户选择；
   * 3. 选「取消并停止」只停该工程确认过的项，其他工程与全局客户端不动；
   * 4. 只有最后一个工程窗才先打开首页再关。
   */
  async closeProjectWindow(windowId: string, projectRoot: string): Promise<CloseOutcome> {
    this.emit('window.close.requested', { windowId, kind: 'project' })
    if (!this.deps.windows.hasProjectWindow(windowId)) {
      this.deps.closeWindow(windowId)
      this.emit('window.close.allowed', { windowId, home: false, reason: 'unknown-window' })
      return 'closed'
    }

    const pending = await this.deps.listProjectPending(projectRoot)
    const blocking = blockingItems(pending)
    let stopRequested = false
    if (!pending.known || blocking.length > 0) {
      const decision = await this.deps.confirmProjectWindowClose({ projectRoot, pending })
      this.emit('window.close.confirm', { windowId, decision, known: pending.known, count: blocking.length })
      if (decision === 'keep') {
        this.emit('window.close.kept', { windowId, reason: 'declined' })
        return 'kept'
      }
      stopRequested = decision === 'stop'
    }

    if (stopRequested) {
      this.emit('window.close.stop.start', { windowId, count: blocking.length })
      try {
        await this.deps.stopProjectOperations(blocking)
        const evidence = await this.deps.projectReleaseEvidence(projectRoot, blocking)
        this.emit('window.close.stop.done', { windowId, jobsActive: evidence.jobsActive, hostRunning: evidence.hostRunning })
        if (!evidence.known || evidence.jobsActive !== 0 || evidence.unresolved.length > 0) {
          this.emit('window.close.kept', { windowId, reason: 'release-unconfirmed' })
          await this.deps.showDiagnostic?.({
            title: '操作尚未确认停止',
            message: '已保留工程窗口与核对入口。',
            detail: evidence.known ? evidence.unresolved.join('、') : '无法核对本工程的最新操作状态。',
          })
          return 'kept'
        }
      } catch (error) {
        this.emit('window.close.stop.failed', { windowId, message: error instanceof Error ? error.message : String(error) })
        await this.deps.showDiagnostic?.({
          title: '停止操作时失败',
          message: '已保留工程窗口，请重试。',
          detail: error instanceof Error ? error.message : String(error),
        })
        return 'kept'
      }
    }

    if (this.deps.windows.projectWindowCount() > 1) {
      this.deps.windows.detach(windowId)
      this.deps.closeWindow(windowId)
      this.emit('window.close.allowed', { windowId, home: false, reason: 'other-project-window' })
      return 'closed'
    }

    this.emit('home.ensure.start', { windowId, reason: 'last-project-window' })
    if (!(await this.deps.ensureHome())) {
      this.emit('home.ensure.failed', { windowId })
      await this.deps.showDiagnostic?.({
        title: '任务主页未能打开',
        message: '已保留当前工程窗口，后台任务继续运行。',
        detail: '应用主页创建失败，请重试关闭；若持续失败，请查看诊断日志。',
      })
      this.emit('window.close.kept', { windowId, reason: 'home-unavailable' })
      return 'kept'
    }
    this.emit('home.ensure.ok', { windowId })

    this.deps.windows.detach(windowId)
    this.deps.closeWindow(windowId)
    this.emit('window.close.allowed', { windowId, home: true, reason: 'last-project-window' })
    return 'closed'
  }

  /** 首页关闭：还有工程窗口就只关首页；否则按显式退出规则处理。 */
  async closeHomeWindow(windowId: string): Promise<CloseOutcome> {
    this.emit('window.close.requested', { windowId, kind: 'home' })
    if (this.deps.windows.projectWindowCount() > 0) {
      this.deps.windows.detach(windowId)
      this.deps.closeWindow(windowId)
      this.emit('window.close.allowed', { windowId, home: false, reason: 'project-windows-open' })
      return 'closed'
    }
    if (await this.requestQuit()) {
      this.deps.windows.detach(windowId)
      this.deps.closeWindow(windowId)
      this.emit('window.close.allowed', { windowId, home: false, reason: 'quit-allowed' })
      return 'closed'
    }
    this.emit('window.close.kept', { windowId, reason: 'quit-blocked' })
    return 'kept'
  }

  /** 显式退出；重复请求合并为同一次处置，只放行一次实际退出。 */
  async requestQuit(): Promise<boolean> {
    if (this.allowed) {
      this.emit('quit.allowed', { reason: 'already-allowed' })
      return true
    }
    if (this.quit !== undefined) {
      this.emit('quit.coalesced')
      return this.quit
    }
    const run = this.runQuit()
    this.quit = run
    try {
      return await run
    } finally {
      if (this.quit === run) this.quit = undefined
    }
  }

  /** 所有窗口已关闭：未放行退出时恢复首页并保留诊断，不无条件退出。 */
  async windowsAllClosed(): Promise<void> {
    this.emit('windows.all-closed')
    if (this.allowed) return
    this.emit('home.ensure.start', { reason: 'no-window' })
    if (await this.deps.ensureHome()) {
      this.emit('home.ensure.ok', { reason: 'no-window' })
      return
    }
    this.emit('home.ensure.failed', { reason: 'no-window' })
    await this.deps.showDiagnostic?.({
      title: '没有可用窗口',
      message: '应用仍在运行，但任务主页未能打开。',
      detail: '已保留诊断信息。请重启应用；重启只恢复中断记录，不自动重跑操作。',
    })
  }

  private gate(): void {
    if (this.gated) return
    this.gated = true
    this.deps.beginShutdown?.()
  }

  private ungate(): void {
    if (!this.gated) return
    this.gated = false
    this.deps.endShutdown?.()
  }

  private async runQuit(): Promise<boolean> {
    this.emit('quit.request')
    let snapshot = await this.deps.listAllPending()
    let blocking = blockingItems(snapshot)
    this.emit('quit.enumerate', { phase: 'initial', known: snapshot.known, count: blocking.length, total: snapshot.items.length })
    if ((snapshot.known && blocking.length === 0) || this.deps.reviewQuitRelease !== undefined) {
      // 同一道派发关口：先停止接收新操作，再复查一次，避免刚好又提交一项。
      this.gate()
      snapshot = await this.deps.listAllPending()
      blocking = blockingItems(snapshot)
      this.emit('quit.enumerate', { phase: 'recheck', known: snapshot.known, count: blocking.length, total: snapshot.items.length })
    }

    let choice: QuitChoice = 'stop'
    const needsReview = !snapshot.known || blocking.length > 0
    if (needsReview) {
      choice = await this.deps.confirmQuit({ known: snapshot.known, items: snapshot.items })
      this.emit('quit.confirm', { choice, known: snapshot.known, count: blocking.length, total: snapshot.items.length })
      if (choice !== 'stop') {
        // 返回等待：不停止、不释放、不退出，并恢复刚关掉的派发关口。
        this.ungate()
        this.emit('quit.return', { count: blocking.length })
        return false
      }
    }

    this.gate()
    this.emit('quit.stop.start', { count: blocking.length })
    try {
      await this.deps.stopOperations(blocking)
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      this.emit('quit.blocked', { reason: 'stop-failed', message })
      await this.deps.showDiagnostic?.({
        title: '停止操作时失败',
        message: '应用保持打开，已保留诊断与核对入口。',
        detail: message,
      })
      this.ungate()
      return false
    }
    this.emit('quit.stop.done')

    let evidence: ReleaseEvidence
    try {
      if (needsReview && this.deps.reviewQuitRelease !== undefined && !(await this.deps.reviewQuitRelease(snapshot))) {
        this.ungate()
        this.emit('quit.return', { count: blocking.length })
        return false
      }
      evidence = await this.deps.exitReleaseEvidence(blocking)
    } catch (error) {
      this.emit('quit.blocked', { reason: 'release-check-failed' })
      this.ungate()
      await this.deps.showDiagnostic?.({
        title: '无法核对操作释放状态',
        message: '应用保持打开，请检查后重试。',
        detail: error instanceof Error ? error.message : String(error),
      })
      return false
    }
    this.emit('quit.release.check', {
      known: evidence.known,
      jobsActive: evidence.jobsActive,
      hostRunning: evidence.hostRunning,
      unresolved: [...evidence.unresolved],
    })
    if (evidence.known && evidence.jobsActive === 0 && !evidence.hostRunning && evidence.unresolved.length === 0) {
      this.allowed = true
      this.emit('quit.allowed')
      this.deps.allowQuit()
      return true
    }

    this.emit('quit.blocked', {
      reason: 'release-unconfirmed',
      jobsActive: evidence.jobsActive,
      hostRunning: evidence.hostRunning,
      unresolved: [...evidence.unresolved],
    })
    await this.deps.showDiagnostic?.({
      title: '仍有操作未确认退出',
      message: '应用保持打开，已保留核对入口。',
      detail: [
        !evidence.known ? '无法核对最新的操作状态' : undefined,
        evidence.unresolved.length > 0 ? `未释放：${evidence.unresolved.join('、')}` : undefined,
        evidence.jobsActive > 0 ? `仍在运行的 Job 进程：${evidence.jobsActive}` : undefined,
        evidence.hostRunning ? '操作记录 Host 仍在运行' : undefined,
      ].filter((line): line is string => line !== undefined).join('\n'),
    })
    this.ungate()
    return false
  }
}
