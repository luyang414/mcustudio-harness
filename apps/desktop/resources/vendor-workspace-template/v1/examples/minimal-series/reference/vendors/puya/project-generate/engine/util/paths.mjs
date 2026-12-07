import { existsSync, lstatSync, mkdirSync, readdirSync, realpathSync, statSync } from 'node:fs'
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'

export function toPosix(value) {
  return String(value).replaceAll('\\', '/')
}

export function isSafeRelative(value) {
  if (typeof value !== 'string' || value.trim() === '') return false
  if (isAbsolute(value) || /^[A-Za-z]:[\\/]/.test(value)) return false
  const parts = value.replaceAll('\\', '/').split('/')
  return parts.every(part => part !== '' && part !== '.' && part !== '..') && !value.includes('\0')
}

export function resolveWithin(root, relativePath, label = relativePath) {
  if (!isSafeRelative(relativePath)) throw new Error(`${label} must be a safe relative path`)
  const target = resolve(root, ...relativePath.replaceAll('\\', '/').split('/'))
  const rel = relative(root, target)
  if (rel === '' || rel.startsWith('..') || rel.includes(`..${sep}`) || isAbsolute(rel)) {
    throw new Error(`${label} escapes the root`)
  }
  return target
}

export function assertDirectory(path, label) {
  let info
  try {
    info = statSync(path)
  } catch (error) {
    throw new Error(`${label} is not readable: ${error instanceof Error ? error.message : String(error)}`)
  }
  if (!info.isDirectory()) throw new Error(`${label} must be a directory`)
  return realpathSync.native(path)
}

export function assertEmptyDirectory(path, label = 'projectRoot') {
  if (!existsSync(path)) return { exists: false, empty: true }
  const info = lstatSync(path)
  if (!info.isDirectory()) throw new Error(`${label} must be a directory`)
  const entries = readdirSync(path)
  return { exists: true, empty: entries.length === 0, entries }
}

export function ensureDirectory(path) {
  mkdirSync(path, { recursive: true })
  return path
}

export function pathInside(root, target) {
  const rel = relative(resolve(root), resolve(target))
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel))
}

export function siblingOf(file, ...parts) {
  return join(dirname(file), ...parts)
}
