/**
 * 按操作归档：`<工程根>/.mcu-desktop/mcu/builds/<operationId>/`。
 *
 * 归档是用户可见的历史证据，不是缓存：
 * - 目录在派发前预留，必须为空；已有内容说明编号冲突，直接拒绝而不是覆盖。
 * - `build.log` 先落盘再提交索引；`inputs.json` / `result.json` 原子写入并复读校验。
 * - 产物只在本次输出目录里收集；指纹与大小写进结果，页面据此决定能否显示 HEX。
 */
import {
  closeSync,
  constants,
  existsSync,
  fstatSync,
  fsyncSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  readSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
  writeSync,
} from 'node:fs'
import { createHash } from 'node:crypto'
import { isAbsolute, join, relative, resolve } from 'node:path'

export const ARCHIVE_RELATIVE_ROOT = join('.mcu-desktop', 'mcu', 'builds')
export const UV4_LOG_NAME = 'uv4.log'
export const CMAKE_PHASE_LOGS = { configure: 'configure.log', build: 'build-phase.log' } as const
const UV4_LOG_LIMIT = 512 * 1024

class UnsafeArchiveLogError extends Error {}

export interface ArchivedArtifact {
  artifactId: string
  role: 'hex'
  /** 相对归档根的路径，作为 EvidenceRef.locator 使用，不暴露任意绝对路径。 */
  relativePath: string
  size: number
  sha256: string
  mtimeMs: number
}

export interface ArchiveVerification {
  ok: boolean
  errors: string[]
}

function sha256File(path: string): string {
  return createHash('sha256').update(readFileSync(path)).digest('hex')
}

function isInside(root: string, candidate: string): boolean {
  const relativePath = relative(resolve(root), resolve(candidate))
  return relativePath === '' || (!relativePath.startsWith('..') && !isAbsolute(relativePath))
}

/**
 * 归档路径必须逐级是真实目录。
 *
 * 只做词法比较挡不住联接：工程里的 `.mcu-desktop` 若是指向工程外的 junction，
 * 词法上仍在工程根内，写入却会落到外面。因此对每个已存在的祖先做 `lstat`，
 * 出现符号链接或目录联接就拒绝；建目录后再用 `realpath` 复核一次。
 */
function assertNoLinkedAncestors(root: string, target: string): void {
  if (!isInside(root, target)) throw new Error('archive path escapes the project root')
  let current = resolve(root)
  for (const segment of relative(resolve(root), resolve(target)).split(/[\\/]/u)) {
    if (segment === '' || segment === '.') continue
    current = join(current, segment)
    if (!existsSync(current)) break
    if (lstatSync(current).isSymbolicLink()) throw new Error(`archive path traverses a link: ${current}`)
  }
}

/** 创建后再按真实路径复核，防止父目录在检查与写入之间被换成联接。 */
function assertRealPathInside(root: string, target: string): void {
  const realRoot = realpathSync.native(root)
  const realTarget = realpathSync.native(target)
  const relativePath = relative(realRoot, realTarget)
  if (relativePath !== '' && (relativePath.startsWith('..') || isAbsolute(relativePath))) {
    throw new Error('archive real path escapes the project root')
  }
}

function assertSameLogFile(path: string, fd: number): void {
  const entry = lstatSync(path, { bigint: true })
  const opened = fstatSync(fd, { bigint: true })
  if (!entry.isFile() || !opened.isFile() || opened.nlink !== 1n
    || entry.dev !== opened.dev || entry.ino !== opened.ino) {
    throw new UnsafeArchiveLogError('archive log was replaced or linked')
  }
}

export class BuildArchive {
  private logFd: number | undefined
  private phaseLogFd: number | undefined

  private constructor(readonly projectRoot: string, readonly dir: string, readonly operationId: string) {}

  /**
   * 只计算本次归档目录，不创建任何文件。
   * 监测必须在创建归档之前就绪，否则归档自身的目录创建会被当成输入变化。
   */
  static pathFor(projectRoot: string, operationId: string): string {
    if (!/^op-[A-Za-z0-9-]{8,64}$/u.test(operationId)) throw new Error('invalid operation id for archive')
    const dir = join(projectRoot, ARCHIVE_RELATIVE_ROOT, operationId)
    if (!isInside(projectRoot, dir)) throw new Error('archive directory must stay inside the project root')
    assertNoLinkedAncestors(projectRoot, dir)
    return dir
  }

  static create(projectRoot: string, operationId: string): BuildArchive {
    const dir = BuildArchive.pathFor(projectRoot, operationId)
    if (existsSync(dir)) {
      const entries = readdirSync(dir)
      if (entries.length > 0) throw new Error('archive directory already contains files')
    }
    const archive = new BuildArchive(projectRoot, dir, operationId)
    archive.ensureDirectories()
    return archive
  }

  get outputDir(): string {
    return join(this.dir, 'output')
  }

  get logPath(): string {
    return join(this.dir, 'build.log')
  }

  get inputsPath(): string {
    return join(this.dir, 'inputs.json')
  }

  get resultPath(): string {
    return join(this.dir, 'result.json')
  }

  /** 归档目录与输出目录都必须在工程根内；越界时拒绝派发。 */
  private ensureDirectories(): void {
    const output = this.outputDir
    if (!isInside(this.projectRoot, output)) throw new Error('archive output directory escapes the project root')
    mkdirp(this.dir)
    mkdirp(output)
    assertRealPathInside(this.projectRoot, this.dir)
    assertRealPathInside(this.projectRoot, output)
    // 预检可写：先写一个探针文件，失败就说明工程只读或磁盘不可写。
    const probe = join(this.dir, '.write-probe')
    writeFileSync(probe, 'ok', 'utf8')
    rmSync(probe, { force: true })
  }

  openLog(): void {
    if (this.logFd !== undefined) return
    this.logFd = openSync(this.logPath, 'a')
  }

  /** 日志先写文件并刷新，再提交索引；宿主崩溃时最多丢未索引的尾部。 */
  appendLog(text: string): void {
    if (this.logFd === undefined) this.openLog()
    const fd = this.logFd
    if (fd === undefined) throw new Error('archive log is not open')
    writeSync(fd, text)
    fsyncSync(fd)
    if (this.phaseLogFd !== undefined) {
      writeSync(this.phaseLogFd, text)
      fsyncSync(this.phaseLogFd)
    }
  }

  openPhaseLog(phase: keyof typeof CMAKE_PHASE_LOGS): void {
    this.closePhaseLog()
    assertNoLinkedAncestors(this.projectRoot, this.dir)
    assertRealPathInside(this.projectRoot, this.dir)
    this.phaseLogFd = openSync(join(this.dir, CMAKE_PHASE_LOGS[phase]), 'wx')
  }

  private closePhaseLog(): void {
    if (this.phaseLogFd === undefined) return
    const fd = this.phaseLogFd
    this.phaseLogFd = undefined
    closeSync(fd)
  }

  readUv4Log(): { text: string; gap?: string } {
    const path = join(this.dir, UV4_LOG_NAME)
    let fd: number | undefined
    try {
      const entry = lstatSync(path)
      if (!entry.isFile() || entry.nlink !== 1) throw new UnsafeArchiveLogError('UV4 log is not a single regular file')
      this.assertLogWithinArchive(path)
      fd = openSync(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0))
      assertSameLogFile(path, fd)
      const bytes = Buffer.alloc(UV4_LOG_LIMIT + 1)
      let size = 0
      while (size < bytes.length) {
        const count = readSync(fd, bytes, size, bytes.length - size, size)
        if (count === 0) break
        size += count
      }
      this.assertLogWithinArchive(path)
      assertSameLogFile(path, fd)
      this.assertLogWithinArchive(this.logPath)
      if (this.logFd === undefined) throw new Error('archive log is not open')
      assertSameLogFile(this.logPath, this.logFd)

      const truncated = size > UV4_LOG_LIMIT
      const encoding = bytes[0] === 0xff && bytes[1] === 0xfe ? 'utf-16le'
        : bytes[0] === 0xfe && bytes[1] === 0xff ? 'utf-16be' : 'utf-8'
      const text = new TextDecoder(encoding).decode(bytes.subarray(0, Math.min(size, UV4_LOG_LIMIT)), { stream: truncated })
      return truncated
        ? { text: text + '\n[UV4 log truncated at 512 KiB]\n', gap: 'keil-uv4-log-truncated' }
        : { text }
    } catch (error) {
      if (error instanceof UnsafeArchiveLogError) return { text: '', gap: 'keil-uv4-log-unsafe' }
      const code = (error as NodeJS.ErrnoException).code
      return { text: '', gap: fd === undefined && code === 'ENOENT' ? 'keil-uv4-log-missing' : 'keil-uv4-log-unreadable' }
    } finally {
      if (fd !== undefined) closeSync(fd)
    }
  }

  private assertLogWithinArchive(path: string): void {
    try {
      assertNoLinkedAncestors(this.projectRoot, path)
      assertRealPathInside(this.dir, path)
    } catch (error) {
      throw new UnsafeArchiveLogError('log path escapes or traverses a link', { cause: error })
    }
  }

  logOffset(): number {
    return existsSync(this.logPath) ? statSync(this.logPath).size : 0
  }

  closeLog(): void {
    this.closePhaseLog()
    if (this.logFd === undefined) return
    try {
      fsyncSync(this.logFd)
    } finally {
      closeSync(this.logFd)
      this.logFd = undefined
    }
  }

  /** 原子写入并复读校验，返回写入内容的 SHA-256。 */
  writeJson(name: 'inputs' | 'result', value: unknown): string {
    const target = name === 'inputs' ? this.inputsPath : this.resultPath
    const encoded = `${JSON.stringify(value, null, 2)}\n`
    const temporary = join(this.dir, `.${name}.json.${process.pid}.tmp`)
    writeFileSync(temporary, encoded, { encoding: 'utf8', flush: true })
    renameSync(temporary, target)
    const readBack = readFileSync(target, 'utf8')
    if (readBack !== encoded) throw new Error(`archive ${name}.json read-back mismatch`)
    return createHash('sha256').update(encoded, 'utf8').digest('hex')
  }

  readJson(name: 'inputs' | 'result'): unknown {
    const target = name === 'inputs' ? this.inputsPath : this.resultPath
    return JSON.parse(readFileSync(target, 'utf8')) as unknown
  }

  /** 收集本次输出目录里的 HEX；不递归、不跟随符号链接。 */
  collectHexArtifacts(): ArchivedArtifact[] {
    if (!existsSync(this.outputDir)) return []
    const artifacts: ArchivedArtifact[] = []
    for (const entry of readdirSync(this.outputDir, { withFileTypes: true })) {
      if (!entry.isFile()) continue
      if (!entry.name.toLowerCase().endsWith('.hex')) continue
      const path = join(this.outputDir, entry.name)
      const stat = statSync(path)
      artifacts.push({
        artifactId: `hex-${sha256File(path).slice(0, 16)}`,
        role: 'hex',
        relativePath: relative(this.dir, path).replace(/\\/gu, '/'),
        size: stat.size,
        sha256: sha256File(path),
        mtimeMs: stat.mtimeMs,
      })
    }
    return artifacts.sort((left, right) => left.relativePath.localeCompare(right.relativePath))
  }

  /** 回读 `result.json` 与产物，确认归档完整、指纹一致。 */
  verify(result: unknown): ArchiveVerification {
    const errors: string[] = []
    if (!existsSync(this.resultPath)) {
      errors.push('result.json is missing')
      return { ok: false, errors }
    }
    try {
      const stored = this.readJson('result') as { artifacts?: Array<{ relativePath?: string; sha256?: string; size?: number }> }
      const listed = stored.artifacts ?? []
      for (const artifact of listed) {
        if (artifact.relativePath === undefined || artifact.sha256 === undefined || artifact.size === undefined) {
          errors.push('result.json lists an incomplete artifact')
          continue
        }
        const path = resolve(this.dir, artifact.relativePath)
        if (!isInside(this.dir, path) || !existsSync(path)) {
          errors.push(`artifact is missing: ${artifact.relativePath}`)
          continue
        }
        const stat = statSync(path)
        if (stat.size !== artifact.size) errors.push(`artifact size changed: ${artifact.relativePath}`)
        if (sha256File(path) !== artifact.sha256) errors.push(`artifact digest changed: ${artifact.relativePath}`)
      }
      if (result !== undefined && JSON.stringify(result) !== JSON.stringify(this.readJson('result'))) {
        errors.push('result.json does not match the committed result')
      }
    } catch (error) {
      errors.push(error instanceof Error ? error.message : 'result.json is unreadable')
    }
    return { ok: errors.length === 0, errors }
  }

  /** 供输入监测排除的路径（本次归档目录）。 */
  excludedPrefixes(): string[] {
    return [this.dir]
  }
}

function mkdirp(path: string): void {
  mkdirSync(path, { recursive: true })
}
