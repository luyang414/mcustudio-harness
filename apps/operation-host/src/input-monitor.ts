/**
 * 输入监测适配层：`arm(roots)` 先就绪，`seal(runToken)` 再给结束边界。
 *
 * 为什么不能只靠“构建后重扫哈希”：复核窗口里写入再改回，前后哈希相同，扫描看不
 * 出来，但变更确实发生过。所以监测必须在起始快照之前就绪，并在结束时给出可核对
 * 的边界。
 *
 * 本实现用 Windows 的 `ReadDirectoryChangesW`（Node `fs.watch` 递归）收集事件，
 * 结束时在每个根写入屏障文件并等待其事件到达，认为更早的通知已被消费。
 * 这依赖“Windows 按序报告同一目录的变更”——该假设尚未被产品级实验证明，因此
 * 屏障超时、订阅失败或事件溢出都按覆盖不完整上报，由调度器降级为「产物未确认」。
 */
import { mkdirSync, rmSync, watch, writeFileSync, type FSWatcher } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'

export interface MonitorChange {
  root: string
  relativePath: string
  kind: 'change' | 'rename'
  /** 事件到达时间，用于核对窗口边界。 */
  at: string
}

export interface ArmResult {
  ready: boolean
  roots: string[]
  errors: string[]
  /** 本轮监测器实际创建的屏障目录；快照必须排除它们，且只排除它们。 */
  barriers?: string[]
}

export interface RootMetadataChange {
  root: string
  at: string
}

export interface SealResult {
  sealedAt: string
  /** 覆盖是否完整：订阅无错误、屏障全部到达、事件未溢出。 */
  complete: boolean
  /** 监测窗口内是否出现过非归档路径的变更。 */
  changed: boolean
  changes: MonitorChange[]
  overflow: boolean
  errors: string[]
  barrierMs: number[]
  /** 无法归属路径的事件；只能指向被监测根自身的元数据变化，需在调度器复核。 */
  rootMetadataChanges: RootMetadataChange[]
  /** 便于证据阅读的数量化描述。 */
  unattributed: string[]
}

export interface InputMonitor {
  arm(roots: readonly string[]): ArmResult
  /**
   * 等待 arm 期间产生的通知送达后清空基线：窗口从随后取的起始快照开始。
   * 归档目录创建与操作系统通知延迟都发生在这一步之前，不算输入变化。
   */
  settleBaseline?(): Promise<void>
  seal(operationId: string): Promise<SealResult>
  close(): void
}

export interface MonitorOptions {
  /** 本次操作的归档目录；其中的写入由构建自己产生，不算输入变更。 */
  excludedPrefixes?: readonly string[]
  barrierTimeoutMs?: number
  maxChanges?: number
}

function normalizeForCompare(path: string): string {
  return path.replace(/\\/gu, '/').toLowerCase()
}

function isExcluded(path: string, excluded: readonly string[]): boolean {
  const normalized = normalizeForCompare(path)
  // `.mcu-desktop` 是应用生成的运行数据（归档、配置缓存），不是构建输入；
  // 归档自身的目录创建不能被算成输入变化。
  if (normalized.includes('/.mcu-desktop/') || normalized.endsWith('/.mcu-desktop')) return true
  // 排除边界必须落在路径分隔符上，避免把同前缀的兄弟路径也吞掉。
  return excluded.some((prefix) => {
    const normalizedPrefix = normalizeForCompare(prefix)
    return normalized === normalizedPrefix || normalized.startsWith(`${normalizedPrefix}/`)
  })
}

/** 真实 Windows 适配层；根被替换、订阅失败或事件溢出都让覆盖不完整。 */
export class WatchInputMonitor implements InputMonitor {
  private readonly watchers: FSWatcher[] = []
  private readonly roots: string[] = []
  private readonly excluded: string[]
  private readonly changes: MonitorChange[] = []
  private readonly errors: string[] = []
  private readonly maxChanges: number
  private readonly barrierTimeoutMs: number
  private readonly barriersSeen = new Set<string>()
  /** 屏障写在每个根自己的临时子目录里：写入不改变被比较的根目录时间戳。 */
  private readonly barrierDirs: Array<{ root: string; dir: string; name: string }> = []
  /** 无法归属路径的事件：只能指向被监测根自身的元数据变化，由调度器复核。 */
  private readonly unattributed: string[] = []
  private readonly rootMetadataChanges: RootMetadataChange[] = []
  private overflow = false
  private closed = false

  constructor(options: MonitorOptions = {}) {
    this.excluded = [...(options.excludedPrefixes ?? [])]
    this.maxChanges = options.maxChanges ?? 200
    this.barrierTimeoutMs = options.barrierTimeoutMs ?? 2_000
  }

  arm(roots: readonly string[]): ArmResult {
    const errors: string[] = []
    for (const root of roots) {
      try {
        // 屏障子目录在 arm 时创建：它的创建早于起始快照，之后的屏障写入只改自己的
        // 目录时间戳；快照会排除整棵屏障目录。
        const barrierName = `.mcu-barrier-${randomUUID().slice(0, 8)}`
        const barrierDir = join(root, barrierName)
        mkdirSync(barrierDir)
        const watcher = watch(root, { recursive: true, persistent: false }, (eventType, filename) => {
          const relativePath = filename === null ? '' : String(filename)
          const normalized = relativePath.replace(/\\/gu, '/')
          // 只把本轮监测器创建的屏障目录当成封存自己的写入；工程里恰好叫
          // `.mcu-barrier-local.mk` 之类的普通输入仍按变更处理。根目录重叠时，
          // 事件里的相对路径可能带工程前缀，所以按绝对路径判断是否在屏障目录内。
          const absolute = normalizeForCompare(join(root, relativePath))
          if (this.barrierDirs.some(entry => absolute === normalizeForCompare(entry.dir)
            || absolute.startsWith(`${normalizeForCompare(entry.dir)}/`))) {
            this.barriersSeen.add(`${root}|${normalized}`)
            return
          }
          // Windows 只在被监测目录自身变化时给出空文件名；它不指向某个输入文件的
          // 内容变化，但也不能静默忽略：记下来交给调度器按根身份与结束快照复核。
          if (relativePath === '') {
            this.unattributed.push(`${eventType}:<unattributed>`)
            this.rootMetadataChanges.push({ root, at: new Date().toISOString() })
            return
          }
          if (isExcluded(join(root, relativePath), this.excluded)) return
          if (this.changes.length >= this.maxChanges) {
            this.overflow = true
            return
          }
          this.changes.push({ root, relativePath, kind: eventType === 'rename' ? 'rename' : 'change', at: new Date().toISOString() })
        })
        watcher.on('error', error => {
          this.errors.push(error instanceof Error ? error.message : 'input watcher failed')
        })
        this.watchers.push(watcher)
        this.roots.push(root)
        this.barrierDirs.push({ root, dir: barrierDir, name: barrierName })
      } catch (error) {
        errors.push(error instanceof Error ? error.message : `cannot watch ${root}`)
      }
    }
    if (errors.length > 0) this.errors.push(...errors)
    return {
      ready: errors.length === 0 && this.watchers.length === roots.length,
      roots: [...this.roots],
      errors: [...this.errors],
      barriers: this.barrierDirs.map(entry => entry.dir),
    }
  }

  async settleBaseline(): Promise<void> {
    await new Promise(resolve => setTimeout(resolve, 150))
    this.changes.length = 0
    this.unattributed.length = 0
    this.rootMetadataChanges.length = 0
  }

  async seal(operationId: string): Promise<SealResult> {
    const token = randomUUID()
    const barrierMs: number[] = []
    // 屏障文件写进每个被监测根的屏障子目录：只有该根更早的通知都已送达，这里的事件才会到。
    for (const [index, root] of this.roots.entries()) {
      const barrier = this.barrierDirs.find(entry => entry.root === root)
      if (barrier === undefined) {
        barrierMs.push(Number.NaN)
        continue
      }
      const name = `${operationId.slice(-12)}-${token.slice(0, 8)}-${index}`
      const relativePath = `${barrier.name}/${name}`
      const path = join(barrier.dir, name)
      const started = Date.now()
      const deadline = started + this.barrierTimeoutMs
      let seen = false
      try {
        writeFileSync(path, token, { encoding: 'utf8', flush: true })
        while (!seen && Date.now() < deadline) {
          seen = this.barriersSeen.has(`${root}|${relativePath}`)
          if (!seen) await new Promise(resolve => setTimeout(resolve, 10))
        }
      } catch {
        // 根不可写就只能报覆盖不完整，不能把“写不进去”当成“没有变更”。
      } finally {
        try {
          rmSync(path, { force: true })
        } catch {
          // 清理失败不影响结束证据。
        }
      }
      barrierMs.push(seen ? Date.now() - started : Number.NaN)
    }
    const barrierFailed = barrierMs.some(value => !Number.isFinite(value))
    if (barrierFailed) this.errors.push('input monitor barrier did not arrive before the deadline')
    return {
      sealedAt: new Date().toISOString(),
      // 无法归属的事件也算覆盖不完整：不能证明它来自被排除的归档目录。
      // 订阅、屏障与溢出决定能否给出结束边界；无路径事件由调度器按根身份与结束快照复核。
      complete: !barrierFailed && this.errors.length === 0 && !this.overflow,
      changed: this.changes.length > 0,
      changes: [...this.changes],
      overflow: this.overflow,
      errors: [...this.errors],
      barrierMs,
      unattributed: [...this.unattributed],
      rootMetadataChanges: [...this.rootMetadataChanges],
    }
  }

  close(): void {
    if (this.closed) return
    this.closed = true
    for (const watcher of this.watchers.splice(0)) {
      try {
        watcher.close()
      } catch {
        // 已经关闭的订阅不再影响结束证据。
      }
    }
    for (const barrier of this.barrierDirs.splice(0)) {
      try {
        rmSync(barrier.dir, { recursive: true, force: true })
      } catch {
        // 屏障目录清理失败不影响已经落定的结果。
      }
    }
    this.roots.length = 0
  }
}

/** 只报告“没有监测”的空实现：监测不可用时不得伪造覆盖完整。 */
export class UnavailableInputMonitor implements InputMonitor {
  arm(roots: readonly string[]): ArmResult {
    return { ready: false, roots: [...roots], errors: ['input monitoring is unavailable on this platform'] }
  }

  async seal(): Promise<SealResult> {
    return {
      sealedAt: new Date().toISOString(),
      complete: false,
      changed: false,
      changes: [],
      overflow: false,
      errors: ['input monitoring is unavailable'],
      barrierMs: [],
      unattributed: [],
      rootMetadataChanges: [],
    }
  }

  close(): void {}
}

export type MonitorFactory = (options: { excludedPrefixes: readonly string[] }) => InputMonitor

export function defaultMonitorFactory(options: { excludedPrefixes: readonly string[] }): InputMonitor {
  if (process.platform === 'win32' || process.platform === 'darwin') return new WatchInputMonitor(options)
  // Linux 的递归 watch 需要额外适配；不在本切片假装可用。
  return new UnavailableInputMonitor()
}
