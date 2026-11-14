import { createHash } from 'node:crypto'
import { readFileSync, realpathSync, statSync } from 'node:fs'
import { isAbsolute, relative, resolve, sep } from 'node:path'

export interface ProjectResourceGrant {
  readonly path: string
  readonly sha256: string
}

export function pathWithin(root: string, path: string): boolean {
  const tail = relative(root, path)
  return !isAbsolute(tail) && tail !== '..' && !tail.startsWith(`..${sep}`)
}

export function resourceIdentity(path: string) {
  try {
    const canonical = realpathSync(path)
    const stat = statSync(canonical)
    if (!stat.isFile() || stat.size > 1024 * 1024) return undefined
    const bytes = readFileSync(canonical)
    if (bytes.length > 1024 * 1024) return undefined
    return { canonical, version: createHash('sha256').update(bytes).digest('hex'), text: bytes.toString('utf8') }
  } catch { return undefined }
}

/** The caller supplies reviewed file digests from outside the workspace. */
export function projectResources(cwd: string, grants: () => readonly ProjectResourceGrant[]) {
  const canonicalRoot = realpathSync(cwd)
  const paths = () => grants().flatMap(grant => {
    if (!/^[a-f0-9]{64}$/u.test(grant.sha256) || isAbsolute(grant.path)) return []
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
  return { allows, read, paths: () => paths().map(entry => entry.path).filter(allows) }
}
