/** Electron 主进程：单实例、最小 preload、审批 IPC；不向渲染进程暴露 Node。 */

import { writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createDesktopBridge, type DesktopBridge } from './bridge.js'
import { needsQuitConfirmation, quitPrompt } from './quit-guard.js'

const require = createRequire(import.meta.url)
const electron = require('electron') as typeof import('electron')
const { app, BrowserWindow, dialog, ipcMain } = electron
const here = dirname(fileURLToPath(import.meta.url))
let bridge: DesktopBridge = createDesktopBridge()
const smoke = process.env.MCU_DESKTOP_SMOKE === '1'
if (smoke) app.disableHardwareAcceleration()

let window: InstanceType<typeof BrowserWindow> | undefined
let unsubscribe: (() => void) | undefined
/** 退出闸口：确认过“仍有任务”后不再重复询问，避免 quit/close 递归。 */
let quitConfirmed = false
/** 清理只做一次：第二次 quit 必须等同一份 dispose 完成，不能提前放行。 */
let quitting: Promise<void> | undefined

/** 退出前任务查询：返回 true 表示可以退出。没有窗口可问时不得阻塞退出。 */
function confirmQuit(): boolean {
  const tasks = bridge.activeTasks()
  if (!needsQuitConfirmation(tasks, window !== undefined) || window === undefined) return true
  const prompt = quitPrompt(tasks)
  const choice = dialog.showMessageBoxSync(window, {
    type: 'warning',
    buttons: ['取消', '仍然退出'],
    defaultId: 0,
    cancelId: 0,
    title: '任务仍在运行',
    message: prompt.message,
    detail: prompt.detail,
  })
  return choice === 1
}

/**
 * 统一退出流程：先查任务，再等桥接真正释放（含启动中的会话）。
 * 返回 false 表示用户取消退出。
 */
async function requestQuit(): Promise<boolean> {
  if (quitting !== undefined) {
    await quitting
    return true
  }
  if (!confirmQuit()) return false
  quitConfirmed = true
  quitting = bridge.dispose()
  await quitting
  return true
}

function createWindow(): InstanceType<typeof BrowserWindow> {
  const created = new BrowserWindow({
    width: 1100,
    height: 760,
    minWidth: 860,
    minHeight: 560,
    show: false,
    backgroundColor: '#f6f7f9',
    title: 'McuStudio Harness',
    webPreferences: {
      preload: join(here, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webviewTag: false,
    },
  })

  created.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  created.webContents.on('will-navigate', (event) => event.preventDefault())
  created.once('ready-to-show', () => {
    created.show()
    // 冒烟模式：确认窗口与 preload 加载成功后自动退出，供 CI/本地验证。
    if (smoke) {
      console.log('SMOKE_READY', created.webContents.getURL())
      setTimeout(() => {
        void (async () => {
          const apiType = await created.webContents.executeJavaScript('typeof window.mcuDesktop')
          console.log('SMOKE_PRELOAD', apiType)
          const target = process.env.MCU_SMOKE_SCREENSHOT ?? join(here, '..', 'smoke.png')
          const image = await created.webContents.capturePage()
          await writeFile(target, image.toPNG())
          console.log('SMOKE_SCREENSHOT', target)
          // 走一次真实 IPC + ApprovalConsole 决策，确认 preload/主进程链路可用。
          const decided = await created.webContents.executeJavaScript("window.mcuDesktop.decide('demo-proposal-1','approved')")
          const remaining = await created.webContents.executeJavaScript('window.mcuDesktop.snapshot().then((s) => s.pending.length)')
          console.log('SMOKE_DECIDE', String(decided), String(remaining))
          // 任务 IPC 可用性：演示/无模型时应返回 false，而不是抛错或挂住。
          const prompted = await created.webContents.executeJavaScript("window.mcuDesktop.prompt('smoke task')")
          console.log('SMOKE_PROMPT', String(prompted))
          app.quit()
        })()
      }, 600)
    }
  })
  created.on('close', (event) => {
    if (quitConfirmed) return
    // 关窗即退出：先查任务，再等清理完成；取消则留在窗口里。
    event.preventDefault()
    void requestQuit().then((ok) => {
      if (ok && !created.isDestroyed()) created.destroy()
    })
  })
  created.on('closed', () => {
    unsubscribe?.()
    unsubscribe = undefined
    window = undefined
  })

  bindBridge(created)
  void created.loadFile(join(here, '..', 'renderer', 'index.html'))
  return created
}

/** 订阅当前 bridge；切换会话时先解绑旧的，避免向窗口推送已释放快照。 */
function bindBridge(target: InstanceType<typeof BrowserWindow>): void {
  unsubscribe?.()
  unsubscribe = bridge.subscribe((snapshot) => {
    if (!target.isDestroyed()) target.webContents.send('desktop:update', snapshot)
  })
}

const gotLock = app.requestSingleInstanceLock()
if (!gotLock) {
  app.quit()
} else {
  app.on('second-instance', () => {
    if (window === undefined) return
    if (window.isMinimized()) window.restore()
    window.focus()
  })

  ipcMain.handle('desktop:snapshot', () => bridge.snapshot())
  ipcMain.handle('desktop:decide', (_event, id: unknown, decision: unknown) => {
    if (typeof id !== 'string' || id.length === 0 || id.length > 256) throw new Error('invalid approval id')
    if (decision !== 'approved' && decision !== 'denied') throw new Error('invalid approval decision')
    return bridge.decide(id, decision)
  })
  ipcMain.handle('desktop:mode', () => bridge.mode)
  ipcMain.handle('desktop:prompt', (_event, text: unknown) => {
    // 用户输入直接进模型：只做长度与非空校验，不做 Shell/路径解释。
    if (typeof text !== 'string' || text.trim() === '') throw new Error('invalid prompt')
    if (text.length > 8_000) throw new Error('prompt too long')
    return bridge.prompt(text)
  })
  ipcMain.handle('desktop:abort', () => bridge.abort())
  ipcMain.handle('desktop:switch-mode', async (_event, mode: unknown) => {
    // 会话模式在装配时固定：切换等于“结束当前会话，用另一模式开新会话”。
    if (mode !== 'chat' && mode !== 'task') throw new Error('invalid session mode')
    if (bridge.activeTasks().length > 0) return false
    await bridge.dispose()
    bridge = createDesktopBridge({ ...process.env, MCU_SESSION_MODE: mode })
    if (window !== undefined) bindBridge(window)
    await bridge.start()
    return true
  })
  ipcMain.handle('desktop:human', (_event, decision: unknown) => {
    // 人工只确认 Verifier 已通过的结论；非法值在进入 Host 前就拒绝。
    if (decision !== 'approved' && decision !== 'rejected') throw new Error('invalid human decision')
    return bridge.human(decision)
  })

  app.whenReady().then(() => {
    window = createWindow()
    // 真实模式在这里装配模型 / MCP / 会话；失败只体现在快照的 session 字段里，不阻塞开窗。
    void bridge.start()
    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) window = createWindow()
    })
  })

  // 退出前任务查询：有仍在推进的 Run 时先问人，确认后才释放会话并退出。
  app.on('before-quit', (event) => {
    if (quitConfirmed) return
    // 必须等清理完成再放行：否则 Electron 会在 dispose 返回前退出，
    // 启动中的会话可能已经在发模型请求。
    event.preventDefault()
    void requestQuit().then((ok) => {
      if (ok) app.quit()
    })
  })

  app.on('window-all-closed', () => {
    app.quit()
  })
}
