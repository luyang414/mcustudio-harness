import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, realpathSync, renameSync, statSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'

export interface LocalWorkspace { readonly workspaceId: string; readonly path: string; readonly title: string }

function row(path: string): LocalWorkspace {
  const absolute = resolve(path)
  const normalized = process.platform === 'win32' ? absolute.toLowerCase() : absolute
  return { workspaceId: `workspace-${createHash('sha256').update(normalized).digest('hex')}`, path: absolute,
    title: absolute.split(/[\\/]/u).filter(Boolean).at(-1) ?? absolute }
}

export class LocalWorkspaces {
  private readonly entries = new Map<string, LocalWorkspace>()
  private pending: string | undefined

  constructor(private readonly file: string, initial: string) {
    try {
      const paths: unknown = JSON.parse(readFileSync(file, 'utf8'))
      if (Array.isArray(paths) && paths.length <= 50) for (const path of paths) {
        if (typeof path === 'string' && path.length <= 4096 && resolve(path) === path) {
          const entry = row(path)
          this.entries.set(entry.workspaceId, entry)
        }
      }
    } catch { /* No saved workspace index yet. */ }
    const current = row(initial)
    this.entries.set(current.workspaceId, current)
  }

  list(): readonly LocalWorkspace[] { return [...this.entries.values()] }
  clearPick(): void { this.pending = undefined }

  picked(path: string): string {
    const absolute = realpathSync.native(path)
    if (!statSync(absolute).isDirectory()) throw new Error('Selected path is not a directory')
    this.pending = absolute
    return absolute
  }

  adopt(path: string): LocalWorkspace {
    if (path !== this.pending) throw new Error('Directory was not selected by the native chooser')
    this.pending = undefined
    const entry = row(path)
    this.entries.set(entry.workspaceId, entry)
    while (this.entries.size > 50) this.entries.delete(this.entries.keys().next().value!)
    mkdirSync(dirname(this.file), { recursive: true })
    const temporary = `${this.file}.tmp`
    writeFileSync(temporary, JSON.stringify([...this.entries.values()].map(item => item.path)), 'utf8')
    renameSync(temporary, this.file)
    return entry
  }

  resolve(id: string): LocalWorkspace {
    const entry = this.entries.get(id)
    if (entry === undefined || !existsSync(entry.path) || !statSync(entry.path).isDirectory()) throw new Error('Workspace is unavailable')
    return entry
  }
}
