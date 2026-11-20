/**
 * 起始输入快照与封存后的覆盖检查。
 *
 * 快照只覆盖可枚举的文件：工程根与登记的外部根。目录联接、软链接与深层
 * `INCLUDE` 可能指到监测范围之外，这类情况作为缺口写进证据，不当作“没问题”。
 * 缺口一旦存在，构建结论不得为 `succeeded`。
 */
import { createHash } from 'node:crypto'
import { lstatSync, readFileSync, readdirSync, realpathSync, statSync } from 'node:fs'
import { isAbsolute, join, relative, resolve } from 'node:path'

export interface InputFile {
  relativePath: string
  size: number
  sha256: string
  /** 最后写入时间；内容摘要相同但时间戳变化，说明文件被改写后又改回了。 */
  mtimeMs: number
  /** 元数据变更时间；复制回同内容文件也会改变它，不能伪装成“没动过”。 */
  ctimeMs: number
}

/**
 * 目录元数据。目录里的文件创建后立刻删除时，现存文件的摘要与时间戳都不会变，
 * 只有目录的 mtime/ctime 会变；没有这一层就无法发现“短暂出现过的输入”。
 */
export interface InputDirectory {
  relativePath: string
  mtimeMs: number
  ctimeMs: number
}

export interface InputSnapshot {
  roots: string[]
  files: InputFile[]
  directories: InputDirectory[]
  digest: string
  truncated: boolean
  gaps: string[]
  takenAt: string
}

export interface SnapshotOptions {
  excludedPrefixes?: readonly string[]
  maxFilesPerRoot?: number
  maxBytesPerFile?: number
}

const DEFAULT_MAX_FILES = 20_000
const DEFAULT_MAX_BYTES = 32 * 1024 * 1024

function normalize(path: string): string {
  return path.replace(/\\/gu, '/').toLowerCase()
}

function isExcluded(path: string, excluded: readonly string[]): boolean {
  const normalized = normalize(path)
  // 应用生成的运行数据（归档、配置缓存）不算构建输入。
  if (normalized.includes('/.mcu-desktop/') || normalized.endsWith('/.mcu-desktop')) return true
  // 排除边界必须落在路径分隔符上：`op-1-backup` 不是 `op-1` 的后代。
  return excluded.some((prefix) => {
    const normalizedPrefix = normalize(prefix)
    return normalized === normalizedPrefix || normalized.startsWith(`${normalizedPrefix}/`)
  })
}

function digestFiles(files: readonly InputFile[]): string {
  const digest = createHash('sha256')
  for (const file of [...files].sort((left, right) => left.relativePath.localeCompare(right.relativePath))) {
    digest.update(`${file.relativePath}\0${file.size}\0${file.sha256}\n`, 'utf8')
  }
  return digest.digest('hex')
}

/**
 * 枚举并指纹化输入。读取失败的文件记为缺口，不静默跳过。
 * 单根文件数超过上限时停止枚举并标记 `truncated`。
 */
export function takeInputSnapshot(roots: readonly string[], takenAt: string, options: SnapshotOptions = {}): InputSnapshot {
  const excluded = options.excludedPrefixes ?? []
  const maxFiles = options.maxFilesPerRoot ?? DEFAULT_MAX_FILES
  const maxBytes = options.maxBytesPerFile ?? DEFAULT_MAX_BYTES
  const files: InputFile[] = []
  const directories: InputDirectory[] = []
  const gaps: string[] = []
  // 监测根可能重叠（外部 SDK 根包含工程根）：同一文件/目录只计一次，
  // 否则链接脚本会被当成“多于一个”，摘要也会随根数量变化。
  const seen = new Set<string>()
  const seenDirectories = new Set<string>()
  const primaryRoot = roots[0] === undefined ? undefined : resolve(roots[0])
  let truncated = false

  for (const root of roots) {
    const resolvedRoot = resolve(root)
    let count = 0
    const walk = (directory: string): void => {
      const absoluteDirectory = resolve(directory)
      const directoryKey = normalize(absoluteDirectory)
      if (seenDirectories.has(directoryKey)) return
      seenDirectories.add(directoryKey)
      try {
        const info = statSync(absoluteDirectory)
        const relativePath = primaryRoot !== undefined && absoluteDirectory === primaryRoot
          ? '.'
          : primaryRoot !== undefined && isInside(primaryRoot, absoluteDirectory)
            ? relative(primaryRoot, absoluteDirectory)
            : absoluteDirectory
        directories.push({
          relativePath: relativePath.replace(/\\/gu, '/'),
          mtimeMs: info.mtimeMs,
          ctimeMs: info.ctimeMs,
        })
      } catch {
        gaps.push(`unreadable-directory:${relative(resolvedRoot, absoluteDirectory) || '.'}`)
        return
      }
      let entries
      try {
        entries = readdirSync(directory, { withFileTypes: true })
      } catch {
        gaps.push(`unreadable-directory:${relative(resolvedRoot, directory) || '.'}`)
        return
      }
      for (const entry of entries) {
        if (count >= maxFiles) {
          truncated = true
          return
        }
        const path = join(directory, entry.name)
        if (isExcluded(path, excluded)) continue
        if (entry.isSymbolicLink()) {
          // 联接/软链接的目标可能不在监测根内；记缺口而不是跟随。
          gaps.push(`symlink:${relative(resolvedRoot, path)}`)
          continue
        }
        if (entry.isDirectory()) {
          walk(path)
          continue
        }
        if (!entry.isFile()) continue
        const absolute = resolve(path)
        const identity = normalize(absolute)
        if (seen.has(identity)) continue
        seen.add(identity)
        count += 1
        let size = 0
        try {
          const stat = lstatSync(path)
          size = stat.size
          if (size > maxBytes) {
            gaps.push(`oversized-file:${relative(resolvedRoot, path)}`)
            continue
          }
          const content = readFileSync(path)
          // 读完再取一次元数据：如果读取期间文件被改写，这里能看出来，不把半读的内容当输入。
          const settled = lstatSync(path)
          // 工程根内的文件用相对路径，便于阅读与核对链接脚本；根外文件保留绝对路径。
          const relativePath = primaryRoot !== undefined && isInside(primaryRoot, absolute)
            ? relative(primaryRoot, absolute)
            : absolute
          const record = {
            relativePath: relativePath.replace(/\\/gu, '/'),
            size: content.length,
            sha256: createHash('sha256').update(content).digest('hex'),
            mtimeMs: settled.mtimeMs,
            ctimeMs: settled.ctimeMs,
          }
          if (settled.size !== content.length) gaps.push(`unstable-file:${relative(resolvedRoot, path)}`)
          files.push(record)
        } catch {
          gaps.push(`unreadable-file:${relative(resolvedRoot, path)}`)
          continue
        }
      }
    }
    walk(resolvedRoot)
  }

  if (files.length === 0) gaps.push('empty-input-set')
  if (truncated) gaps.push('input-inventory-truncated')
  return { roots: [...roots], files, directories, digest: digestFiles(files), truncated, gaps, takenAt }
}

/** 两次快照的区别；`restored` 只靠内容摘要发现不了，必须比较时间戳。 */
export interface SnapshotDiff {
  added: string[]
  removed: string[]
  contentChanged: string[]
  /** 内容未变但时间戳变了：改写后又改回，或用同内容文件替换过。 */
  restored: string[]
  /** 目录增删或元数据变化：覆盖“文件短暂出现又消失”的情况。 */
  directoriesChanged: string[]
}

export function diffInputSnapshots(before: InputSnapshot, after: InputSnapshot): SnapshotDiff {
  const beforeMap = new Map(before.files.map(file => [file.relativePath, file]))
  const afterMap = new Map(after.files.map(file => [file.relativePath, file]))
  const diff: SnapshotDiff = { added: [], removed: [], contentChanged: [], restored: [], directoriesChanged: [] }
  for (const [path, file] of afterMap) {
    const prior = beforeMap.get(path)
    if (prior === undefined) {
      diff.added.push(path)
      continue
    }
    if (prior.sha256 !== file.sha256 || prior.size !== file.size) diff.contentChanged.push(path)
    else if (prior.mtimeMs !== file.mtimeMs || prior.ctimeMs !== file.ctimeMs) diff.restored.push(path)
  }
  for (const path of beforeMap.keys()) {
    if (!afterMap.has(path)) diff.removed.push(path)
  }
  const beforeDirectories = new Map<string, InputDirectory>(
    before.directories.map(directory => [directory.relativePath, directory]),
  )
  for (const directory of after.directories) {
    const path = directory.relativePath
    const prior = beforeDirectories.get(path)
    if (prior === undefined
      || prior.mtimeMs !== directory.mtimeMs
      || prior.ctimeMs !== directory.ctimeMs) {
      diff.directoriesChanged.push(path)
    }
    beforeDirectories.delete(path)
  }
  // 结束快照里缺的目录同样算变化：删除目录也会改变父目录，但不能只靠父目录兜底。
  for (const path of beforeDirectories.keys()) diff.directoriesChanged.push(path)
  return diff
}

function isInside(root: string, candidate: string): boolean {
  const relativePath = relative(root, candidate)
  return relativePath !== '' && !relativePath.startsWith('..') && !isAbsolute(relativePath)
}

/** 唯一链接脚本；多于一个或没有则记为解析缺口，由调度器降级处理。 */
export function discoverLinkerScript(snapshot: InputSnapshot): { script: string; digest: string } | undefined {
  const candidates = snapshot.files.filter(file => file.relativePath.toLowerCase().endsWith('.ld'))
  if (candidates.length !== 1) return undefined
  const [candidate] = candidates
  if (candidate === undefined) return undefined
  return { script: candidate.relativePath, digest: candidate.sha256 }
}

/** 根身份：真实路径必须与登记路径一致，否则说明联接/目录被换过。 */
export function verifyRootIdentity(roots: readonly string[]): string[] {
  const errors: string[] = []
  for (const root of roots) {
    try {
      const real = realpathSync(root)
      if (normalize(real) !== normalize(root)) {
        // 联接本身可以是合法布局，但必须按真实根记录；这里只报告差异。
        errors.push(`root-identity-resolved:${root}->${real}`)
      }
    } catch {
      errors.push(`root-unreadable:${root}`)
    }
  }
  return errors
}
