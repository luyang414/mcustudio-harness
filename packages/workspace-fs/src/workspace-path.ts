import { lstatSync, realpathSync } from 'node:fs'
import { isAbsolute, join, relative, resolve, sep } from 'node:path'

const PROTECTED_SEGMENTS = new Set(['.git', '.mcu-desktop'])
const isWindows = process.platform === 'win32'

export function protectedWorkspaceName(name: string): boolean {
  const folded = name.toLowerCase()
  return PROTECTED_SEGMENTS.has(folded) || folded.startsWith('.env')
}

/** Resolve tool paths inside the workspace before any file operation. */
export function workspacePath(root: string, input: string): string {
  if (input.includes('\0')) throw new Error('invalid workspace path')
  const absolute = isAbsolute(input) ? resolve(input) : resolve(root, input)
  const rel = relative(root, absolute)
  // '..' and '../x' leave the workspace; '..notes' is just a legal name.
  if (rel !== '' && (rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel))) throw new Error(`path outside workspace: ${input}`)
  const normalized = rel.replaceAll('\\', '/')
  const segments = normalized === '' ? [] : normalized.split('/')
  for (const segment of segments) {
    if (protectedWorkspaceName(segment)) throw new Error(`path is protected: ${input}`)
    if (isWindows) {
      // NTFS alternate data streams and names Windows silently aliases away.
      if (segment.includes(':')) throw new Error(`path uses a Windows stream alias: ${input}`)
      if (/[ .]$/.test(segment)) throw new Error(`path uses a Windows trailing dot/space alias: ${input}`)
      if (/^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\..*)?$/i.test(segment)) throw new Error(`path uses a Windows device name: ${input}`)
    }
  }
  // Check each existing component, including dangling junctions. For a new nested
  // file, validate its nearest existing ancestor before creating any directories.
  let probe = root
  for (const segment of rel === '' ? [] : rel.split(sep)) {
    const next = join(probe, segment)
    try {
      if (lstatSync(next).isSymbolicLink()) throw new Error(`workspace links are not followed: ${input}`)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') break
      throw error
    }
    probe = next
  }
  let realRoot: string
  let realProbe: string
  try {
    realRoot = realpathSync.native(root)
    realProbe = realpathSync.native(probe)
  } catch { throw new Error(`path cannot be resolved safely: ${input}`) }
  const realRel = relative(realRoot, realProbe)
  if (realRel !== '' && (realRel === '..' || realRel.startsWith(`..${sep}`) || isAbsolute(realRel))) throw new Error(`path escapes workspace through link: ${input}`)
  return absolute
}
