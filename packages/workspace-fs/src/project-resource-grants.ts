import { randomUUID } from 'node:crypto'
import { lstatSync, mkdirSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { isAbsolute, join, relative } from 'node:path'
import { acquireDirectoryLock } from './directory-lock.js'
import { assertAbsolutePath, isPathInside } from './path-safety.js'
import { sameWorkspace } from './workspace-identity.js'

interface ProjectResourceGrant { readonly path: string; readonly sha256?: string }

const GRANTS_FILE = 'project-resource-grants.json'
const ROOT_INSTRUCTIONS = 'AGENTS.md'
const MAX_GRANTS_BYTES = 1024 * 1024

function preferenceDirectory(root: string, directory: string | undefined): string {
  const path = assertAbsolutePath('MCU_PREFERENCE_DIR', directory)
  if (isPathInside(root, path)) throw new Error('用户授权目录必须在工程外。')
  return path
}

function objectRecord(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined
}

function projectGrantDocument(root: string, file: string): { workspaces: unknown[] } {
  const info = lstatSync(file, { throwIfNoEntry: false })
  if (info === undefined) return { workspaces: [] }
  if (!info.isFile() || info.nlink !== 1 || info.size > MAX_GRANTS_BYTES
    || relative(file, realpathSync(file)) !== '' || isPathInside(root, file)) throw new Error('工程资源授权文件不可读。')
  const data = objectRecord(JSON.parse(readFileSync(file, 'utf8')))
  if (data === undefined || !Array.isArray(data['workspaces'])) throw new Error('工程资源授权文件格式不正确。')
  return { ...data, workspaces: data['workspaces'] }
}

/** Project files cannot grant themselves model-context authority. */
export function readProjectResourceGrants(workspace: string, preferenceRoot: string | undefined): readonly ProjectResourceGrant[] {
  try {
    const root = realpathSync(workspace)
    const file = join(realpathSync(preferenceDirectory(root, preferenceRoot)), GRANTS_FILE)
    for (const value of projectGrantDocument(root, file).workspaces) {
      const row = objectRecord(value)
      const rowRoot = row?.['root']
      const files = row?.['files']
      if (typeof rowRoot !== 'string' || !isAbsolute(rowRoot) || !Array.isArray(files)) continue
      try { if (!sameWorkspace(root, rowRoot)) continue } catch { continue }
      return files.slice(0, 1000).flatMap((value: unknown): ProjectResourceGrant[] => {
        const entry = objectRecord(value)
        if (entry === undefined || typeof entry['path'] !== 'string') return []
        if (typeof entry['sha256'] === 'string') return [{ path: entry['path'], sha256: entry['sha256'] }]
        if (!('sha256' in entry) && entry['path'] === ROOT_INSTRUCTIONS && relative(root, rowRoot) === '') return [{ path: ROOT_INSTRUCTIONS }]
        return []
      })
    }
  } catch { /* Missing or invalid preferences mean no grants. */ }
  return []
}

/**
 * Update one explicitly authorized resource. The trusted caller publishes or
 * validates the matching workspace file under the same lock before the grant.
 */
export function updateProjectResourceGrant(
  projectRoot: string,
  preferenceRoot: string | undefined,
  path: string,
  grant: ProjectResourceGrant | undefined,
  write: () => void,
): void {
  const root = realpathSync(projectRoot)
  if (relative(projectRoot, root) !== '' || lstatSync(projectRoot).isSymbolicLink()) throw new Error('工程根目录已变化。')
  const directory = preferenceDirectory(root, preferenceRoot)
  mkdirSync(directory, { recursive: true })
  const home = realpathSync(directory)
  if (isPathInside(root, home)) throw new Error('用户授权目录必须在工程外。')
  const file = join(home, GRANTS_FILE)
  const release = acquireDirectoryLock(`${file}.lock`, Date.now() + 1000, message => { throw new Error(message) })
  try {
    const document = projectGrantDocument(root, file)
    const row = document.workspaces.map(objectRecord).find(item => {
      const current = item?.['root']
      return typeof current === 'string' && isAbsolute(current) && sameWorkspace(root, current)
    })
    if (row === undefined) {
      if (grant === undefined) { write(); return }
      document.workspaces.push({ root, files: [grant] })
    } else {
      const files = row['files']
      if (!Array.isArray(files)) throw new Error('工程资源授权记录格式不正确。')
      const otherFiles = files.filter(value => objectRecord(value)?.['path'] !== path)
      if (grant !== undefined && otherFiles.length >= 1000) throw new Error('工程资源授权记录已满。')
      row['root'] = root
      row['files'] = grant === undefined ? otherFiles : [...otherFiles, grant]
    }
    const content = `${JSON.stringify(document, null, 2)}\n`
    if (Buffer.byteLength(content) > MAX_GRANTS_BYTES) throw new Error('工程资源授权文件已满。')
    const temporary = `${file}.${randomUUID()}.tmp`
    writeFileSync(temporary, content, { flag: 'wx', encoding: 'utf8', mode: 0o600 })
    try {
      write()
      renameSync(temporary, file)
    } finally { rmSync(temporary, { force: true }) }
  } finally { release() }
}
