/** 最小 preload：只暴露审批与快照 API，参数由主进程再次校验。 */

import { contextBridge, ipcRenderer } from 'electron'
import type { DesktopBridgeSnapshot } from './bridge.js'

export type ApprovalDecision = 'approved' | 'denied'

const api = Object.freeze({
  snapshot: (): Promise<DesktopBridgeSnapshot> => ipcRenderer.invoke('desktop:snapshot') as Promise<DesktopBridgeSnapshot>,
  decide: (id: string, decision: ApprovalDecision): Promise<boolean> =>
    ipcRenderer.invoke('desktop:decide', id, decision) as Promise<boolean>,
  mode: (): Promise<'demo' | 'workspace'> => ipcRenderer.invoke('desktop:mode') as Promise<'demo' | 'workspace'>,
  prompt: (text: string): Promise<boolean> => ipcRenderer.invoke('desktop:prompt', text) as Promise<boolean>,
  abort: (): Promise<boolean> => ipcRenderer.invoke('desktop:abort') as Promise<boolean>,
  human: (decision: 'approved' | 'rejected'): Promise<boolean> =>
    ipcRenderer.invoke('desktop:human', decision) as Promise<boolean>,
  switchMode: (mode: 'chat' | 'task'): Promise<boolean> =>
    ipcRenderer.invoke('desktop:switch-mode', mode) as Promise<boolean>,
  onUpdate: (listener: (snapshot: DesktopBridgeSnapshot) => void): (() => void) => {
    const handler = (_event: Electron.IpcRendererEvent, snapshot: DesktopBridgeSnapshot): void => listener(snapshot)
    ipcRenderer.on('desktop:update', handler)
    return () => ipcRenderer.removeListener('desktop:update', handler)
  },
})

contextBridge.exposeInMainWorld('mcuDesktop', api)
