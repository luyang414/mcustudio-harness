/** 开发模式信号：外部脚本改完代码后写信号文件，Main 刷新渲染层或重启 Host。 */

import { readFileSync, unwatchFile, watchFile } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'

export interface DevReloadOptions {
  /** 存放 `reload` / `host-restart` 信号文件的目录。 */
  readonly directory: string
  readonly reload: () => void
  readonly restartHost: () => Promise<boolean>
  readonly log?: (message: string) => void
}

export interface DevReloadHandle {
  stop(): void
}

const SIGNAL_POLL_MS = 250
const empty = ''

/**
 * 只由 `MCU_DSH_DEV=1` 的本地开发进程启动。信号文件在每次 Electron 启动前由
 * 开发脚本清空，因此启动时已有的内容视为基线，不会被误判成一次刷新。
 */
export function startDevReload(options: DevReloadOptions): DevReloadHandle {
  let stopped = false
  const cleanups: Array<() => void> = []
  const watchSignal = (name: string, handle: () => void): void => {
    const file = join(options.directory, name)
    let last = readSignal(file) ?? empty
    const listener = (): void => {
      if (stopped) return
      void readFile(file, 'utf8').then((text) => {
        if (stopped) return
        if (text === empty) {
          last = empty
          return
        }
        if (text === last) return
        last = text
        handle()
      }, () => undefined)
    }
    watchFile(file, { interval: SIGNAL_POLL_MS, persistent: false }, listener)
    cleanups.push(() => unwatchFile(file, listener))
  }

  watchSignal('reload', () => {
    options.reload()
    options.log?.('渲染层已刷新')
  })
  watchSignal('host-restart', () => {
    void options.restartHost().then((restarted) => {
      options.log?.(restarted ? 'Host 已重启' : 'Host 重启被跳过（有进行中的操作）')
    }, (error: unknown) => {
      options.log?.(`Host 重启失败：${error instanceof Error ? error.message : String(error)}`)
    })
  })

  return {
    stop() {
      stopped = true
      for (const cleanup of cleanups) cleanup()
    },
  }
}

function readSignal(file: string): string | undefined {
  try {
    return readFileSync(file, 'utf8')
  } catch {
    return undefined
  }
}
