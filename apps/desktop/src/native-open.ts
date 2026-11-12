import { existsSync, realpathSync } from 'node:fs'
import { isAbsolute, join } from 'node:path'
import { spawn } from 'node:child_process'
import type { App, Shell } from 'electron'
import { workspacePath } from '@agent-desktop/agent-host/workspace-path'

/** The renderer chooses only catalog IDs; executable paths stay in the main process. */
export class NativeOpen {
  private readonly apps = new Map<string, string | undefined>()

  constructor(private readonly app: Pick<App, 'getFileIcon'>, private readonly shell: Pick<Shell, 'openPath' | 'showItemInFolder'>) {
    this.apps.set(process.platform === 'win32' ? 'explorer' : process.platform === 'darwin' ? 'finder' : 'filemanager', undefined)
    if (process.platform === 'win32') {
      for (const [id, paths] of [
        ['vscode', [join(process.env.LOCALAPPDATA ?? '', 'Programs/Microsoft VS Code/Code.exe'), join(process.env.ProgramFiles ?? '', 'Microsoft VS Code/Code.exe')]],
        ['cursor', [join(process.env.LOCALAPPDATA ?? '', 'Programs/cursor/Cursor.exe')]],
      ] as const) {
        const path = paths.find(path => isAbsolute(path) && existsSync(path))
        if (path !== undefined) this.apps.set(id, path)
      }
    }
  }

  async catalog(root: string) {
    const icons: Record<string, string> = {}
    for (const [id, executable] of this.apps) {
      const iconPath = executable ?? (id === 'explorer' ? join(process.env.SystemRoot ?? 'C:/Windows', 'explorer.exe') : root)
      try { icons[id] = (await this.app.getFileIcon(iconPath, { size: 'small' })).toDataURL() } catch { /* Native icon is optional. */ }
    }
    return { apps: [...this.apps.keys()], icons }
  }

  applications(root: string, path: unknown) {
    if (typeof path !== 'string') throw new Error('Missing native path')
    realpathSync(workspacePath(root, path))
    return [{ id: 'default', name: '系统默认应用', default: true, icon: null }]
  }

  async open(root: string, raw: unknown) {
    if (typeof raw !== 'object' || raw === null) throw new Error('Invalid native request')
    const request = raw as Record<string, unknown>
    if (typeof request['path'] !== 'string') throw new Error('Missing native path')
    const target = realpathSync(workspacePath(root, request['path']))
    if (request['action'] !== undefined && request['action'] !== 'reveal') throw new Error('Unknown native action')
    if (request['action'] === 'reveal') { this.shell.showItemInFolder(target); return true }
    const id = request['app']
    if (id !== undefined && id !== 'default' && (typeof id !== 'string' || !this.apps.has(id))) throw new Error('Unknown native application')
    const executable = typeof id === 'string' ? this.apps.get(id) : undefined
    if (executable === undefined) {
      const error = await this.shell.openPath(target)
      if (error !== '') throw new Error(error)
    } else {
      await new Promise<void>((resolve, reject) => {
        const child = spawn(executable, [target], { detached: true, windowsHide: true, stdio: 'ignore' })
        child.once('error', reject)
        child.once('spawn', () => { child.unref(); resolve() })
      })
    }
    return true
  }
}
