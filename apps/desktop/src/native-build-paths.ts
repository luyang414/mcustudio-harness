import { isUtf8 } from 'node:buffer'
import { createHash } from 'node:crypto'
import { closeSync, fstatSync, lstatSync, openSync, readdirSync, readSync, realpathSync } from 'node:fs'
import { basename, isAbsolute, join, relative, resolve, sep } from 'node:path'

export interface BuildInputFile {
  path: string
  sha256: string
}

export interface NativeBuildPlan {
  argv: string[]
  configureArgv?: string[]
  outputDirectory: string
  inputFiles: BuildInputFile[]
}

export function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export function nativeTarget(value: unknown): value is string {
  return typeof value === 'string' && value.length <= 128 && value.trim() === value
    && value !== '' && !value.startsWith('-') && !/["\p{Cc}]/u.test(value)
}

export function within(root: string, path: string): boolean {
  const suffix = relative(root, path)
  return suffix !== '..' && !suffix.startsWith('..' + sep) && !isAbsolute(suffix)
}

/** Resolve a native path, requiring ordinary existing ancestors (and allowing missing output components). */
export function projectPath(root: string, cwd: string, value: string): string {
  if (value === '' || /[*?"<>|$\p{Cc}]/u.test(value)
    || /^[\\/]{2}/u.test(value) || /^[A-Za-z]:(?![\\/])/u.test(value)
    || value.replace(/^[A-Za-z]:[\\/]/u, '').includes(':')
    || value.split(/[\\/]/u).some(part => part !== '.' && part !== '..'
      && (/[. ]$/u.test(part) || /^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/iu.test(part)))) {
    throw new Error('不支持的工程路径 ' + value)
  }
  const path = resolve(cwd, value.replace(/[\\/]/gu, sep))
  if (!within(root, path)) throw new Error('路径超出工程 ' + value)
  let parent = root
  const segments = relative(root, path).split(sep).filter(Boolean)
  for (const [index, segment] of segments.entries()) {
    parent = join(parent, segment)
    const stat = lstatSync(parent, { throwIfNoEntry: false })
    if (stat === undefined) break
    if (stat.isSymbolicLink() || realpathSync.native(parent) !== parent
      || (index < segments.length - 1 && !stat.isDirectory())) {
      throw new Error('工程路径必须通过普通目录 ' + value)
    }
  }
  return path
}

export function readBuildInput(root: string, cwd: string, value: string): { input: BuildInputFile; source: string } {
  const path = projectPath(root, cwd, value)
  const limit = 2 * 1024 * 1024
  const entry = lstatSync(path, { bigint: true })
  if (!entry.isFile() || entry.size > BigInt(limit)) throw new Error('构建输入必须是不超过 2 MiB 的普通文件 ' + path)
  const fd = openSync(path, 'r')
  try {
    const opened = fstatSync(fd, { bigint: true })
    if (!opened.isFile() || opened.dev !== entry.dev || opened.ino !== entry.ino || opened.size !== entry.size) {
      throw new Error('构建输入在读取时发生变化 ' + path)
    }
    const bytes = Buffer.alloc(Number(entry.size) + 1)
    const length = readSync(fd, bytes)
    const end = fstatSync(fd, { bigint: true })
    if (length !== Number(entry.size) || end.mtimeNs !== entry.mtimeNs || end.ctimeNs !== entry.ctimeNs
      || projectPath(root, cwd, value) !== path || lstatSync(path, { bigint: true }).ino !== entry.ino) {
      throw new Error('构建输入在读取时发生变化 ' + path)
    }
    const contents = bytes.subarray(0, length)
    if (!isUtf8(contents)) throw new Error('构建输入必须为 UTF-8 ' + path)
    return { input: { path, sha256: createHash('sha256').update(contents).digest('hex') },
      source: contents.toString('utf8').replace(/^\uFEFF/u, '') }
  } finally {
    closeSync(fd)
  }
}

/** A native output tree must be distinct from project metadata and source directories. */
export function nativeOutput(root: string, cwd: string, value: string, inputs: readonly BuildInputFile[]): string {
  const path = projectPath(root, cwd, value)
  if (path === root || within(path, cwd) || within(join(root, '.mcu-desktop'), path)
    || within(join(root, '.git'), path) || inputs.some(input => within(path, input.path))) {
    throw new Error('输出目录与项目源码或归档重叠 ' + path)
  }
  const stat = lstatSync(path, { throwIfNoEntry: false })
  if (stat === undefined) return path
  if (!stat.isDirectory()) throw new Error('输出路径必须是普通目录 ' + path)
  const directories = [path]
  let visited = 0
  for (const directory of directories) {
    for (const item of readdirSync(directory, { withFileTypes: true })) {
      const child = join(directory, item.name)
      if (++visited > 25_000 || !(item.isFile() || item.isDirectory()) || lstatSync(child).isSymbolicLink()) {
        throw new Error('无法核验输出目录中的文件 ' + child)
      }
      if (item.isDirectory()) directories.push(child)
      const cmakeCompilerProbe = within(join(path, 'CMakeFiles'), child)
        && /^CMake(?:C|CXX|ASM)CompilerId\./u.test(basename(child))
      if (item.isFile() && !cmakeCompilerProbe
        && /^(?:CMakeLists\.txt|Makefile)$|\.(?:c|cc|cpp|cxx|h|hpp|s|asm|ld|icf|uvprojx|ewp)$/iu.test(item.name)) {
        // CMake may generate its own Makefile at the build root.
        if (item.name === 'Makefile' && directory === path
          && lstatSync(join(path, 'CMakeCache.txt'), { throwIfNoEntry: false })?.isFile()
          && lstatSync(join(path, 'CMakeFiles'), { throwIfNoEntry: false })?.isDirectory()) continue
        throw new Error('输出目录包含源码或工程文件 ' + child)
      }
    }
  }
  return path
}
