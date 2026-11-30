/**
 * 工程资料：读取并校验工程根的 `mcustudio.json` 中用户登记的硬件资料。
 *
 * 共享配置只包含用户登记的工程资料，不授予任何权限，也不包含本机工具路径。
 * 构建入口由 embeddedskills 执行，本模块不再读取构建定义。
 */
import { isUtf8 } from 'node:buffer'
import { createHash, randomUUID } from 'node:crypto'
import { closeSync, constants, existsSync, fchmodSync, fstatSync, fsyncSync, linkSync, lstatSync, openSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync, type BigIntStats } from 'node:fs'
import { join } from 'node:path'
import {
  PROJECT_DETAIL_TEXT_LIMIT,
  type HardwareDraft, type ProjectDetails, type ProjectDetailsPatch, type ProjectDetailsSaveResult, type ProjectDetailsSnapshot,
} from './project-details.js'

export type { HardwareDraft, ProjectDetails, ProjectDetailsPatch } from './project-details.js'
export { readProjectClockInputs, readProjectClockSnapshot } from '@agent-desktop/desktop-host/knowledge'

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export function projectConfigPath(projectRoot: string): string {
  return join(projectRoot, 'mcustudio.json')
}

type DetailFields<T> = { [K in keyof T]: T[K] extends boolean ? 'boolean' : number }

const HARDWARE_FIELDS: DetailFields<HardwareDraft> = {
  part: PROJECT_DETAIL_TEXT_LIMIT,
  packageName: PROJECT_DETAIL_TEXT_LIMIT,
}

interface LegacyHardwareDraft {
  part: string
  packageName: string
  board: string
  note: string
  wire: boolean
  target: boolean
}

/** 旧版 6 字段硬件对象只做读取兼容；下一次保存会收敛为 2 字段。 */
const LEGACY_HARDWARE_FIELDS: DetailFields<LegacyHardwareDraft> = {
  part: PROJECT_DETAIL_TEXT_LIMIT,
  packageName: PROJECT_DETAIL_TEXT_LIMIT,
  board: PROJECT_DETAIL_TEXT_LIMIT,
  note: 1024,
  wire: 'boolean',
  target: 'boolean',
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (!isRecord(value)) return false
  const prototype: unknown = Object.getPrototypeOf(value)
  return prototype === Object.prototype || prototype === null
}

function readDraft<T>(input: unknown, fields: DetailFields<T>): T | undefined {
  const limits = Object.entries<number | 'boolean'>(fields)
  if (!isPlainRecord(input) || Reflect.ownKeys(input).length !== limits.length) return undefined
  const entries: Array<[string, string | boolean]> = []
  for (const [field, limit] of limits) {
    const value: unknown = Object.getOwnPropertyDescriptor(input, field)?.value
    if (limit === 'boolean') {
      if (typeof value !== 'boolean') return undefined
      entries.push([field, value])
    } else {
      // oxlint-disable-next-line no-control-regex -- 这些字段来自单行输入框。
      if (typeof value !== 'string' || value.length > limit || /[\u0000-\u001f\u007f]/u.test(value)) return undefined
      entries.push([field, value.trim()])
    }
  }
  return Object.fromEntries(entries) as T
}

function readHardware(input: unknown): HardwareDraft | undefined {
  const current = readDraft(input, HARDWARE_FIELDS)
  if (current !== undefined) return current
  const legacy = readDraft(input, LEGACY_HARDWARE_FIELDS)
  return legacy === undefined ? undefined : { part: legacy.part, packageName: legacy.packageName }
}

function detailsFrom(config: Record<string, unknown>): ProjectDetails {
  const hardware = readHardware(config['hardware'])
  return hardware === undefined ? {} : { hardware }
}

function validateDetailsPatch(input: unknown): ProjectDetailsPatch {
  if (isPlainRecord(input) && Reflect.ownKeys(input).length === 1) {
    const hardware = readHardware(Object.getOwnPropertyDescriptor(input, 'hardware')?.value)
    if (hardware !== undefined) return { hardware }
  }
  throw new Error('工程资料格式无效，请检查料号与封装。')
}

function sameFile(left: BigIntStats, right: BigIntStats): boolean {
  return left.dev === right.dev && left.ino === right.ino
}

function unchangedConfig(before: BigIntStats, current: BigIntStats): boolean {
  return current.isFile() && current.nlink === 1n && sameFile(before, current)
    && before.size === current.size && before.mtimeNs === current.mtimeNs && before.ctimeNs === current.ctimeNs
}

function configRevision(source: string | Buffer): string {
  return `sha256:${createHash('sha256').update(source).digest('hex')}`
}

function configDigest(path: string): string | null {
  const file = lstatSync(path, { bigint: true, throwIfNoEntry: false })
  if (file === undefined) return null
  if (!file.isFile() || file.nlink !== 1n) throw new Error('mcustudio.json 不是工程根目录中的普通文件。')
  return configRevision(readFileSync(path))
}

function readDetailsConfig(projectRoot: string, allowCreate = false) {
  const root = realpathSync.native(projectRoot)
  const directory = lstatSync(root, { bigint: true })
  if (!directory.isDirectory()) throw new Error('工程根目录不可用。')
  const path = projectConfigPath(root)
  const file = lstatSync(path, { bigint: true, throwIfNoEntry: false })
  if (file === undefined) {
    if (!allowCreate) throw new Error('工程未登记资料。')
    const config: Record<string, unknown> = { schemaVersion: 1 }
    return { root, directory, path, file, source: JSON.stringify(config), config }
  }
  if (!file.isFile() || file.nlink !== 1n) throw new Error('mcustudio.json 必须是工程根目录中的普通文件。')

  const fd = openSync(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0))
  let source: string
  try {
    if (!unchangedConfig(file, fstatSync(fd, { bigint: true }))) throw new Error('mcustudio.json 已变更，请重试。')
    const bytes = readFileSync(fd)
    if (!isUtf8(bytes)) throw new Error('mcustudio.json 必须使用 UTF-8 编码。')
    if (!unchangedConfig(file, fstatSync(fd, { bigint: true }))) throw new Error('mcustudio.json 已变更，请重试。')
    source = bytes.toString('utf8')
  } finally {
    closeSync(fd)
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(source) as unknown
  } catch {
    throw new Error('mcustudio.json is not valid JSON')
  }
  if (!isRecord(parsed)) throw new Error('mcustudio.json 顶层必须是对象')
  const schemaVersion = parsed['schemaVersion']
  if (schemaVersion !== undefined && schemaVersion !== 1) {
    throw new Error(`不支持的 mcustudio.json schemaVersion：${String(schemaVersion)}`)
  }
  return { root, directory, path, file, source, config: parsed }
}

/** 资料与修订号来自同一次读取。null 表示打开时还没有配置文件。 */
export function readProjectDetailsSnapshot(root: string): ProjectDetailsSnapshot {
  try {
    const current = readDetailsConfig(root, true)
    return {
      details: detailsFrom(current.config),
      detailsRevision: current.file === undefined ? null : configRevision(current.source),
    }
  } catch {
    return { details: {} }
  }
}

/** 缺少或无法读取的工程资料显示为空。 */
export function readProjectDetails(root: string): ProjectDetails {
  return readProjectDetailsSnapshot(root).details
}

// Node's JSON reviver exposes the numeric source so future config fields keep their full precision.
const losslessJson = JSON as JSON & {
  parse(source: string, reviver: (key: string, value: unknown, context: { source?: string }) => unknown): unknown
  rawJSON(source: string): unknown
}

/** 只更新硬件资料节。调用者提供已登记的工程根，失败通过异常报告。 */
export function saveProjectDetails(root: string, input: unknown, expectedRevision?: string | null): ProjectDetailsSaveResult {
  const patch = validateDetailsPatch(input)
  const current = readDetailsConfig(root, true)
  const revision = current.file === undefined ? null : configRevision(current.source)
  const stale = (): Error => new Error('mcustudio.json 已变更，请重新读取工程资料后保存。')
  if (expectedRevision !== undefined && expectedRevision !== revision) throw stale()
  const previousDetails = detailsFrom(current.config)
  if (JSON.stringify(current.config['hardware']) === JSON.stringify(patch.hardware)) {
    return expectedRevision === undefined ? previousDetails : { ...previousDetails, detailsRevision: revision }
  }

  const preserved = losslessJson.parse(current.source, (_key: string, value: unknown, context: { source?: string }) => (
    typeof value === 'number' && context.source !== undefined ? losslessJson.rawJSON(context.source) : value
  )) as Record<string, unknown>
  const next = `${JSON.stringify({ ...preserved, hardware: patch.hardware }, null, 2)}\n`
  const assertCurrent = (): void => {
    const directory = lstatSync(current.root, { bigint: true })
    const file = lstatSync(current.path, { bigint: true, throwIfNoEntry: false })
    const fileMatches = current.file === undefined ? file === undefined : file !== undefined && unchangedConfig(current.file, file)
    if (!directory.isDirectory() || !sameFile(current.directory, directory) || !fileMatches) {
      throw new Error('工程目录或 mcustudio.json 已变更，请重新读取后重试。')
    }
    if (expectedRevision !== undefined && configDigest(current.path) !== expectedRevision) throw stale()
  }

  assertCurrent()
  const temporary = join(current.root, `.mcustudio-${randomUUID()}.tmp`)
  const mode = current.file === undefined ? 0o666 : Number(current.file.mode & 0o777n)
  const fd = openSync(temporary, 'wx', mode)
  try {
    try {
      if (process.platform !== 'win32') fchmodSync(fd, mode)
      writeFileSync(fd, next, 'utf8')
      fsyncSync(fd)
    } finally {
      closeSync(fd)
    }
    assertCurrent()
    if (current.file === undefined) {
      // Publish exclusively, so concurrent creation cannot be overwritten.
      linkSync(temporary, current.path)
      rmSync(temporary)
    } else {
      renameSync(temporary, current.path)
    }
  } catch (error) {
    try { rmSync(temporary, { force: true }) } catch { /* Preserve the write failure. */ }
    throw error
  }
  return {
    ...previousDetails, ...patch,
    ...(expectedRevision === undefined ? {} : { detailsRevision: configRevision(next) }),
  }
}

/** 原子写入完整工程描述；调用者提供的预览摘要必须仍匹配当前文件。 */
export function saveProjectConfig(
  projectRoot: string,
  input: unknown,
  options: { readonly expectedSha256?: string | null } = {},
): Record<string, unknown> {
  if (!isPlainRecord(input)) throw new Error('mcustudio.json 顶层必须是对象。')
  if (input['schemaVersion'] !== 1) throw new Error('mcustudio.json schemaVersion 必须为 1。')
  if (readHardware(input['hardware']) === undefined) throw new Error('mcustudio.json hardware 必须是 {part, packageName}。')
  const current = readDetailsConfig(projectRoot, true)
  const expected = options.expectedSha256
  const assertExpected = (): void => {
    if (expected === undefined) return
    if (configDigest(current.path) !== expected) {
      throw new Error('mcustudio.json 已变化，预览过期；请重新导入。')
    }
  }
  assertExpected()
  const next = `${JSON.stringify(input, null, 2)}\n`
  const assertCurrent = (): void => {
    const directory = lstatSync(current.root, { bigint: true })
    const file = lstatSync(current.path, { bigint: true, throwIfNoEntry: false })
    const fileMatches = current.file === undefined ? file === undefined : file !== undefined && unchangedConfig(current.file, file)
    if (!directory.isDirectory() || !sameFile(current.directory, directory) || !fileMatches) {
      throw new Error('工程目录或 mcustudio.json 已变更，请重新读取后重试。')
    }
    assertExpected()
  }

  assertCurrent()
  const temporary = join(current.root, `.mcustudio-${randomUUID()}.tmp`)
  const mode = current.file === undefined ? 0o666 : Number(current.file.mode & 0o777n)
  const fd = openSync(temporary, 'wx', mode)
  try {
    try {
      if (process.platform !== 'win32') fchmodSync(fd, mode)
      writeFileSync(fd, next, 'utf8')
      fsyncSync(fd)
    } finally {
      closeSync(fd)
    }
    assertCurrent()
    if (current.file === undefined) {
      linkSync(temporary, current.path)
      rmSync(temporary)
    } else {
      renameSync(temporary, current.path)
    }
  } catch (error) {
    try { rmSync(temporary, { force: true }) } catch { /* Preserve the write failure. */ }
    throw error
  }
  return input
}

export interface ProjectKnowledgePin {
  readonly skillId: string
  readonly version: string
  readonly contentFingerprint: string
}

const KNOWLEDGE_SKILL_ID = /^kb-(?:mcu|motor|display|sensor|power|rf|board|protocol)-[a-z0-9]+(?:-[a-z0-9]+)+$/u
const KNOWLEDGE_VERSION = /^[0-9][0-9A-Za-z._+-]{0,63}$/u
const KNOWLEDGE_FINGERPRINT = /^sha256:[a-f0-9]{64}$/u

function parseProjectKnowledgePins(value: unknown, path: string): readonly ProjectKnowledgePin[] {
  if (!Array.isArray(value)) throw new Error(`${path} 必须是数组。`)
  const ids = new Set<string>()
  return value.map((row, index) => {
    if (!isPlainRecord(row) || Reflect.ownKeys(row).length !== 3) throw new Error(`${path}[${index}] 格式无效。`)
    const skillId = Object.getOwnPropertyDescriptor(row, 'skillId')?.value
    const version = Object.getOwnPropertyDescriptor(row, 'version')?.value
    const contentFingerprint = Object.getOwnPropertyDescriptor(row, 'contentFingerprint')?.value
    if (typeof skillId !== 'string' || !KNOWLEDGE_SKILL_ID.test(skillId)
      || typeof version !== 'string' || !KNOWLEDGE_VERSION.test(version)
      || typeof contentFingerprint !== 'string' || !KNOWLEDGE_FINGERPRINT.test(contentFingerprint)) {
      throw new Error(`${path}[${index}] 字段无效。`)
    }
    if (ids.has(skillId)) throw new Error(`${path} 包含重复 skillId：${skillId}`)
    ids.add(skillId)
    return { skillId, version, contentFingerprint }
  })
}

/** 读取工程锁；文件缺失视为空锁，格式错误失败关闭。 */
export function readProjectKnowledgePins(root: string): readonly ProjectKnowledgePin[] {
  if (!existsSync(projectConfigPath(root))) return []
  const current = readDetailsConfig(root)
  return parseProjectKnowledgePins(current.config['knowledgeSkills'] ?? [], 'mcustudio.json:knowledgeSkills')
}

/** 原子写入工程锁，保留 mcustudio.json 其他字段。 */
export function saveProjectKnowledgePins(root: string, pins: readonly ProjectKnowledgePin[], expected?: readonly ProjectKnowledgePin[]): readonly ProjectKnowledgePin[] {
  const checked = parseProjectKnowledgePins(pins, 'knowledgeSkills')
  const current = readDetailsConfig(root, true)
  if (expected !== undefined) {
    const previous = parseProjectKnowledgePins(current.config['knowledgeSkills'] ?? [], 'mcustudio.json:knowledgeSkills')
    if (JSON.stringify(previous) !== JSON.stringify(expected)) throw new Error('工程知识锁已变更，请重新读取后重试。')
    if (checked.length > 0) {
      const hardware = current.config['hardware']
      if (!isPlainRecord(hardware) || typeof hardware['part'] !== 'string' || hardware['part'].trim() === ''
        || typeof hardware['packageName'] !== 'string' || hardware['packageName'].trim() === '') {
        throw new Error('请先设置工程的 MCU 料号与封装。')
      }
    }
  }
  const preserved = losslessJson.parse(current.source, (_key: string, value: unknown, context: { source?: string }) => (
    typeof value === 'number' && context.source !== undefined ? losslessJson.rawJSON(context.source) : value
  )) as Record<string, unknown>
  const next = `${JSON.stringify({ ...preserved, knowledgeSkills: checked }, null, 2)}\n`
  const assertCurrent = (): void => {
    const directory = lstatSync(current.root, { bigint: true })
    const file = lstatSync(current.path, { bigint: true, throwIfNoEntry: false })
    const fileMatches = current.file === undefined ? file === undefined : file !== undefined && unchangedConfig(current.file, file)
    if (!directory.isDirectory() || !sameFile(current.directory, directory) || !fileMatches) {
      throw new Error('工程目录或 mcustudio.json 已变更，请重新读取后重试。')
    }
  }
  assertCurrent()
  const temporary = join(current.root, `.mcustudio-${randomUUID()}.tmp`)
  const mode = current.file === undefined ? 0o666 : Number(current.file.mode & 0o777n)
  const fd = openSync(temporary, 'wx', mode)
  try {
    try {
      if (process.platform !== 'win32') fchmodSync(fd, mode)
      writeFileSync(fd, next, 'utf8')
      fsyncSync(fd)
    } finally {
      closeSync(fd)
    }
    assertCurrent()
    if (current.file === undefined) {
      linkSync(temporary, current.path)
      rmSync(temporary)
    } else {
      renameSync(temporary, current.path)
    }
  } catch (error) {
    try { rmSync(temporary, { force: true }) } catch { /* Preserve the write failure. */ }
    throw error
  }
  return checked
}
