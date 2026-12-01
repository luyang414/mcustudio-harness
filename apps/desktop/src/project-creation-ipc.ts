/** Main IPC 适配：只做窗口/主 frame 校验和请求形状转发，创建逻辑在服务里。 */
import type { IpcMain, IpcMainInvokeEvent } from 'electron'
import type {
  ProjectCreationPreviewResult,
  ProjectCreationReceipt,
  ProjectCreationRequest,
  ProjectCreationResult,
} from '@agent-desktop/desktop-protocol'
import type { ProjectCreationContext } from './project-creation.js'

export interface ProjectCreationHost {
  preview(input: ProjectCreationRequest, context: ProjectCreationContext): Promise<ProjectCreationPreviewResult>
  create(previewId: string, context: ProjectCreationContext): Promise<ProjectCreationResult>
  cancelPreview(previewId: string, context: Pick<ProjectCreationContext, 'windowId' | 'frameId'>): boolean
  readReceipt(projectRoot: string): Promise<ProjectCreationReceipt | null>
}

export interface ProjectCreationIpcOptions {
  readonly host: () => ProjectCreationHost | undefined
  readonly requireFrame: (event: IpcMainInvokeEvent) => void
  readonly context: (event: IpcMainInvokeEvent) => ProjectCreationContext
  readonly onCreated: (event: IpcMainInvokeEvent, receipt: ProjectCreationReceipt) => void
}

function record(value: unknown): Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) throw new Error('无效的工程创建请求')
  return value as Record<string, unknown>
}

function host(options: ProjectCreationIpcOptions): ProjectCreationHost {
  const value = options.host()
  if (value === undefined) throw new Error('工程创建服务未就绪')
  return value
}

export function registerProjectCreationIpc(ipcMain: Pick<IpcMain, 'handle'>, options: ProjectCreationIpcOptions): void {
  ipcMain.handle('desktop:project-creation-preview', async (event, raw: unknown) => {
    options.requireFrame(event)
    return host(options).preview(record(raw) as unknown as ProjectCreationRequest, options.context(event))
  })
  ipcMain.handle('desktop:project-creation-create', async (event, raw: unknown) => {
    options.requireFrame(event)
    const previewId = record(raw)['previewId']
    if (typeof previewId !== 'string' || previewId === '') throw new Error('无效的预览 ID')
    const result = await host(options).create(previewId, options.context(event))
    if (result.status === 'ok') options.onCreated(event, result.receipt)
    return result
  })
  ipcMain.handle('desktop:project-creation-cancel', (event, raw: unknown) => {
    options.requireFrame(event)
    const previewId = record(raw)['previewId']
    if (typeof previewId !== 'string' || previewId === '') throw new Error('无效的预览 ID')
    const { windowId, frameId } = options.context(event)
    return host(options).cancelPreview(previewId, { windowId, frameId })
  })
  ipcMain.handle('desktop:project-creation-receipt', async (event, raw: unknown) => {
    options.requireFrame(event)
    const projectRoot = record(raw)['projectRoot']
    if (typeof projectRoot !== 'string' || projectRoot === '') throw new Error('无效的工程路径')
    return host(options).readReceipt(projectRoot)
  })
}
