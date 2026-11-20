/**
 * Resolve a platform project entry from a directory or a native build file.
 *
 * A selected directory is the root. A native file only identifies a root when
 * a registered build configuration names it. Otherwise the user picks the root.
 */
import { realpathSync, statSync } from 'node:fs'
import { basename, dirname, isAbsolute, relative, resolve, sep } from 'node:path'
import { readProjectConfig } from './project-config.js'

export type PlatformProjectEntry = { root: string; file?: string } | { root?: never; file: string }

const NATIVE_FILE = /(?:^Makefile$|\.uvprojx$)/iu

export function resolvePlatformProjectEntry(selected: string, kind: 'directory' | 'file', chosenRoot?: string): PlatformProjectEntry {
  const absolute = realpathSync.native(resolve(selected))
  if (kind === 'directory') {
    if (!statSync(absolute).isDirectory()) throw new Error('请选择工程目录')
    return { root: absolute }
  }
  if (!statSync(absolute).isFile() || !NATIVE_FILE.test(basename(absolute))) {
    throw new Error('请选择 Makefile 或 Keil 工程文件')
  }
  if (chosenRoot !== undefined) {
    const root = realpathSync.native(chosenRoot)
    const child = relative(root, absolute)
    if (!statSync(root).isDirectory() || child === '' || child === '..' || child.startsWith(`..${sep}`) || isAbsolute(child)) {
      throw new Error('工程根必须包含选中的工程文件')
    }
    return { root, file: absolute }
  }
  for (let root = dirname(absolute); ; root = dirname(root)) {
    const read = readProjectConfig(root)
    if (read.ok && read.config.buildConfigs.some(config => relative(resolve(root, config.entryPath.replaceAll('\\', sep)), absolute) === '')) {
      return { root, file: absolute }
    }
    if (dirname(root) === root) return { file: absolute }
  }
}
