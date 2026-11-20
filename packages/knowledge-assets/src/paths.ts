import {
  lstatSync,
  mkdirSync,
  readdirSync,
  realpathSync,
  rmSync,
} from 'node:fs'
import { isAbsolute, join, relative, resolve, sep } from 'node:path'
import { fail } from './errors.js'

/**
 * Managed knowledge assets live below a single userData root. Every path that
 * comes from a candidate package is treated as untrusted: it must be a plain
 * relative POSIX path, and every real file is opened only after checking that
 * no link or reparse point redirected it outside the candidate root.
 */
export interface AssetLimits {
  readonly maxFiles: number
  readonly maxFileBytes: number
  readonly maxTotalBytes: number
  readonly maxPathLength: number
  readonly maxPathSegments: number
}

export const DEFAULT_ASSET_LIMITS: AssetLimits = {
  maxFiles: 512,
  maxFileBytes: 64 * 1024 * 1024,
  maxTotalBytes: 256 * 1024 * 1024,
  maxPathLength: 512,
  maxPathSegments: 16,
}

const WINDOWS = process.platform === 'win32'
const RESERVED_SEGMENT = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\..*)?$/i
const INVALID_SEGMENT_CHARS = /[<>"|?*]/

export function comparablePath(path: string): string {
  return WINDOWS ? path.toLowerCase() : path
}

export function samePath(left: string, right: string): boolean {
  return comparablePath(left) === comparablePath(right)
}

export function withinRoot(root: string, candidate: string): boolean {
  const rel = relative(comparablePath(root), comparablePath(candidate))
  return rel === '' || (!isAbsolute(rel) && rel !== '..' && !rel.startsWith(`..${sep}`))
}

/**
 * Reject paths that cannot be represented identically on Windows and POSIX.
 * The declared spelling is preserved; `C:`/`\\`/`..` never reach the filesystem.
 */
export function validateAssetPath(path: unknown, limits: AssetLimits = DEFAULT_ASSET_LIMITS): string {
  if (typeof path !== 'string' || path.length === 0) fail('unsafe_path', 'asset path must be a non-empty string')
  if (path.length > limits.maxPathLength) fail('unsafe_path', `asset path is longer than ${limits.maxPathLength}`, { path })
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f]/u.test(path)) fail('unsafe_path', 'asset path contains a control character', { path })
  if (path.includes('\\')) fail('unsafe_path', 'asset paths use forward slashes only', { path })
  if (path.startsWith('/')) fail('unsafe_path', 'asset path must be relative', { path })
  if (/^[A-Za-z]:/.test(path)) fail('unsafe_path', 'asset path must not name a drive', { path })
  const segments = path.split('/')
  if (segments.length > limits.maxPathSegments) fail('unsafe_path', 'asset path nests too deeply', { path })
  for (const segment of segments) {
    if (segment === '') fail('unsafe_path', 'asset path has an empty segment', { path })
    if (segment === '.' || segment === '..') fail('unsafe_path', 'asset path must not contain relative segments', { path })
    if (segment.includes(':')) fail('unsafe_path', 'asset path must not use a stream or drive alias', { path })
    if (INVALID_SEGMENT_CHARS.test(segment)) fail('unsafe_path', 'asset path contains a Windows-reserved character', { path })
    if (/[ .]$/.test(segment)) fail('unsafe_path', 'asset path must not end with a dot or space', { path })
    if (RESERVED_SEGMENT.test(segment)) fail('unsafe_path', 'asset path uses a Windows device name', { path })
    if (Buffer.byteLength(segment, 'utf8') > 255) fail('unsafe_path', 'asset path segment is too long', { path })
  }
  return path
}

export interface DeclaredPath {
  readonly path: string
  readonly label: string
}

/** Exact duplicates and case-insensitive aliases cannot both be installed. */
export function assertDistinctPaths(entries: readonly DeclaredPath[]): void {
  const exact = new Map<string, DeclaredPath>()
  const folded = new Map<string, DeclaredPath>()
  for (const entry of entries) {
    const previous = exact.get(entry.path)
    if (previous !== undefined) {
      fail('duplicate_file_entry', `duplicate file entry ${entry.path} (${previous.label}, ${entry.label})`, { path: entry.path })
    }
    exact.set(entry.path, entry)
    const key = entry.path.toLowerCase()
    const clash = folded.get(key)
    if (clash !== undefined) {
      fail('case_collision', `case-insensitive path collision between ${clash.path} and ${entry.path}`, { path: entry.path })
    }
    folded.set(key, entry)
  }
}

/** Create the managed root and resolve it once; later joins use the real path. */
export function prepareManagedRoot(input: string): string {
  if (typeof input !== 'string' || input.length === 0) fail('io_error', 'managed knowledge root is required')
  const absolute = resolve(input)
  mkdirSync(absolute, { recursive: true })
  const stat = lstatSync(absolute)
  if (stat.isSymbolicLink()) fail('link_not_allowed', 'managed knowledge root must not be a link', { path: absolute })
  if (!stat.isDirectory()) fail('io_error', 'managed knowledge root is not a directory', { path: absolute })
  return realpathSync.native(absolute)
}

function relativeSegments(path: string): string[] {
  return path.split('/').filter(segment => segment !== '')
}

/**
 * Verify (and optionally create) every directory component below the root.
 * A junction or symlink anywhere in the chain is rejected before it is followed.
 */
export function ensureDirectoryChain(root: string, path: string, create: boolean): string {
  let current = root
  for (const segment of relativeSegments(path)) {
    current = join(current, segment)
    let kind: 'missing' | 'link' | 'directory' | 'other'
    try {
      const stat = lstatSync(current)
      kind = stat.isSymbolicLink() ? 'link' : stat.isDirectory() ? 'directory' : 'other'
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') kind = 'missing'
      else throw error
    }
    if (kind === 'missing') {
      if (!create) return current
      mkdirSync(current)
      kind = lstatSync(current).isDirectory() ? 'directory' : 'other'
    }
    if (kind === 'link') fail('link_not_allowed', `managed path is a link or reparse point: ${current}`, { path: current })
    if (kind !== 'directory') fail('io_error', `managed path is not a directory: ${current}`, { path: current })
    const actual = realpathSync.native(current)
    if (!samePath(actual, current) || !withinRoot(root, actual)) {
      fail('link_not_allowed', `managed path redirected outside the managed root: ${current}`, { path: current })
    }
  }
  return current
}

export interface SourceFile {
  readonly path: string
  readonly absolute: string
  readonly bytes: number
}

/**
 * Walk a candidate directory without following links or reparse points and
 * return the actual file set. Unexpected scripts are not filtered here: the
 * manifest comparison decides, and the extension check rejects executables.
 */
export function scanSourceDirectory(root: string, limits: AssetLimits = DEFAULT_ASSET_LIMITS): Map<string, SourceFile> {
  const absoluteRoot = resolve(root)
  let rootStat
  try {
    rootStat = lstatSync(absoluteRoot)
  } catch {
    fail('io_error', `candidate directory does not exist: ${absoluteRoot}`, { path: absoluteRoot })
  }
  if (rootStat.isSymbolicLink()) fail('link_not_allowed', 'candidate directory must not be a link', { path: absoluteRoot })
  if (!rootStat.isDirectory()) fail('io_error', 'candidate path is not a directory', { path: absoluteRoot })
  const realRoot = realpathSync.native(absoluteRoot)
  const files = new Map<string, SourceFile>()
  let totalBytes = 0

  const walk = (directory: string, segments: string[]): void => {
    const entries = readdirSync(directory, { withFileTypes: true })
    if (entries.length === 0 && segments.length > 0) {
      fail('unexpected_entry', `candidate contains an empty directory: ${segments.join('/')}`, { path: segments.join('/') })
    }
    for (const entry of entries) {
      const relativePath = [...segments, entry.name].join('/')
      validateAssetPath(relativePath, limits)
      const absolute = join(directory, entry.name)
      if (entry.isSymbolicLink()) fail('link_not_allowed', `candidate contains a link or reparse point: ${relativePath}`, { path: relativePath })
      const stat = lstatSync(absolute)
      if (stat.isSymbolicLink()) fail('link_not_allowed', `candidate contains a link or reparse point: ${relativePath}`, { path: relativePath })
      if (stat.isDirectory()) {
        walk(absolute, [...segments, entry.name])
        continue
      }
      if (!stat.isFile()) fail('unexpected_entry', `candidate entry is not a regular file: ${relativePath}`, { path: relativePath })
      const real = realpathSync.native(absolute)
      if (!samePath(real, absolute) || !withinRoot(realRoot, real)) {
        fail('link_not_allowed', `candidate file redirected outside the candidate root: ${relativePath}`, { path: relativePath })
      }
      if (stat.size > limits.maxFileBytes) fail('too_large', `candidate file exceeds ${limits.maxFileBytes} bytes: ${relativePath}`, { path: relativePath })
      totalBytes += stat.size
      if (totalBytes > limits.maxTotalBytes) fail('too_large', `candidate exceeds ${limits.maxTotalBytes} bytes in total`, { path: relativePath })
      if (files.size >= limits.maxFiles) fail('too_many_files', `candidate exceeds ${limits.maxFiles} files`, { path: relativePath })
      files.set(relativePath, { path: relativePath, absolute, bytes: stat.size })
    }
  }

  walk(realRoot, [])
  return files
}

/** Remove a managed directory after proving it is a real directory inside the root. */
export function removeManagedTree(root: string, target: string): void {
  if (!withinRoot(root, target) || samePath(root, target)) {
    fail('unsafe_path', 'refusing to remove a path outside the managed root', { path: target })
  }
  let stat
  try {
    stat = lstatSync(target)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return
    throw error
  }
  if (stat.isSymbolicLink()) fail('link_not_allowed', 'refusing to remove a link as a managed directory', { path: target })
  if (!stat.isDirectory()) fail('io_error', 'managed asset location is not a directory', { path: target })
  const real = realpathSync.native(target)
  if (!samePath(real, target) || !withinRoot(root, real) || samePath(real, root)) {
    fail('link_not_allowed', 'managed asset directory redirected outside the managed root', { path: target })
  }
  rmSync(target, { recursive: true, force: true })
}

/** Stable, opaque candidate identifier derived from package content, not input order. */
export function candidateDirectoryName(candidateId: string): string {
  if (!/^cand_[a-f0-9]{32}$/.test(candidateId)) fail('candidate_unknown', 'invalid candidate identifier', { path: candidateId })
  return candidateId
}
