/** 跨平台可执行文件解析：只搜索 PATH（不搜索 cwd），找不到必须 fail-closed。 */

import { accessSync, constants, statSync } from 'node:fs'
import { delimiter, extname, isAbsolute, join } from 'node:path'

function isExecutableFile(candidate: string, platform: NodeJS.Platform): boolean {
  try {
    if (!statSync(candidate).isFile()) return false
    // Windows 没有可靠的执行位，存在且是文件即可；POSIX 必须显式可执行。
    if (platform !== 'win32') accessSync(candidate, constants.X_OK)
    return true
  } catch {
    return false
  }
}

/**
 * 把命令名解析为绝对路径。
 *
 * - 含路径分隔符时必须是绝对路径，相对路径一律拒绝（避免 cwd 同名程序劫持）；
 * - Windows 未带扩展名时优先补 `.exe`；
 * - 只遍历给定 PATH 快照，不读取进程当前目录。
 */
export function resolveExecutable(
  command: string,
  pathEnv: string,
  platform: NodeJS.Platform = process.platform,
): string | undefined {
  if (command.trim() === '' || command.includes('\0')) return undefined
  const hasSeparator = command.includes('/') || (platform === 'win32' && command.includes('\\'))
  if (hasSeparator) {
    return isAbsolute(command) && isExecutableFile(command, platform) ? command : undefined
  }
  const names = platform === 'win32' && extname(command) === '' ? [`${command}.exe`, command] : [command]
  for (const dir of pathEnv.split(platform === 'win32' ? ';' : delimiter)) {
    if (dir.trim() === '') continue
    for (const name of names) {
      const candidate = join(dir, name)
      if (isExecutableFile(candidate, platform)) return candidate
    }
  }
  return undefined
}
