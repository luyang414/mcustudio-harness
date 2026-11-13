/** Electron 侧的 Host 传输：utilityProcess 的 parentPort 就是私有双向通道。 */

import { createRequire } from 'node:module'
import type { HostProcessLike, HostTransport } from './host-client.js'
import type { LifecycleRecord } from './lifecycle-diagnostics.js'

const require = createRequire(import.meta.url)
const electron = require('electron') as typeof import('electron')

export interface ElectronHostOptions {
  /** 已编译的 Host 进程入口（`@agent-desktop/desktop-host/process`）。 */
  entry: string
  env: NodeJS.ProcessEnv
  diagnostic?: LifecycleRecord
}

export function createElectronHostTransport(options: ElectronHostOptions): HostTransport {
  return {
    spawn(): HostProcessLike {
      const { utilityProcess } = electron
      const child = utilityProcess.fork(options.entry, [], {
        env: options.env,
        serviceName: 'mcu-desktop-host',
        stdio: 'pipe',
      })
      const messageListeners = new Set<(message: unknown) => void>()
      const exitListeners = new Set<(code: number) => void>()
      let hostPid: number | undefined
      child.on('spawn', () => { hostPid = child.pid; options.diagnostic?.('host.spawn', { hostPid }) })

      child.on('message', (message) => {
        for (const listener of Array.from(messageListeners)) listener(message)
      })
      child.on('exit', (code) => {
        options.diagnostic?.('host.exit', { hostPid, exitCode: code })
        for (const listener of Array.from(exitListeners)) listener(code)
      })
      child.stdout?.on('data', (chunk: Buffer) => process.stderr.write(`[host] ${chunk.toString('utf8')}`))
      child.stderr?.on('data', (chunk: Buffer) => process.stderr.write(`[host] ${chunk.toString('utf8')}`))

      return {
        get pid() {
          return child.pid ?? 0
        },
        postMessage(message) {
          child.postMessage(message)
        },
        onMessage(listener) {
          messageListeners.add(listener)
          return () => messageListeners.delete(listener)
        },
        onExit(listener) {
          exitListeners.add(listener)
          return () => exitListeners.delete(listener)
        },
        kill() {
          options.diagnostic?.('host.kill', { hostPid: child.pid })
          try {
            child.kill()
          } catch {
            // 进程已退出。
          }
        },
      }
    },
  }
}
