import { readdirSync, realpathSync, rmSync } from 'node:fs'
import { join, resolve } from 'node:path'

/**
 * 打包产物保留策略的纯函数：从 dist/desktop 的目录名里挑出该清理的旧 win-unpacked 备份。
 *
 * 只认 win-unpacked-prev-<毫秒时间戳>；按数值时间升序，保留最新 keep 份，其余返回。
 * 不碰当前产物、安装包或其它目录，便于脚本在删除被宿主拦截时逐个告警而不误删。
 */
const PREFIX = 'win-unpacked-prev-'

export const stalePreviousBuilds = (names, keep = 1) => {
  if (!Number.isInteger(keep) || keep < 0) {
    throw new TypeError('keep must be a non-negative integer')
  }
  const builds = names
    .filter((name) => name.startsWith(PREFIX) && /^\d+$/.test(name.slice(PREFIX.length)))
    .map((name) => ({ name, timestamp: Number(name.slice(PREFIX.length)) }))
    .filter(({ timestamp }) => Number.isSafeInteger(timestamp))
    .sort((a, b) => a.timestamp - b.timestamp)
  const removeCount = Math.max(0, builds.length - keep)
  return builds.slice(0, removeCount).map(({ name }) => name)
}

const legacyInstaller = /^Agent-Desktop-Setup-\d+\.\d+\.\d+-x64\.exe(?:\.blockmap)?$/u

/** Remove only artifacts from the old installer name and the unpacked build backups. */
export function cleanObsoleteDesktopArtifacts(directory) {
  const output = resolve(directory)
  if (realpathSync.native(output) !== output) throw new Error(`Unexpected desktop output directory: ${output}`)
  const entries = readdirSync(output, { withFileTypes: true })
  const backups = stalePreviousBuilds(entries.filter(entry => entry.isDirectory()).map(entry => entry.name), 0)
  const installers = entries.filter(entry => entry.isFile() && legacyInstaller.test(entry.name)).map(entry => entry.name)
  for (const name of [...backups, ...installers]) {
    const path = join(output, name)
    if (realpathSync.native(path) !== path) throw new Error(`Unexpected obsolete desktop artifact path: ${path}`)
    rmSync(path, { recursive: backups.includes(name), force: true, maxRetries: 3 })
  }
  return [...backups, ...installers]
}
