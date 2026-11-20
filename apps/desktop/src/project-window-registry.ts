import { realpathSync } from 'node:fs'
import { resolve, sep } from 'node:path'

export type ShellWindowKind = 'project' | 'home'

export interface ShellWindowRecord {
  readonly id: string
  readonly kind: ShellWindowKind
  readonly projectKey?: string
}

export interface ProjectRecord {
  readonly key: string
  readonly root: string
  /** 窗口开放时存在；关闭窗口只清这里，工程本身仍算「已知工程」。 */
  windowId: string | undefined
}

export interface OpenProjectResult {
  readonly projectKey: string
  readonly windowId: string
  /** true 表示命中了已登记的窗口，调用方只需要聚焦，不再新建。 */
  readonly focused: boolean
}

/**
 * 工程根的规范键：解析为绝对真实路径后按 Windows 大小写不敏感折叠。
 * 目录联接与短路径会在 realpath 这一步归一到同一键，避免同一工程开两个窗口。
 */
export function canonicalProjectKey(root: string): string {
  const absolute = resolve(root)
  let real = absolute
  try {
    const value = realpathSync.native(absolute)
    real = value.startsWith('\\\\?\\') ? value.slice(4) : value
  } catch {
    // 路径尚不存在时退回绝对路径；登记按字符串比较，不做进一步推断。
  }
  const trimmed = real.endsWith(sep) ? real.slice(0, -1) : real
  return trimmed.toLowerCase()
}

/**
 * 窗口登记表。只做纯记账，不创建窗口、不发事件：
 * - 工程窗按规范工程键去重，重复打开返回原窗口；
 * - 首页单独登记，不占工程窗口名额；
 * - 关闭窗口只移除 `windowId ↔ 窗口` 映射，工程记录保留，供退出时枚举已关窗的构建。
 */
export class ProjectWindowRegistry {
  private readonly windows = new Map<string, ShellWindowRecord>()
  private readonly projects = new Map<string, ProjectRecord>()
  private home: string | undefined

  /** 登记工程窗口；同一工程已有窗口时返回原窗口。 */
  openProject(projectRoot: string, windowId: string): OpenProjectResult {
    const projectKey = canonicalProjectKey(projectRoot)
    const existing = this.projects.get(projectKey)
    if (existing?.windowId !== undefined && this.windows.has(existing.windowId)) {
      return { projectKey, windowId: existing.windowId, focused: true }
    }
    this.projects.set(projectKey, { key: projectKey, root: resolve(projectRoot), windowId })
    this.windows.set(windowId, { id: windowId, kind: 'project', projectKey })
    return { projectKey, windowId, focused: false }
  }

  /** 登记首页窗口；已有首页时返回原窗口。 */
  openHome(windowId: string): { windowId: string; focused: boolean } {
    if (this.home !== undefined && this.windows.has(this.home)) return { windowId: this.home, focused: true }
    this.home = windowId
    this.windows.set(windowId, { id: windowId, kind: 'home' })
    return { windowId, focused: false }
  }

  /**
   * 把已有窗口改挂到另一个工程（切换工作区后同步归属）。
   * 目标工程已有其他窗口时返回那个窗口并标记 focused，不改动本窗口的归属。
   */
  reassignProject(windowId: string, projectRoot: string): OpenProjectResult {
    const projectKey = canonicalProjectKey(projectRoot)
    const existing = this.projects.get(projectKey)
    if (existing?.windowId !== undefined && existing.windowId !== windowId && this.windows.has(existing.windowId)) {
      return { projectKey, windowId: existing.windowId, focused: true }
    }
    const record = this.windows.get(windowId)
    if (record?.kind === 'project' && record.projectKey !== undefined) {
      const previous = this.projects.get(record.projectKey)
      if (previous?.windowId === windowId) {
        this.projects.set(record.projectKey, { key: previous.key, root: previous.root, windowId: undefined })
      }
    }
    if (record?.kind === 'home' && this.home === windowId) this.home = undefined
    this.projects.set(projectKey, { key: projectKey, root: resolve(projectRoot), windowId })
    this.windows.set(windowId, { id: windowId, kind: 'project', projectKey })
    return { projectKey, windowId, focused: false }
  }

  /** 窗口销毁后只移除映射与工程上的 windowId；工程记录保留。 */
  detach(windowId: string): ShellWindowRecord | undefined {
    const record = this.windows.get(windowId)
    if (record === undefined) return undefined
    this.windows.delete(windowId)
    if (record.kind === 'home') {
      if (this.home === windowId) this.home = undefined
      return record
    }
    if (record.projectKey !== undefined) {
      const project = this.projects.get(record.projectKey)
      if (project !== undefined && project.windowId === windowId) {
        this.projects.set(record.projectKey, { key: project.key, root: project.root, windowId: undefined })
      }
    }
    return record
  }

  window(windowId: string): ShellWindowRecord | undefined {
    return this.windows.get(windowId)
  }

  /** 窗口当前显示的工程根；首页或未知窗口返回 undefined。 */
  projectRootForWindow(windowId: string): string | undefined {
    const record = this.windows.get(windowId)
    if (record?.projectKey === undefined) return undefined
    return this.projects.get(record.projectKey)?.root
  }

  windowForProject(projectRoot: string): string | undefined {
    return this.projects.get(canonicalProjectKey(projectRoot))?.windowId
  }

  /** 已登记的工程根，含已关窗的工程；退出枚举用这个清单。 */
  knownProjects(): { key: string; root: string; windowId: string | undefined }[] {
    return [...this.projects.values()].map(project => ({ key: project.key, root: project.root, windowId: project.windowId }))
  }

  knownProjectRoots(): string[] {
    return [...this.projects.values()].map(project => project.root)
  }

  projectWindowCount(): number {
    let count = 0
    for (const record of this.windows.values()) if (record.kind === 'project') count += 1
    return count
  }

  projectWindowIds(): string[] {
    return [...this.windows.values()].filter(record => record.kind === 'project').map(record => record.id)
  }

  hasProjectWindow(windowId: string): boolean {
    return this.windows.get(windowId)?.kind === 'project'
  }

  homeWindowId(): string | undefined {
    return this.home
  }

  isHomeWindow(windowId: string): boolean {
    return this.windows.get(windowId)?.kind === 'home'
  }

  /** 发送方所属的登记窗口；未登记的窗口一律不信任。 */
  windowForSender(windowId: string): ShellWindowRecord | undefined {
    return this.windows.get(windowId)
  }

  clear(): void {
    this.windows.clear()
    this.projects.clear()
    this.home = undefined
  }
}
