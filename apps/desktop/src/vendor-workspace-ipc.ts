import type { IpcMain, IpcMainInvokeEvent, WebFrameMain } from 'electron'
import { createVendorWorkspace, vendorWorkspaceParent } from './vendor-workspace-creation.js'

interface Options {
  readonly snapshotRoot: string
  readonly preferenceRoot: string
  readonly requireFrame: (event: IpcMainInvokeEvent) => void
  readonly pickDirectory: (event: IpcMainInvokeEvent) => Promise<string | null>
  readonly assertRootAllowed: (path: string) => void
  readonly onCreated: (frame: WebFrameMain, path: string) => void
}

export function registerVendorWorkspaceIpc(ipc: Pick<IpcMain, 'handle'>, options: Options): void {
  const selected = new WeakMap<WebFrameMain, ReturnType<typeof vendorWorkspaceParent>>()
  const busy = new WeakSet<WebFrameMain>()
  const requireFrame = (event: IpcMainInvokeEvent): WebFrameMain => {
    options.requireFrame(event)
    if (event.senderFrame === null) throw new Error('应用窗口不可用')
    return event.senderFrame
  }
  ipc.handle('desktop:vendor-workspace-pick-parent', async event => {
    const frame = requireFrame(event)
    if (busy.has(frame)) throw new Error('正在处理厂商仓请求')
    busy.add(frame)
    try {
      const path = await options.pickDirectory(event)
      if (requireFrame(event) !== frame) throw new Error('目录选择窗口已变化')
      if (path === null) return null
      const parent = vendorWorkspaceParent(path)
      selected.set(frame, parent)
      return parent.path
    } finally { busy.delete(frame) }
  })
  ipc.handle('desktop:vendor-workspace-create', async (event, raw: unknown) => {
    const frame = requireFrame(event)
    if (busy.has(frame)) throw new Error('正在处理厂商仓请求')
    busy.add(frame)
    try {
      const receipt = await createVendorWorkspace(raw, {
        parent: selected.get(frame),
        snapshotRoot: options.snapshotRoot,
        preferenceRoot: options.preferenceRoot,
        assertAllowed(path) {
          if (requireFrame(event) !== frame) throw new Error('创建厂商仓的窗口已变化')
          options.assertRootAllowed(path)
        },
      })
      options.onCreated(frame, receipt.projectRoot)
      return receipt
    } finally { busy.delete(frame) }
  })
}
