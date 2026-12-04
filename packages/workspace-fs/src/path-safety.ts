import { lstatSync, realpathSync, statSync } from 'node:fs'
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { canonicalAbsolutePath } from './workspace-identity.js'

function within(parent: string, candidate: string): boolean {
  const tail = relative(parent, candidate)
  return tail === '' || (!isAbsolute(tail) && tail !== '..' && !tail.startsWith(`..${sep}`))
}

function missing(error: unknown): boolean {
  return (error as NodeJS.ErrnoException).code === 'ENOENT'
}

/**
 * 把可能不存在的路径投影到真实路径空间：
 * 找到最近的已存在祖先并解析 realpath，再拼回缺失的尾部。
 * 只有 ENOENT 被视为“尾部尚未创建”；权限、链接损坏、非目录等错误一律抛出，
 * 让边界检查失败关闭，而不是把无法确认的路径当成工作区外。
 */
function projectExistingPath(input: string, label: string): string {
  const target = resolve(input)
  let probe = target
  for (;;) {
    try {
      lstatSync(probe)
    } catch (error) {
      if (!missing(error)) throw new Error(`cannot inspect ${label}: ${target}`)
      const parent = dirname(probe)
      if (parent === probe) throw new Error(`cannot resolve ${label}: ${target}`)
      probe = parent
      continue
    }
    let real: string
    try {
      real = canonicalAbsolutePath(realpathSync.native(probe))
    } catch {
      throw new Error(`cannot resolve ${label}: ${target}`)
    }
    const tail = relative(probe, target)
    if (tail === '') return real
    let followed
    try {
      followed = statSync(probe)
    } catch {
      throw new Error(`cannot inspect ${label}: ${target}`)
    }
    if (!followed.isDirectory()) throw new Error(`${label} crosses a non-directory: ${target}`)
    return canonicalAbsolutePath(join(real, tail))
  }
}

/**
 * 判断 candidate 是否在 parent 内，包含 parent 自身。
 *
 * 两侧都投影到真实路径后比较，因此工作区根是 junction/符号链接、candidate 使用真实路径
 * 或别名路径时都能得到一致结果。无法确认的路径、损坏链接和权限错误会抛出，由调用方
 * 按失败关闭处理。
 */
export function isPathInside(parent: string, candidate: string): boolean {
  if (typeof parent !== 'string' || typeof candidate !== 'string' || parent.trim() === '' || candidate.trim() === ''
    || parent.includes('\0') || candidate.includes('\0')) throw new Error('invalid path for boundary check')
  const realParent = projectExistingPath(parent, 'workspace root')
  const realCandidate = projectExistingPath(candidate, 'candidate path')
  return within(realParent, realCandidate)
}

/**
 * 读取可选绝对路径：空白视为未设置，合法路径保留原值（不裁剪首尾空格）。
 * 相对路径、NUL 等非法值抛出，让 Main 与 Host 共用同一解析。
 */
export function optionalAbsolutePath(name: string, value: string | undefined): string | undefined {
  if (typeof value !== 'string' || value.trim() === '') return undefined
  if (value.includes('\0') || !isAbsolute(value)) throw new Error(`${name} must be an absolute path: ${value}`)
  return resolve(value)
}

/** 状态根自身不能是 junction/符号链接；绑定、查询和导出共用这一检查。 */
export function assertStateRootPath(stateRoot: string): string {
  if (lstatSync(stateRoot, { throwIfNoEntry: false })?.isSymbolicLink() === true) {
    throw new Error(`State root must not be a link: ${stateRoot}`)
  }
  return stateRoot
}

/**
 * 校验派生状态根 `<home>/workspaces/<workspaceId>` 的归属：以解析后的 home
 * 为锚，逐级核对 workspaces 和 workspaceId，拒绝任一级的 junction/symlink
 * 或重定向。末级目录尚未创建时仍核对已存在的父级。
 */
export function assertOwnedStateRoot(home: string, workspaceId: string): string {
  if (typeof home !== 'string' || home.trim() === '' || home.includes('\0')) {
    throw new Error('State root home must be a non-empty path')
  }
  if (workspaceId === '' || workspaceId === '.' || workspaceId === '..' || isAbsolute(workspaceId)
    || workspaceId.includes('/') || workspaceId.includes('\\')) {
    throw new Error(`Invalid workspace ID for state root: ${workspaceId}`)
  }
  const lexicalHome = resolve(home)
  const workspaces = join(lexicalHome, 'workspaces')
  const expectedWorkspaces = join(canonicalAbsolutePath(lexicalHome), 'workspaces')
  const workspacesInfo = lstatSync(workspaces, { throwIfNoEntry: false })
  if (workspacesInfo !== undefined) {
    if (workspacesInfo.isSymbolicLink()) throw new Error(`Workspaces directory is a link: ${workspaces}`)
    if (!workspacesInfo.isDirectory()) throw new Error(`Workspaces path is not a directory: ${workspaces}`)
    if (canonicalAbsolutePath(workspaces) !== canonicalAbsolutePath(expectedWorkspaces)) {
      throw new Error(`Workspaces directory has an unexpected owner: ${workspaces}`)
    }
  }
  const root = join(workspaces, workspaceId)
  const info = lstatSync(root, { throwIfNoEntry: false })
  if (info === undefined) return root
  if (info.isSymbolicLink()) throw new Error(`Workspace state root is a link: ${root}`)
  if (!info.isDirectory()) throw new Error(`Workspace state root is not a directory: ${root}`)
  if (canonicalAbsolutePath(root) !== canonicalAbsolutePath(join(expectedWorkspaces, workspaceId))) {
    throw new Error(`Workspace state root has an unexpected owner: ${root}`)
  }
  return root
}

/** 环境变量和设置中的路径只接受绝对路径；不做 `~` 展开，也不裁剪合法首尾空格。 */
export function assertAbsolutePath(name: string, value: string | undefined): string {
  const absolute = optionalAbsolutePath(name, value)
  if (absolute === undefined) throw new Error(`${name} must be an absolute path`)
  return absolute
}

/** 用户级目录、知识资产、Agent 资源和请求证据密钥不得落在工作区内。 */
export function assertOutsideWorkspace(workspaceRoot: string, value: string | undefined, name: string): string {
  const absolute = assertAbsolutePath(name, value)
  let inside: boolean
  try {
    inside = isPathInside(workspaceRoot, absolute)
  } catch {
    throw new Error(`${name} cannot be verified outside the workspace: ${absolute}`)
  }
  if (inside) throw new Error(`${name} must be outside the workspace: ${absolute}`)
  return absolute
}
