/**
 * 编译依赖覆盖：把 GCC 写出的 `.d` 清单与监测根比对。
 *
 * 只解决“这次构建实际读了哪些文件”：清单为空、文件缺失或有依赖落在监测根外时
 * 覆盖不完整，构建结论只能是 `unverified`。链接脚本的 `INCLUDE` 链、库搜索路径
 * 等仍未覆盖，参见 DD-05 S3 记录。
 */
import { readFileSync, readdirSync } from 'node:fs'
import { isAbsolute, join, relative, resolve } from 'node:path'

export interface DependencyCoverage {
  files: number
  dependencies: number
  uncovered: string[]
  gap: string | null
}

/**
 * 解析 Make 依赖文件：先定位规则分隔符，再解析右侧依赖。
 *
 * 分隔符是第一个后跟空白或行尾的冒号。不能直接用第一个冒号：Windows 绝对路径的
 * 盘符 `C:` 也是冒号，按第一个冒号切会把目标路径当成依赖，产出 `...main.o:` 这种
 * 伪依赖，让覆盖判定永远失败。
 */
export function parseDependencyFile(text: string): string[] {
  const joined = text.replace(/\\\r?\n/gu, ' ')
  const separator = /:(?=\s|$)/u.exec(joined)
  if (separator === null) return []
  const body = joined.slice(separator.index + 1)
  const dependencies: string[] = []
  let current = ''
  for (let index = 0; index < body.length; index += 1) {
    const character = body[index] ?? ''
    if (character === '\\') {
      const next = body[index + 1]
      // 只有转义目标字符时才吃掉反斜杠；Windows 路径里的反斜杠是分隔符。
      if (next === ' ' || next === '#' || next === ':' || next === '\\') {
        current += next
        index += 1
        continue
      }
      current += character
      continue
    }
    if (character === ' ' || character === '\t' || character === '\r' || character === '\n') {
      if (current !== '') {
        dependencies.push(current)
        current = ''
      }
      continue
    }
    current += character
  }
  if (current !== '') dependencies.push(current)
  return dependencies
}

function walk(root: string, out: string[]): void {
  let entries
  try {
    entries = readdirSync(root, { withFileTypes: true })
  } catch {
    return
  }
  for (const entry of entries) {
    const path = join(root, entry.name)
    if (entry.isDirectory()) walk(path, out)
    else if (entry.isFile() && entry.name.toLowerCase().endsWith('.d')) out.push(path)
  }
}

function normalize(path: string): string {
  return path.replace(/\\/gu, '/').toLowerCase()
}

export function collectDependencyFiles(outputDir: string): string[] {
  const files: string[] = []
  walk(outputDir, files)
  return files.sort()
}

/**
 * 覆盖判定。`roots` 是本次登记的监测根；工具链根单独给出，因为编译器自己的
 * 头文件不参与“工程输入变化”的判定。
 */
export function classifyDependencyCoverage(
  dependencyFiles: readonly string[],
  roots: readonly string[],
  toolchainRoot?: string,
  baseDir = process.cwd(),
  excludedRoot?: string,
): DependencyCoverage {
  if (dependencyFiles.length === 0) return { files: 0, dependencies: 0, uncovered: [], gap: 'no-dependency-files' }
  const parsed = new Set<string>()
  let read = 0
  for (const file of dependencyFiles) {
    try {
      const text = readFileSync(file, 'utf8')
      read += 1
      for (const dependency of parseDependencyFile(text)) parsed.add(dependency)
    } catch {
      return { files: dependencyFiles.length, dependencies: 0, uncovered: [], gap: 'dependency-file-unreadable' }
    }
  }
  const uncovered: string[] = []
  for (const dependency of parsed) {
    // 相对依赖相对构建 cwd，不是宿主进程；否则同一份 .d 会被判成越界。
    const absolute = isAbsolute(dependency) ? dependency : resolve(baseDir, dependency)
    if (excludedRoot !== undefined) {
      const fromOutput = relative(excludedRoot, absolute)
      if (fromOutput === '' || (!fromOutput.startsWith('..') && !isAbsolute(fromOutput))) {
        uncovered.push(dependency)
        continue
      }
    }
    const covered = roots.some(root => {
      const relativePath = relative(resolve(root), absolute)
      return relativePath === '' || (!relativePath.startsWith('..') && !isAbsolute(relativePath))
    }) || (toolchainRoot !== undefined && (() => {
      const relativePath = relative(resolve(toolchainRoot), absolute)
      return relativePath === '' || (!relativePath.startsWith('..') && !isAbsolute(relativePath))
    })())
    if (!covered) uncovered.push(dependency)
  }
  return {
    files: read,
    dependencies: parsed.size,
    uncovered: uncovered.slice(0, 50),
    gap: parsed.size === 0 ? 'empty-dependency-set' : uncovered.length > 0 ? 'dependency-outside-roots' : null,
  }
}

/** 输出目录里是否存在比构建开始时间更新的 HEX 候选（可归属性判定的一部分）。 */
export function isFresh(candidateMtimeMs: number, startedAtMs: number, slackMs = 2_000): boolean {
  return candidateMtimeMs >= startedAtMs - slackMs
}

export { normalize as normalizePathForCompare }
