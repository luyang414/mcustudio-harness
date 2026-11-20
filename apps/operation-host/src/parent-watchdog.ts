/**
 * 父进程存活看护：Electron 主进程被强杀时不会执行退出清理，utilityProcess 会继续
 * 持有构建 Job 的句柄。句柄不关，Job 的 kill-on-close 就不会触发，执行子进程会残留。
 *
 * 所以操作 Host 必须自己发现父进程消失，先停执行链再退出。这里只做“发现”，
 * 停机动作由调用方决定；`process.ppid` 在父进程退出后仍然保留原 PID，因此按存在性探测。
 */
export interface ParentWatchdogOptions {
  /** 默认取 `process.ppid`；测试可注入。 */
  parentPid?: number
  intervalMs?: number
  /** 默认用信号 0 探测进程是否存在；权限不足按“仍存在”处理。 */
  alive?: (pid: number) => boolean
  onGone(): void
}

export interface ParentWatchdog {
  stop(): void
}

function defaultAlive(pid: number): boolean {
  if (pid <= 0) return false
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    // 无法查询不等于已经退出：只有明确的“不存在”才触发停机。
    return (error as NodeJS.ErrnoException).code !== 'ESRCH'
  }
}

export function watchParentProcess(options: ParentWatchdogOptions): ParentWatchdog {
  const parentPid = options.parentPid ?? process.ppid
  const alive = options.alive ?? defaultAlive
  let stopped = false
  const timer = setInterval(() => {
    if (stopped) return
    let present: boolean
    try {
      present = alive(parentPid)
    } catch {
      // 探测本身失败时按“仍存在”处理：不能因为查不到就停掉正在执行的构建。
      present = true
    }
    if (present) return
    stopped = true
    clearInterval(timer)
    options.onGone()
  }, options.intervalMs ?? 1_000)
  timer.unref?.()
  return {
    stop(): void {
      if (stopped) return
      stopped = true
      clearInterval(timer)
    },
  }
}
