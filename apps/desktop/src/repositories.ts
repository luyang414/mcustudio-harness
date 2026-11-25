/** 相关仓库注册表：解析、存在性过滤与原生菜单项构建。仅导航元数据，不含需求/设计正文。 */
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { MenuItemConstructorOptions } from 'electron'

export type RepositoryStatus = 'active' | 'reference' | 'archived'

export interface RepositoryEntry {
  id: string
  name: string
  role: string
  status: RepositoryStatus
  path: string
  url?: string
}

const STATUS: readonly RepositoryStatus[] = ['active', 'reference', 'archived']
const ID = /^[a-z0-9][a-z0-9-]{0,63}$/u

/** 解析并严格校验注册表；任何一条非法都整体失败，避免半可信列表。 */
export function parseRepositories(raw: string): RepositoryEntry[] {
  const parsed = JSON.parse(raw) as unknown
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new Error('repositories file must be an object')
  }
  const list = (parsed as { repositories?: unknown }).repositories
  if (!Array.isArray(list)) throw new Error('repositories must be an array')
  const seen = new Set<string>()
  return list.map((item, index) => {
    if (typeof item !== 'object' || item === null || Array.isArray(item)) {
      throw new Error(`repositories[${index}] must be an object`)
    }
    const r = item as Record<string, unknown>
    const id = r['id']
    const name = r['name']
    const role = r['role']
    const status = r['status']
    const path = r['path']
    if (typeof id !== 'string' || !ID.test(id)) throw new Error(`repositories[${index}].id invalid`)
    if (seen.has(id)) throw new Error(`duplicate repository id: ${id}`)
    seen.add(id)
    if (typeof name !== 'string' || name.trim() === '') throw new Error(`repositories[${index}].name invalid`)
    if (typeof role !== 'string' || role.trim() === '') throw new Error(`repositories[${index}].role invalid`)
    if (typeof status !== 'string' || !STATUS.includes(status as RepositoryStatus)) {
      throw new Error(`repositories[${index}].status invalid`)
    }
    if (typeof path !== 'string' || path.trim() === '') throw new Error(`repositories[${index}].path invalid`)
    const url = r['url']
    if (url !== undefined && url !== null && typeof url !== 'string') throw new Error(`repositories[${index}].url invalid`)
    return {
      id, name, role, status: status as RepositoryStatus, path,
      ...(typeof url === 'string' && url !== '' ? { url } : {}),
    }
  })
}

/** 读取注册表；文件缺失或损坏时返回空列表（菜单不显示伪条目）。 */
export function loadRepositories(file: string | undefined, exists: (path: string) => boolean = existsSync): RepositoryEntry[] {
  if (file === undefined || !exists(file)) return []
  try {
    return parseRepositories(readFileSync(file, 'utf8'))
  } catch {
    return []
  }
}

/** 解析注册表文件路径：环境变量优先，其次 app 目录与打包 resources。 */
export function repositoriesFilePath(appPath: string, resourcesPath: string | undefined, env: NodeJS.ProcessEnv = process.env): string {
  const override = env['MCU_REPOSITORIES_FILE']
  if (override !== undefined && override.trim() !== '') return override
  const candidates = [join(appPath, 'resources', 'repositories.json')]
  if (resourcesPath !== undefined) {
    candidates.push(join(resourcesPath, 'repositories.json'))
    candidates.push(join(resourcesPath, 'resources', 'repositories.json'))
  }
  return candidates.find((candidate) => existsSync(candidate)) ?? candidates[0]!
}

export interface RepositoryMenuHandlers {
  openFolder: (path: string) => void
  openUrl: (url: string) => void
  unavailable: (entry: RepositoryEntry) => void
}

/** 构建"相关仓库"子菜单项：目录存在则打开文件夹，否则有 url 打开链接，否则禁用。 */
export function repositoryMenuItems(
  entries: readonly RepositoryEntry[],
  handlers: RepositoryMenuHandlers,
  language = 'zh',
  exists: (path: string) => boolean = existsSync,
): MenuItemConstructorOptions[] {
  const zh = language.toLowerCase().startsWith('zh')
  return entries.map((entry) => {
    const hasFolder = exists(entry.path)
    const url = entry.url
    const hasUrl = typeof url === 'string' && url.length > 0
    const suffix = hasFolder ? '' : hasUrl ? (zh ? '（链接）' : ' (link)') : (zh ? '（不可用）' : ' (unavailable)')
    return {
      label: `${entry.name} — ${entry.role}${suffix}`,
      enabled: hasFolder || hasUrl,
      click: () => {
        if (hasFolder) handlers.openFolder(entry.path)
        else if (hasUrl) handlers.openUrl(url as string)
        else handlers.unavailable(entry)
      },
    }
  })
}
