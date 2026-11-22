/**
 * 链接脚本 INCLUDE 链扫描：链接脚本能把根外文件带进链接，输入监测只看工程与
 * SDK 根，识别不出来。这里只做两件事：沿 `INCLUDE` 递归，任一目标在监测根外
 * 就记 `linker-input-outside-monitoring`；超过深度上限记 `linker-script-depth-exceeded`。
 */
import { readFileSync, realpathSync } from 'node:fs'
import { dirname, isAbsolute, relative, resolve } from 'node:path'

export interface LinkerScan {
  gaps: string[]
}

/**
 * 从构建日志里取实际链接命令的 `-T` 脚本。不能只看快照里“唯一的 .ld”：
 * 工程内保留一份未参与链接的脚本时，快照会绑定到错误文件。
 */
export function findLinkerScriptInLog(logText: string, workingDirectory: string): string | undefined {
  let found: string | undefined
  for (const line of logText.split(/\r?\n/u)) {
    if (!/\.elf\b/u.test(line)) continue
    const match = /(?:^|\s)-T\s*(?:"([^"]+)"|([^"\s]+))/u.exec(line)
    const script = match?.[1] ?? match?.[2]
    if (script === undefined) continue
    found = isAbsolute(script) ? script : resolve(workingDirectory, script)
  }
  return found
}

const DEFAULT_MAX_DEPTH = 6

export function scanLinkerIncludes(
  scriptPath: string,
  roots: readonly string[],
  maxDepth = DEFAULT_MAX_DEPTH,
  excludedRoot?: string,
): LinkerScan {
  const realRoots: string[] = []
  for (const root of roots) {
    try {
      realRoots.push(realpathSync.native(root))
    } catch {
      realRoots.push(resolve(root))
    }
  }
  const insideAny = (path: string): boolean => realRoots.some((root) => {
    const relativePath = relative(root, path)
    return relativePath === '' || (!relativePath.startsWith('..') && !isAbsolute(relativePath))
  })
  const gaps = new Set<string>()
  const visited = new Set<string>()
  const walk = (path: string, depth: number): void => {
    // 超过上限说明没有覆盖完整引用链；不能因为“没发现根外引用”就放行。
    if (depth > maxDepth) {
      gaps.add('linker-script-depth-exceeded')
      return
    }
    let real: string
    try {
      real = realpathSync.native(path)
    } catch {
      gaps.add(`linker-script-unreadable:${path}`)
      return
    }
    if (visited.has(real)) return
    visited.add(real)
    const fromExcludedRoot = excludedRoot === undefined ? undefined : relative(excludedRoot, real)
    if (!insideAny(real) || (fromExcludedRoot !== undefined && !fromExcludedRoot.startsWith('..') && !isAbsolute(fromExcludedRoot))) {
      gaps.add(`linker-input-outside-monitoring:${path}`)
      return
    }
    let text: string
    try {
      text = readFileSync(real, 'utf8').replace(/\/\*[\s\S]*?\*\//gu, ' ')
    } catch {
      gaps.add(`linker-script-unreadable:${path}`)
      return
    }
    for (const match of text.matchAll(/\bINCLUDE\s+("?[^"\s]+"?)/giu)) {
      const token = (match[1] ?? '').replace(/^"|"$/gu, '')
      if (token === '') continue
      walk(isAbsolute(token) ? token : resolve(dirname(real), token), depth + 1)
    }
  }
  walk(resolve(scriptPath), 0)
  return { gaps: [...gaps] }
}
