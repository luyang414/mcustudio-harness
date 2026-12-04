import type { Stats } from 'node:fs'
import { lstat, open, opendir, realpath, type FileHandle } from 'node:fs/promises'
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { protectedWorkspaceName } from '@agent-desktop/agent-host'
import {
  MAX_PATH_CHARS, MAX_REFERENCE_ITEMS, MAX_WORKSPACE_BYTES, MAX_WORKSPACE_ENTRIES, MAX_WORKSPACE_TEXT_BYTES,
  type WorkspaceFileOperation, type WorkspaceFileResult,
} from '@agent-desktop/desktop-protocol'

function protectedName(name: string): boolean {
  return protectedWorkspaceName(name)
}

function inside(root: string, target: string): string {
  const path = relative(root, target)
  if (isAbsolute(path) || path === '..' || path.startsWith(`..${sep}`)) throw new Error('Path is outside the workspace')
  return path
}

function validatePart(part: string): void {
  if (protectedName(part) || (process.platform === 'win32' && (/[:]/u.test(part) || /[. ]$/u.test(part)))) {
    throw new Error('Path is protected')
  }
}

function workspacePathParts(root: string, canonicalRoot: string, input: string): string[] {
  if (input.includes('\0')) throw new Error('Invalid path')
  const target = resolve(root, input)
  // A workspace may itself have been chosen via an alias. Accept either of its two names.
  let rel: string
  try { rel = inside(root, target) } catch { rel = inside(canonicalRoot, target) }
  const parts = rel === '' ? [] : rel.split(sep)
  for (const part of parts) validatePart(part)
  return parts
}

async function locate(canonicalRoot: string, parts: readonly string[]): Promise<string> {
  let absolute = canonicalRoot
  for (const part of parts) {
    absolute = join(absolute, part)
    if ((await lstat(absolute)).isSymbolicLink()) throw new Error('Workspace links are not followed')
  }
  const resolved = await realpath(absolute)
  const resolvedPath = inside(canonicalRoot, resolved)
  if (resolvedPath !== '') for (const part of resolvedPath.split(sep)) validatePart(part)
  return resolved
}

function metadata(absolutePath: string, stat: Stats) {
  return { absolutePath, version: [stat.dev, stat.ino, stat.size, stat.mtimeMs, stat.ctimeMs].join(':'),
    ...(stat.isFile() ? { bytes: stat.size } : {}) }
}

async function list(root: string, absolute: string): Promise<WorkspaceFileResult> {
  const dir = await opendir(absolute)
  const entries: { name: string; type: 'file' | 'directory' }[] = []
  let truncated = false
  try {
    for (let scanned = 0; ; scanned += 1) {
      const item = await dir.read()
      if (item === null) break
      if (scanned === 4 * MAX_WORKSPACE_ENTRIES) { truncated = true; break }
      if (protectedName(item.name) || item.name.includes('\\') || !(item.isFile() || item.isDirectory())) continue
      if (entries.length === MAX_WORKSPACE_ENTRIES) { truncated = true; break }
      entries.push({ name: item.name, type: item.isDirectory() ? 'directory' : 'file' })
    }
  } finally { await dir.close() }
  entries.sort((a, b) => a.name.localeCompare(b.name))
  return { kind: 'list', path: inside(root, absolute).replaceAll('\\', '/'), entries, truncated }
}

async function references(query: string, from: (path: string) => Promise<string>): Promise<WorkspaceFileResult> {
  const normalized = query.replaceAll('\\', '/')
  const parts = normalized.split('/')
  const term = parts.pop()!.toLowerCase()
  if (/[:"]|\p{Cc}/u.test(normalized) || parts.some(part => part === '' || part === '.' || part === '..')) {
    throw new Error('Reference query must stay within the workspace')
  }
  const directory = parts.join('/')
  const recursive = directory === '' && term !== ''
  const pending = [directory]
  const matches: { path: string; kind: 'directory' | 'file'; rank: number; depth: number }[] = []
  let remaining = 8 * MAX_WORKSPACE_ENTRIES
  for (let index = 0; index < pending.length && remaining > 0; index += 1) {
    const parent = pending[index]!
    const prefix = parent === '' ? '' : parent + '/'
    // Re-resolve each discovered directory before reading it, including after renames.
    let dir
    try { dir = await opendir(await from(parent)) }
    catch (error) { if (index === 0) throw error; continue }
    try {
      while (remaining > 0) {
        const entry = await dir.read()
        if (entry === null) break
        remaining -= 1
        const name = entry.name
        const path = prefix + name
        if (path.length > MAX_PATH_CHARS || /[:\\"]|\p{Cc}/u.test(name) || !(entry.isFile() || entry.isDirectory())) continue
        try { validatePart(name) } catch { continue }
        const folded = name.toLowerCase()
        const kind = entry.isDirectory() ? 'directory' : 'file'
        if (recursive && kind === 'directory' && folded !== 'node_modules' && pending.length < 128) pending.push(path)
        if (folded.includes(term)) matches.push({ path, kind, depth: path.split('/').length,
          rank: folded === term ? 0 : folded.startsWith(term) ? 1 : 2 })
      }
    } finally { await dir.close() }
  }
  matches.sort((a, b) => a.rank - b.rank || a.depth - b.depth || a.path.localeCompare(b.path))
  return { kind: 'references', items: matches.slice(0, MAX_REFERENCE_ITEMS).map(({ path, kind }) => ({ path, kind })) }
}

async function readBounded(file: FileHandle, size: number, position: number): Promise<Buffer> {
  const data = Buffer.alloc(size)
  let read = 0
  while (read < size) {
    const { bytesRead } = await file.read(data, read, size - read, position + read)
    if (bytesRead === 0) break
    read += bytesRead
  }
  return data.subarray(0, read)
}

export async function workspaceFiles(root: string, request: WorkspaceFileOperation, registeredPath?: string): Promise<WorkspaceFileResult> {
  const canonicalRoot = await realpath(root)
  // Main pins the resolved root. A registered alias is only a prefix for interpreting displayed paths.
  if (registeredPath !== undefined && relative(root, canonicalRoot) !== '') throw new Error('Workspace root changed during read')
  const partsOf = (input: string) => workspacePathParts(registeredPath ?? root, canonicalRoot, input)
  const from = (input: string) => locate(canonicalRoot, partsOf(input))
  if (request.kind === 'references') return references(request.path, from)
  if (request.kind === 'stat') {
    const parts = partsOf(request.path)
    try {
      const absolute = await locate(canonicalRoot, parts)
      const info = await lstat(absolute)
      if (!info.isFile() && !info.isDirectory()) throw new Error('Not a readable workspace path')
      return { kind: 'stat', ...metadata(absolute, info) }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
      return { kind: 'stat', absolutePath: join(canonicalRoot, ...parts), absent: true }
    }
  }
  const path = request.kind === 'readBytes' && request.baseFile !== undefined
    ? resolve(dirname(await from(request.baseFile)), request.path) : request.path
  const absolute = await from(path)
  const info = await lstat(absolute)
  if (request.kind === 'list' && info.isDirectory()) {
    const result = await list(canonicalRoot, absolute)
    const verified = await lstat(await from(path))
    if (verified.dev !== info.dev || verified.ino !== info.ino) throw new Error('Workspace directory changed during read')
    return result
  }
  if ((request.kind !== 'read' && request.kind !== 'readBytes') || !info.isFile()) throw new Error('Not a readable workspace file')
  const file = await open(absolute, 'r')
  try {
    const opened = await file.stat()
    const verified = await lstat(await from(path))
    if (!opened.isFile() || verified.dev !== opened.dev || verified.ino !== opened.ino) throw new Error('Workspace file changed during open')
    const { size } = opened
    const stat = metadata(absolute, opened)
    const { kind, offset } = request
    if (kind === 'readBytes') {
      if (request.length === undefined && size > MAX_WORKSPACE_BYTES) throw new Error('File exceeds the preview limit')
      const data = await readBounded(file, Math.max(0, Math.min(size - offset, request.length ?? MAX_WORKSPACE_BYTES)), offset)
      return { kind, ...stat, offset, base64: data.toString('base64'), eof: offset + data.length >= size }
    }
    if (size > MAX_WORKSPACE_TEXT_BYTES) throw new Error('File exceeds the text preview limit')
    const text = new TextDecoder('utf-8', { fatal: true }).decode(await readBounded(file, size, 0))
    if (text.includes('\0')) throw new Error('File is not UTF-8 text')
    const lines = text === '' ? [] : text.replace(/\r?\n$/u, '').split(/\r?\n/u)
    const start = offset - 1
    const page = lines.slice(start, start + request.limit)
    return { kind, ...stat, offset, text: page.join('\n'), lines: page.length, eof: start + page.length >= lines.length }
  } finally { await file.close() }
}
