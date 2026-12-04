/**
 * 工程知识锁与会话快照。
 *
 * 工程只在 `mcustudio.json` 保存 `knowledgeSkills[]`；会话快照在创建/领取时捕获，
 * 后续切版本或料号不改旧会话。这里只读取工程锁，不写 `mcustudio.json`（写入由桌面主进程负责）。
 */
import { isUtf8 } from 'node:buffer'
import { createHash } from 'node:crypto'
import { closeSync, constants, existsSync, fstatSync, lstatSync, openSync, readFileSync, readSync, realpathSync, type BigIntStats } from 'node:fs'
import { join, resolve } from 'node:path'
import type { KnowledgeSkillEntry, KnowledgeSkillStore } from './skill-store.js'
import { KNOWLEDGE_SKILL_ID, KNOWLEDGE_VERSION } from './skill-store.js'
import type { ClockInputs } from './view-reader.js'

export const KNOWLEDGE_SNAPSHOT_FORMAT = 'mcu-knowledge-snapshot/0.1'
export const KNOWLEDGE_SNAPSHOT_METADATA = 'desktop.knowledge.snapshot'
export const KNOWLEDGE_SNAPSHOT_PROBLEM_METADATA = 'desktop.knowledge.snapshot-error'
const SHA = /^sha256:[a-f0-9]{64}$/u

export interface KnowledgeTarget {
  readonly domain: string
  readonly vendor: string
  readonly subject: string
}

export interface KnowledgeSkillPin {
  readonly skillId: string
  readonly version: string
  readonly contentFingerprint: string
}

export interface KnowledgeProjectLock {
  readonly status: 'locked' | 'unbound' | 'invalid'
  readonly sourceMissing?: true
  readonly part?: string
  readonly packageName?: string
  readonly targets: readonly KnowledgeTarget[]
  readonly skills: readonly KnowledgeSkillPin[]
  readonly problem?: string
}

export interface KnowledgeSnapshot {
  readonly format: typeof KNOWLEDGE_SNAPSHOT_FORMAT
  readonly capturedAt: string
  readonly part?: string
  readonly packageName?: string
  readonly targets: readonly KnowledgeTarget[]
  readonly skills: readonly KnowledgeSkillPin[]
}

export interface ProjectLockReadOptions {
  /** Test seam for an atomic save between `lstat` and `open`. */
  readonly testHooks?: { readonly afterLstat?: () => void }
}

export interface ResolvedKnowledgeSnapshot {
  readonly entries: readonly KnowledgeSkillEntry[]
  readonly paths: readonly string[]
  readonly problems: readonly string[]
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value)

function pinAt(value: unknown, index: number): KnowledgeSkillPin {
  if (!isRecord(value) || typeof value['skillId'] !== 'string' || !KNOWLEDGE_SKILL_ID.test(value['skillId'])
    || typeof value['version'] !== 'string' || !KNOWLEDGE_VERSION.test(value['version'])
    || typeof value['contentFingerprint'] !== 'string' || !SHA.test(value['contentFingerprint'])) {
    throw new Error(`invalid knowledgeSkills[${index}]`)
  }
  return {
    skillId: value['skillId'],
    version: value['version'],
    contentFingerprint: value['contentFingerprint'],
  }
}

function targetAt(value: unknown): KnowledgeTarget | undefined {
  if (!isRecord(value) || typeof value['domain'] !== 'string' || value['domain'] === ''
    || typeof value['vendor'] !== 'string' || value['vendor'] === ''
    || typeof value['subject'] !== 'string' || value['subject'] === '') return undefined
  return { domain: value['domain'], vendor: value['vendor'], subject: value['subject'] }
}

/** 与桌面 project-config 的读取边界一致：普通文件、UTF-8、schemaVersion 1。 */
export function readProjectConfig(workspaceRoot: string, options: ProjectLockReadOptions = {}): { value?: Record<string, unknown>; missing?: true; problem?: string } {
  let root: string
  try {
    root = realpathSync.native(resolve(workspaceRoot))
    if (!lstatSync(root, { bigint: true }).isDirectory()) return { problem: '工程根目录不可用。' }
  } catch (error) {
    return { problem: `工程根目录不可用: ${error instanceof Error ? error.message : String(error)}` }
  }
  const file = join(root, 'mcustudio.json')
  let info: BigIntStats | undefined
  try {
    info = lstatSync(file, { bigint: true, throwIfNoEntry: false })
  } catch (error) {
    return { problem: `mcustudio.json 不可读: ${error instanceof Error ? error.message : String(error)}` }
  }
  if (info === undefined) return { missing: true }
  if (!info.isFile() || info.nlink !== 1n) return { problem: 'mcustudio.json 必须是工程根目录中的普通文件。' }
  let fd: number | undefined
  try {
    options.testHooks?.afterLstat?.()
    fd = openSync(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0))
    const before = fstatSync(fd, { bigint: true })
    if (!unchangedConfig(info, before)) return { problem: 'mcustudio.json 已变更，请重试。' }
    const bytes = readFileSync(fd)
    const after = fstatSync(fd, { bigint: true })
    if (!unchangedConfig(info, after)) return { problem: 'mcustudio.json 已变更，请重试。' }
    if (!isUtf8(bytes)) return { problem: 'mcustudio.json 必须使用 UTF-8 编码。' }
    const value: unknown = JSON.parse(bytes.toString('utf8'))
    if (!isRecord(value)) return { problem: 'mcustudio.json 顶层必须是对象' }
    if (value['schemaVersion'] !== undefined && value['schemaVersion'] !== 1) {
      return { problem: `不支持的 mcustudio.json schemaVersion：${String(value['schemaVersion'])}` }
    }
    return { value }
  } catch (error) {
    return { problem: `mcustudio.json 不可读: ${error instanceof Error ? error.message : String(error)}` }
  } finally {
    if (fd !== undefined) closeSync(fd)
  }
}

function sameFile(left: BigIntStats, right: BigIntStats): boolean {
  return left.dev === right.dev && left.ino === right.ino
}

function unchangedConfig(initial: BigIntStats, current: BigIntStats): boolean {
  return current.isFile() && current.nlink === 1n && sameFile(initial, current)
    && initial.size === current.size && initial.mtimeNs === current.mtimeNs && initial.ctimeNs === current.ctimeNs
}

function projectClockInputs(clock: unknown, part: string, packageName: string): ClockInputs | undefined {
  if (!isRecord(clock) || clock['format'] !== 'mcu-clock-config/1' || clock['part'] !== part || clock['packageName'] !== packageName) return undefined
  const rawValues = clock['values']
  if (!isRecord(rawValues)) return undefined
  const values: Array<[string, string | number]> = []
  for (const [key, value] of Object.entries(rawValues)) {
    if (key === '' || (typeof value !== 'string' && (typeof value !== 'number' || !Number.isFinite(value)))) return undefined
    values.push([key, value])
  }
  return { format: 'mcu-clock-config/1', part, packageName, values: Object.fromEntries(values) }
}

/** Read the inputs and their revision from the same bytes of mcustudio.json. */
export function readProjectClockSnapshot(workspaceRoot: string, part: string, packageName: string): {
  readonly inputs: ClockInputs | undefined
  readonly revision: string | null
} {
  const config = readProjectConfig(workspaceRoot).value
  const clock = config?.['clock']
  if (clock === undefined) return { inputs: undefined, revision: null }

  const hardware = config?.['hardware']
  const configuredPart = isRecord(hardware) ? hardware['part'] : undefined
  const configuredPackage = isRecord(hardware) ? hardware['packageName'] : undefined
  const targetMatches = (hardware === undefined || isRecord(hardware))
    && (configuredPart === undefined || (typeof configuredPart === 'string' && configuredPart.trim() === part))
    && (configuredPackage === undefined || (typeof configuredPackage === 'string' && configuredPackage.trim() === packageName))
  const revision = createHash('sha256').update(JSON.stringify({ configuredPart, configuredPackage, targetMatches, clock })).digest('hex')
  return { inputs: targetMatches ? projectClockInputs(clock, part, packageName) : undefined, revision: `sha256:${revision}` }
}

export function readProjectClockInputs(workspaceRoot: string, part: string, packageName: string): ClockInputs | undefined {
  return readProjectClockSnapshot(workspaceRoot, part, packageName).inputs
}

/** 读取工程锁；缺文件或空锁返回 unbound，格式错误失败关闭。 */
export function readProjectKnowledgeLock(workspaceRoot: string, options: ProjectLockReadOptions = {}): KnowledgeProjectLock {
  const config = readProjectConfig(workspaceRoot, options)
  if (config.problem !== undefined) {
    return { status: 'invalid', targets: [], skills: [], problem: config.problem }
  }
  if (config.missing === true) return { status: 'unbound', sourceMissing: true, targets: [], skills: [] }
  const value = config.value!
  if (value['hardware'] !== undefined && !isRecord(value['hardware'])) {
    return { status: 'invalid', targets: [], skills: [], problem: 'hardware must be an object' }
  }
  const hardware = isRecord(value['hardware']) ? value['hardware'] : undefined
  for (const field of ['part', 'packageName']) {
    if (hardware?.[field] !== undefined && (typeof hardware[field] !== 'string' || hardware[field].length > 256
      // oxlint-disable-next-line no-control-regex -- 这些字段来自单行输入框。
      || /[\u0000-\u001f\u007f]/u.test(hardware[field]))) {
      return { status: 'invalid', targets: [], skills: [], problem: `hardware.${field} is invalid` }
    }
  }
  const part = typeof hardware?.['part'] === 'string' && hardware['part'].trim() !== '' ? hardware['part'] : undefined
  const packageName = typeof hardware?.['packageName'] === 'string' && hardware['packageName'].trim() !== ''
    ? hardware['packageName'] : undefined
  if (value['knowledgeTargets'] !== undefined && !Array.isArray(value['knowledgeTargets'])) {
    return { status: 'invalid', targets: [], skills: [], problem: 'knowledgeTargets must be an array' }
  }
  const targets: KnowledgeTarget[] = []
  for (const [index, row] of (Array.isArray(value['knowledgeTargets']) ? value['knowledgeTargets'] : []).entries()) {
    const target = targetAt(row)
    if (target === undefined) {
      return { status: 'invalid', targets: [], skills: [], problem: `invalid knowledgeTargets[${index}]` }
    }
    targets.push(target)
  }
  if (value['knowledgeSkills'] !== undefined && !Array.isArray(value['knowledgeSkills'])) {
    return { status: 'invalid', targets, skills: [], problem: 'knowledgeSkills must be an array' }
  }
  let skills: KnowledgeSkillPin[]
  try {
    skills = Array.isArray(value['knowledgeSkills']) ? value['knowledgeSkills'].map(pinAt) : []
  } catch (error) {
    return { status: 'invalid', targets, skills: [], problem: error instanceof Error ? error.message : String(error) }
  }
  const ids = new Set<string>()
  for (const skill of skills) {
    if (ids.has(skill.skillId)) {
      return { status: 'invalid', targets, skills: [], problem: `duplicate knowledge skill: ${skill.skillId}` }
    }
    ids.add(skill.skillId)
  }
  if (skills.length === 0) return { status: 'unbound', ...(part === undefined ? {} : { part }), ...(packageName === undefined ? {} : { packageName }), targets, skills }
  if (part === undefined) return { status: 'invalid', targets, skills: [], problem: 'hardware.part is required for a knowledge lock' }
  if (packageName === undefined) return { status: 'invalid', targets, skills: [], problem: 'hardware.packageName is required for a knowledge lock' }
  return { status: 'locked', part, packageName, targets, skills }
}

/** 捕获会话快照；锁为空时保留空快照，锁无效时抛错。 */
export function captureKnowledgeSnapshot(workspaceRoot: string, capturedAt: string = new Date().toISOString()): KnowledgeSnapshot {
  return knowledgeSnapshotFromLock(readProjectKnowledgeLock(workspaceRoot), capturedAt)
}

export function knowledgeSnapshotFromLock(lock: KnowledgeProjectLock, capturedAt: string = new Date().toISOString()): KnowledgeSnapshot {
  if (lock.status === 'invalid') throw new Error(lock.problem ?? 'project knowledge lock is invalid')
  return {
    format: KNOWLEDGE_SNAPSHOT_FORMAT,
    capturedAt,
    ...(lock.part === undefined ? {} : { part: lock.part }),
    ...(lock.packageName === undefined ? {} : { packageName: lock.packageName }),
    targets: lock.targets,
    skills: lock.skills,
  }
}

/** 严格解析持久化快照；恢复会话时缺字段按 invalid 失败关闭。 */
export function parseKnowledgeSnapshot(value: unknown): KnowledgeSnapshot {
  if (!isRecord(value) || value['format'] !== KNOWLEDGE_SNAPSHOT_FORMAT
    || typeof value['capturedAt'] !== 'string' || value['capturedAt'] === '') {
    throw new Error('knowledge snapshot format is invalid')
  }
  if (value['part'] !== undefined && (typeof value['part'] !== 'string' || value['part'] === '')) {
    throw new Error('knowledge snapshot part is invalid')
  }
  if (value['packageName'] !== undefined && (typeof value['packageName'] !== 'string' || value['packageName'] === '')) {
    throw new Error('knowledge snapshot packageName is invalid')
  }
  if (!Array.isArray(value['targets'])) throw new Error('knowledge snapshot targets are missing')
  if (!Array.isArray(value['skills'])) throw new Error('knowledge snapshot skills are missing')
  const targets = value['targets'].map((row, index) => {
    const target = targetAt(row)
    if (target === undefined) throw new Error(`invalid knowledge snapshot targets[${index}]`)
    return target
  })
  const skills = value['skills'].map(pinAt)
  const part = typeof value['part'] === 'string' ? value['part'] : undefined
  const packageName = typeof value['packageName'] === 'string' ? value['packageName'] : undefined
  if (skills.length > 0 && (part === undefined || packageName === undefined)) {
    throw new Error('knowledge snapshot requires part and packageName for pinned skills')
  }
  const ids = new Set<string>()
  for (const skill of skills) {
    if (ids.has(skill.skillId)) throw new Error(`duplicate knowledge skill: ${skill.skillId}`)
    ids.add(skill.skillId)
  }
  return {
    format: KNOWLEDGE_SNAPSHOT_FORMAT,
    capturedAt: value['capturedAt'],
    ...(part === undefined ? {} : { part }),
    ...(packageName === undefined ? {} : { packageName }),
    targets,
    skills,
  }
}

/** 从会话 JSONL 头部读取快照元数据；恢复时先于 Pi 打开，供 Skill 目录注入。 */
export function readKnowledgeSnapshotFromSessionFile(file: string): { snapshot?: KnowledgeSnapshot; problem?: string } {
  if (!existsSync(file)) return {}
  let fd: number | undefined
  try {
    fd = openSync(file, 'r')
    const buffer = Buffer.alloc(2 * 1024 * 1024)
    const bytes = readSync(fd, buffer, 0, buffer.length, 0)
    const lines = buffer.subarray(0, bytes).toString('utf8').split(/\r?\n/u)
    for (let index = lines.length - 1; index >= 0; index -= 1) {
      const line = lines[index]
      if (line === undefined || !line.includes(KNOWLEDGE_SNAPSHOT_METADATA)) continue
      const entry: unknown = JSON.parse(line)
      if (!isRecord(entry) || entry['type'] !== 'custom' || entry['customType'] !== KNOWLEDGE_SNAPSHOT_METADATA) continue
      return { snapshot: parseKnowledgeSnapshot(entry['data']) }
    }
    return {}
  } catch (error) {
    return { problem: error instanceof Error ? error.message : String(error) }
  } finally {
    if (fd !== undefined) closeSync(fd)
  }
}

/** 按快照解析用户库；缺包/指纹不符只记录问题，不换版本。 */
export function resolveKnowledgeSnapshot(snapshot: KnowledgeSnapshot, store: KnowledgeSkillStore): ResolvedKnowledgeSnapshot {
  const entries: KnowledgeSkillEntry[] = []
  const paths: string[] = []
  const problems: string[] = []
  for (const pin of snapshot.skills) {
    const entry = store.get(pin.skillId, pin.version)
    if (entry === undefined) {
      problems.push(`skill is not installed: ${pin.skillId}@${pin.version}`)
      continue
    }
    if (entry.contentFingerprint !== pin.contentFingerprint) {
      problems.push(`skill fingerprint mismatch: ${pin.skillId}@${pin.version}`)
      continue
    }
    try {
      store.verify(entry)
    } catch (error) {
      problems.push(`${pin.skillId}@${pin.version}: ${error instanceof Error ? error.message : String(error)}`)
      continue
    }
    entries.push(entry)
    paths.push(store.directory(entry))
  }
  return { entries, paths, problems }
}
