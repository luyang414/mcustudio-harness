import { existsSync, readdirSync, realpathSync, statSync } from 'node:fs'
import { dirname, isAbsolute, join } from 'node:path'
import { execFileSync, spawn } from 'node:child_process'
import type { App, Shell } from 'electron'
import { workspacePath } from '@agent-desktop/agent-host/workspace-path'

/** IDE ids that must open a project file rather than the bare folder. */
const PROJECT_FILES: Readonly<Record<string, readonly string[]>> = {
  keil: ['.uvprojx', '.uvproj'],
  iar: ['.eww', '.ewp'],
}
const PROJECT_SCAN_DEPTH = 4
const SKIPPED_SCAN_DIRS = /^(?:node_modules|\.git|\.svn|objects|listings)$/iu

export interface NativeOpenOptions {
  /** Platform override for tests; defaults to `process.platform`. */
  readonly platform?: NodeJS.Platform
  /** Environment used to derive default Windows install locations. */
  readonly env?: NodeJS.ProcessEnv
  /** Explicit executable candidates per app id (tests / custom installs). */
  readonly candidates?: Readonly<Record<string, readonly string[]>>
  /** Spawn seam for tests; defaults to detached `spawn(executable, args)`. */
  readonly launch?: (executable: string, args: readonly string[]) => Promise<void>
}

function safeEntries(directory: string) {
  try {
    return readdirSync(directory, { withFileTypes: true })
  } catch {
    return []
  }
}

/** First file (breadth-first, bounded depth) whose name ends with one of `extensions`, in priority order. */
export function findProjectFile(root: string, extensions: readonly string[]): string | undefined {
  for (const extension of extensions) {
    let level = [root]
    for (let depth = 0; depth < PROJECT_SCAN_DEPTH && level.length > 0; depth += 1) {
      const next: string[] = []
      for (const directory of level) {
        for (const entry of safeEntries(directory)) {
          if (entry.isFile() && entry.name.toLowerCase().endsWith(extension)) return join(directory, entry.name)
          if (entry.isDirectory() && !SKIPPED_SCAN_DIRS.test(entry.name)) next.push(join(directory, entry.name))
        }
      }
      level = next
    }
  }
  return undefined
}

/** Read a registry key through reg.exe; missing keys simply yield an empty string. */
function queryRegistry(key: string, env: NodeJS.ProcessEnv): string {
  const reg = join(env.SystemRoot ?? 'C:/Windows', 'System32', 'reg.exe')
  try {
    return execFileSync(reg, ['query', key, '/s'], { encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] })
  } catch {
    return ''
  }
}

/** IAR records its install root under IAR Systems keys even for custom drives; prefer those over Program Files. */
function registryIarCandidates(env: NodeJS.ProcessEnv): string[] {
  const keys = [
    'HKLM\\SOFTWARE\\IAR Systems\\Embedded Workbench\\5.0\\EWARM',
    'HKLM\\SOFTWARE\\WOW6432Node\\IAR Systems\\Embedded Workbench\\5.0\\EWARM',
    'HKLM\\SOFTWARE\\IAR Systems\\Embedded Workbench\\5.0\\Locations',
    'HKLM\\SOFTWARE\\WOW6432Node\\IAR Systems\\Embedded Workbench\\5.0\\Locations',
    'HKLM\\SOFTWARE\\WOW6432Node\\IAR Systems\\IAR Embedded Workbench for Arm',
    'HKLM\\SOFTWARE\\IAR Systems\\IAR Embedded Workbench for Arm',
    'HKCU\\SOFTWARE\\IAR Systems\\Embedded Workbench\\5.0\\Locations',
  ]
  const roots = new Set<string>()
  for (const key of keys) {
    for (const match of queryRegistry(key, env).matchAll(/(?:InstallPath|LastInstallPath)\s+REG_SZ\s+(.+?)\s*$/gmu)) {
      roots.add(match[1]!.trim())
    }
  }
  return [...roots].map(root => join(root, 'common', 'bin', 'IarIdePm.exe'))
}

/** Keil stores the MDK install under a Products\MDK Path value; UV4 sits beside ARM for default installs. */
function registryKeilCandidates(env: NodeJS.ProcessEnv): string[] {
  const roots = new Set<string>()
  for (const key of ['HKLM\\SOFTWARE\\WOW6432Node\\Keil\\Products\\MDK', 'HKLM\\SOFTWARE\\Keil\\Products\\MDK', 'HKCU\\SOFTWARE\\Keil\\Products\\MDK']) {
    for (const match of queryRegistry(key, env).matchAll(/(?:^|\s)Path\s+REG_SZ\s+(.+?)\s*$/gmu)) roots.add(match[1]!.trim())
  }
  return [...roots].flatMap(root => [join(dirname(root), 'UV4', 'UV4.exe'), join(root, 'UV4', 'UV4.exe')])
}

/** Default Windows install locations for the editors this product can hand a workspace to. */
export function windowsEditorCandidates(env: NodeJS.ProcessEnv = process.env): Record<string, readonly string[]> {
  const local = env.LOCALAPPDATA ?? ''
  const programFiles = env.ProgramFiles ?? ''
  const programFilesX86 = env['ProgramFiles(x86)'] ?? ''
  const iar: string[] = []
  for (const root of [env.IAR_ROOT, env.EWARM_ROOT]) {
    if (root !== undefined && root.trim() !== '') iar.push(join(root, 'common', 'bin', 'IarIdePm.exe'))
  }
  iar.push(...registryIarCandidates(env))
  for (const root of [join(programFilesX86, 'IAR Systems'), join(programFiles, 'IAR Systems'), 'C:/Program Files (x86)/IAR Systems']) {
    const versions = safeEntries(root)
      .filter(entry => entry.isDirectory() && /^Embedded Workbench /iu.test(entry.name))
      .map(entry => entry.name)
      .sort((left, right) => right.localeCompare(left, 'en', { numeric: true }))
    for (const version of versions) iar.push(join(root, version, 'common', 'bin', 'IarIdePm.exe'))
  }
  return {
    vscode: [
      join(local, 'Programs/Microsoft VS Code/Code.exe'),
      join(programFiles, 'Microsoft VS Code/Code.exe'),
      join(programFilesX86, 'Microsoft VS Code/Code.exe'),
    ],
    keil: [
      ...(env.MCU_UV4 === undefined || env.MCU_UV4.trim() === '' ? [] : [env.MCU_UV4]),
      ...registryKeilCandidates(env),
      join(local, 'Keil_v5/UV4/UV4.exe'),
      join(programFilesX86, 'Keil_v5/UV4/UV4.exe'),
      join(programFiles, 'Keil_v5/UV4/UV4.exe'),
      'C:/Keil_v5/UV4/UV4.exe',
    ],
    iar,
    cursor: [join(local, 'Programs/cursor/Cursor.exe')],
  }
}

/** The renderer chooses only catalog IDs; executable paths stay in the main process. */
export class NativeOpen {
  private readonly apps = new Map<string, string | undefined>()
  private readonly launchProcess: (executable: string, args: readonly string[]) => Promise<void>

  constructor(
    private readonly app: Pick<App, 'getFileIcon'>,
    private readonly shell: Pick<Shell, 'openPath' | 'showItemInFolder'>,
    options: NativeOpenOptions = {},
  ) {
    const platform = options.platform ?? process.platform
    this.launchProcess = options.launch ?? ((executable, args) => new Promise<void>((resolve, reject) => {
      const child = spawn(executable, [...args], { detached: true, windowsHide: true, stdio: 'ignore' })
      child.once('error', reject)
      child.once('spawn', () => { child.unref(); resolve() })
    }))
    this.apps.set(platform === 'win32' ? 'explorer' : platform === 'darwin' ? 'finder' : 'filemanager', undefined)
    if (platform === 'win32') {
      const candidates = options.candidates ?? windowsEditorCandidates(options.env)
      for (const [id, paths] of Object.entries(candidates)) {
        const path = paths.find(candidate => isAbsolute(candidate) && existsSync(candidate))
        if (path !== undefined) this.apps.set(id, path)
      }
    }
  }

  async handle(payload: unknown, rootForContext: (context: unknown) => string, workspaceBusy: boolean) {
    if (typeof payload !== 'object' || payload === null || Array.isArray(payload)) throw new Error('Invalid native request')
    const request = payload as Record<string, unknown>
    const kind = request['kind']
    if (kind !== 'catalog' && kind !== 'applications' && kind !== 'open') throw new Error('Unsupported native operation')
    // Metadata reads use a registered workspace root and do not depend on the active Host.
    if (kind === 'open' && workspaceBusy) throw new Error('Workspace is busy')
    const root = rootForContext(request['context'])
    if (kind === 'catalog') return this.catalog(root)
    if (kind === 'applications') return this.applications(root, request['path'])
    return this.open(root, request)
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
      return true
    }
    const extensions = typeof id === 'string' ? PROJECT_FILES[id] : undefined
    if (extensions === undefined) {
      await this.launchProcess(executable, [target])
      return true
    }
    if (!statSync(target).isDirectory()) throw new Error('IDE applications open project folders')
    const projectFile = findProjectFile(target, extensions)
    if (projectFile === undefined) throw new Error(`工程中未找到 ${extensions.join(' / ')} 文件`)
    await this.launchProcess(executable, [projectFile])
    return true
  }
}
