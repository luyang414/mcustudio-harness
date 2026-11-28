import { createHash } from 'node:crypto'
import { lstatSync, mkdirSync, realpathSync, rmSync } from 'node:fs'
import { isAbsolute, join, relative, resolve, sep } from 'node:path'

const ID_LIMIT = 256

/** Hash a Host session identity into one safe child directory segment. */
export function subagentDirectoryName(hostSessionId: string): string {
  if (typeof hostSessionId !== 'string' || hostSessionId.length === 0 || hostSessionId.length > ID_LIMIT) {
    throw new Error('Invalid Host session ID for subagent storage')
  }
  return createHash('sha256').update(hostSessionId, 'utf8').digest('hex').slice(0, 32)
}

function samePath(left: string, right: string): boolean {
  return process.platform === 'win32' ? left.toLowerCase() === right.toLowerCase() : left === right
}

function comparablePath(value: string): string {
  return process.platform === 'win32' ? value.toLowerCase() : value
}

function within(root: string, candidate: string): boolean {
  const rel = relative(comparablePath(root), comparablePath(candidate))
  return rel === '' || (!isAbsolute(rel) && rel !== '..' && !rel.startsWith(`..${sep}`))
}

function lexicalTarget(workspaceRoot: string, target: string): string {
  const root = resolve(workspaceRoot)
  const resolved = resolve(target)
  const rel = relative(root, resolved)
  if (rel === '' || isAbsolute(rel) || rel === '..' || rel.startsWith(`..${sep}`)) {
    throw new Error('Subagent path escaped workspace root')
  }
  return rel
}

function kindOf(path: string): 'missing' | 'link' | 'directory' | 'other' {
  try {
    const stat = lstatSync(path)
    if (stat.isSymbolicLink()) return 'link'
    return stat.isDirectory() ? 'directory' : 'other'
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return 'missing'
    throw error
  }
}

/**
 * Walk from the confirmed workspace root and verify every component before it
 * can be followed. A junction/symlink anywhere above `agentDir` would otherwise
 * make the later realpath comparison pass outside the workspace.
 */
function verifyDirectoryChain(root: string, relativePath: string, create: boolean): string {
  let current = root
  const parts = relativePath.split(sep).filter(part => part !== '' && part !== '.')
  for (let index = 0; index < parts.length; index++) {
    current = join(current, parts[index]!)
    let kind = kindOf(current)
    if (kind === 'missing') {
      if (!create) return ''
      mkdirSync(current)
      kind = kindOf(current)
    }
    if (kind === 'link') throw new Error(`Subagent path is a link or junction: ${current}`)
    if (kind !== 'directory') throw new Error(`Subagent path is not a directory: ${current}`)
    const actual = realpathSync.native(current)
    const expected = join(root, ...parts.slice(0, index + 1))
    if (!samePath(actual, expected) || !within(root, actual)) {
      throw new Error(`Subagent path escaped workspace root: ${current}`)
    }
  }
  return current
}

function realWorkspaceRoot(workspaceRoot: string): string {
  return realpathSync.native(resolve(workspaceRoot))
}

/**
 * 旧布局在工程内用工程根作边界；stateRoot 在工程外时以 stateRoot 为边界，
 * 从 stateRoot 到 agent/ 逐级核对，不能直接把 agentDir 的 realpath 当作可信根。
 */
function boundaryOf(workspaceRoot: string, agentDir: string): { root: string; agentRelative: string } {
  const lexicalRoot = resolve(workspaceRoot)
  try {
    const agentRelative = lexicalTarget(lexicalRoot, agentDir)
    return { root: realWorkspaceRoot(lexicalRoot), agentRelative }
  } catch {
    const stateRoot = resolve(agentDir, '..')
    if (kindOf(stateRoot) === 'link') throw new Error(`Subagent state root is a link: ${stateRoot}`)
    return {
      root: realWorkspaceRoot(stateRoot),
      agentRelative: relative(stateRoot, resolve(agentDir)),
    }
  }
}

/** Create and verify the child storage directory below the delegation root. */
export function ensureSubagentDirectory(workspaceRoot: string, agentDir: string, hostSessionId: string): string {
  const { root, agentRelative } = boundaryOf(workspaceRoot, agentDir)
  verifyDirectoryChain(root, agentRelative, true)
  const delegationRelative = join(agentRelative, 'delegation')
  verifyDirectoryChain(root, delegationRelative, true)
  const directoryRelative = join(delegationRelative, subagentDirectoryName(hostSessionId))
  return verifyDirectoryChain(root, directoryRelative, true)
}

/** Remove a child storage directory only after verifying the complete path chain. */
export function removeSubagentDirectory(workspaceRoot: string, agentDir: string, hostSessionId: string): void {
  let boundary: ReturnType<typeof boundaryOf>
  try { boundary = boundaryOf(workspaceRoot, agentDir) } catch (error) {
    if (error instanceof Error && /link|junction/iu.test(error.message)) throw error
    return
  }
  const { root, agentRelative } = boundary
  if (kindOf(root) === 'missing') return
  const agent = verifyDirectoryChain(root, agentRelative, false)
  if (agent === '') return
  const delegationRelative = join(agentRelative, 'delegation')
  const delegation = verifyDirectoryChain(root, delegationRelative, false)
  if (delegation === '') return
  const directoryRelative = join(delegationRelative, subagentDirectoryName(hostSessionId))
  const directory = verifyDirectoryChain(root, directoryRelative, false)
  if (directory === '') return
  rmSync(directory, { recursive: true, force: true })
}

/** Lexical path used by callers that only need the deterministic location. */
export function subagentDirectory(agentDir: string, hostSessionId: string): string {
  const root = resolve(agentDir, 'delegation')
  const directory = resolve(root, subagentDirectoryName(hostSessionId))
  if (directory !== root && !directory.startsWith(`${root}${sep}`)) throw new Error('Subagent directory escaped delegation root')
  return directory
}
