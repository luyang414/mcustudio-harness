import { createHash } from 'node:crypto'
import { closeSync, fstatSync, lstatSync, openSync, readFileSync, readSync, realpathSync, statSync } from 'node:fs'
import { isAbsolute, join, relative, resolve, sep } from 'node:path'

export interface ProjectResourceGrant {
  readonly path: string
  readonly sha256?: string
}

const ROOT_RULES = 'AGENTS.md'
const MAX_RESOURCE_BYTES = 1024 * 1024

export function pathWithin(root: string, path: string): boolean {
  const tail = relative(root, path)
  return !isAbsolute(tail) && tail !== '..' && !tail.startsWith(`..${sep}`)
}

export function resourceIdentity(path: string) {
  try {
    const canonical = realpathSync(path)
    const stat = statSync(canonical)
    if (!stat.isFile() || stat.size > MAX_RESOURCE_BYTES) return undefined
    const bytes = readFileSync(canonical)
    if (bytes.length > MAX_RESOURCE_BYTES) return undefined
    return { canonical, version: createHash('sha256').update(bytes).digest('hex'), text: bytes.toString('utf8') }
  } catch { return undefined }
}

export function readRootProjectInstructions(root: string) {
  const path = join(root, ROOT_RULES)
  try {
    const initial = lstatSync(path, { bigint: true })
    if (!initial.isFile() || initial.nlink !== 1n || initial.size > MAX_RESOURCE_BYTES || relative(path, realpathSync(path)) !== '') return undefined
    const fd = openSync(path, 'r')
    try {
      const current = fstatSync(fd, { bigint: true })
      if (!current.isFile() || current.dev !== initial.dev || current.ino !== initial.ino || current.size > MAX_RESOURCE_BYTES) return undefined
      const buffer = Buffer.alloc(Number(current.size) + 1)
      const size = readSync(fd, buffer)
      const last = lstatSync(path, { bigint: true })
      if (!last.isFile() || last.nlink !== 1n || last.dev !== current.dev || last.ino !== current.ino
        || last.size !== current.size || size !== Number(current.size) || last.mtimeNs !== current.mtimeNs
        || relative(path, realpathSync(path)) !== '') return undefined
      const bytes = buffer.subarray(0, size)
      return { canonical: path, version: createHash('sha256').update(bytes).digest('hex'), text: bytes.toString('utf8') }
    } finally {
      closeSync(fd)
    }
  } catch { return undefined }
}

/** Project grants are provided by the host from outside the workspace. */
export function projectResources(cwd: string, grants: () => readonly ProjectResourceGrant[]) {
  const canonicalRoot = realpathSync(cwd)
  const hasMutableRootRules = () => grants().some(grant => grant.path === ROOT_RULES && !('sha256' in grant))
  const isMutableRootRules = (path: string) => relative(join(cwd, ROOT_RULES), resolve(path)) === '' && hasMutableRootRules()
  const paths = () => grants().flatMap(grant => {
    if (typeof grant.sha256 !== 'string' || !/^[a-f0-9]{64}$/u.test(grant.sha256) || isAbsolute(grant.path)) return []
    const path = resolve(cwd, grant.path)
    if (!pathWithin(resolve(cwd), path)) return []
    return [{ path, sha256: grant.sha256 }]
  })
  const read = (path: string) => {
    const candidate = paths().find(entry => relative(entry.path, resolve(path)) === '')
    if (candidate === undefined) return undefined
    const current = resourceIdentity(path)
    return current !== undefined && pathWithin(canonicalRoot, current.canonical) && current.version === candidate.sha256 ? current : undefined
  }
  const allows = (path: string) => read(path) !== undefined
  const readMutableRootRules = () => {
    try {
      if (relative(canonicalRoot, realpathSync(cwd)) === '') return readRootProjectInstructions(canonicalRoot)
    } catch { /* A replaced or missing workspace cannot supply rules. */ }
    return undefined
  }
  return { allows, read, paths: () => paths().map(entry => entry.path).filter(allows), hasMutableRootRules, isMutableRootRules, readMutableRootRules }
}
