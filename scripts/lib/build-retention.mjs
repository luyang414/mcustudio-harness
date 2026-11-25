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
