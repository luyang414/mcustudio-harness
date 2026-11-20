/**
 * 工程入口：读取并校验工程根的 `mcustudio.json`。
 *
 * 共享配置包含构建定义和用户登记的工程资料，不授予任何权限，也不包含本机工具路径。
 * 本机路径、工具身份与环境值属于本机绑定，由 `local-binding.ts` 解析并登记到
 * 操作 Host；两者都不来自页面。
 */
import { isUtf8 } from 'node:buffer'
import { createHash, randomUUID } from 'node:crypto'
import { closeSync, constants, existsSync, fchmodSync, fstatSync, fsyncSync, lstatSync, openSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync, type BigIntStats } from 'node:fs'
import { join } from 'node:path'
import {
  PROJECT_DETAIL_LONG_TEXT_LIMIT, PROJECT_DETAIL_TEXT_LIMIT,
  type DeclarationDraft, type HardwareDraft, type ProjectDetails, type ProjectDetailsPatch,
} from './project-details.js'

export type { DeclarationDraft, HardwareDraft, ProjectDetails, ProjectDetailsPatch } from './project-details.js'

export interface ProjectBuildConfig {
  id: string
  revision: number
  displayName: string
  entryType: 'makefile'
  entryPath: string
  workdir: string
  target: string
  toolchain: 'gcc'
}

export interface ProjectConfig {
  schemaVersion: 1
  displayName: string
  defaultBuildConfigId: string
  buildConfigs: ProjectBuildConfig[]
  /** 配置文件内容的 SHA-256；配置修订变化时它必然变化。 */
  fileDigest: string
}

export type ProjectConfigErrorCode = 'missing' | 'invalid' | 'unsupported'

export type ProjectConfigResult =
  | { ok: true; config: ProjectConfig }
  | { ok: false; code: ProjectConfigErrorCode; error: string }

const ID = /^[A-Za-z0-9._-]{1,64}$/u
const TARGET = /^[A-Za-z0-9._-]{1,64}$/u

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function text(value: unknown, limit = 256): string | undefined {
  if (typeof value !== 'string') return undefined
  const trimmed = value.trim()
  return trimmed === '' || trimmed.length > limit ? undefined : trimmed
}

function relativePath(value: unknown): string | undefined {
  const candidate = text(value, 512)
  if (candidate === undefined) return undefined
  if (candidate.startsWith('/') || candidate.startsWith('\\') || /^[A-Za-z]:[\\/]/u.test(candidate)) return undefined
  const segments = candidate.split(/[\\/]/u)
  if (segments.some(segment => segment === '..' || segment === '')) return undefined
  return segments.join('\\')
}

/** 纯解析：测试与正式读取共用同一套字段校验。 */
export function parseProjectConfig(source: string): ProjectConfigResult {
  let parsed: unknown
  try {
    parsed = JSON.parse(source) as unknown
  } catch {
    return { ok: false, code: 'invalid', error: 'mcustudio.json is not valid JSON' }
  }
  return validateProjectConfig(parsed, source)
}

function validateProjectConfig(parsed: unknown, source: string): ProjectConfigResult {
  if (!isRecord(parsed)) return { ok: false, code: 'invalid', error: 'mcustudio.json must be an object' }
  const schemaVersion = parsed['schemaVersion']
  if (schemaVersion !== 1) {
    return { ok: false, code: 'unsupported', error: `unsupported mcustudio.json schemaVersion: ${String(schemaVersion)}` }
  }
  const displayName = text(parsed['displayName'], 128) ?? '未命名工程'
  const defaultBuildConfigId = text(parsed['defaultBuildConfigId'], 64)
  if (defaultBuildConfigId === undefined || !ID.test(defaultBuildConfigId)) {
    return { ok: false, code: 'invalid', error: 'defaultBuildConfigId is required' }
  }
  if (!Array.isArray(parsed['buildConfigs']) || parsed['buildConfigs'].length === 0) {
    return { ok: false, code: 'invalid', error: 'buildConfigs must be a non-empty array' }
  }
  const buildConfigs: ProjectBuildConfig[] = []
  for (const entry of parsed['buildConfigs']) {
    if (!isRecord(entry)) return { ok: false, code: 'invalid', error: 'buildConfigs entries must be objects' }
    const id = text(entry['id'], 64)
    if (id === undefined || !ID.test(id)) return { ok: false, code: 'invalid', error: 'buildConfigs[].id is invalid' }
    if (buildConfigs.some(config => config.id === id)) return { ok: false, code: 'invalid', error: `duplicate build config id: ${id}` }
    const revision = entry['revision']
    if (!Number.isSafeInteger(revision) || (revision as number) < 1) {
      return { ok: false, code: 'invalid', error: `build config ${id} has an invalid revision` }
    }
    const entryType = entry['entryType']
    if (entryType !== 'makefile') {
      return { ok: false, code: 'unsupported', error: `build config ${id} uses an unsupported entryType` }
    }
    const entryPath = relativePath(entry['entryPath'])
    if (entryPath === undefined) return { ok: false, code: 'invalid', error: `build config ${id} has an invalid entryPath` }
    const workdir = relativePath(entry['workdir'])
    if (workdir === undefined) return { ok: false, code: 'invalid', error: `build config ${id} has an invalid workdir` }
    const target = text(entry['target'], 64)
    if (target === undefined || !TARGET.test(target)) return { ok: false, code: 'invalid', error: `build config ${id} has an invalid target` }
    const toolchain = entry['toolchain']
    if (toolchain !== 'gcc') return { ok: false, code: 'unsupported', error: `build config ${id} uses an unsupported toolchain` }
    buildConfigs.push({
      id,
      revision: revision as number,
      displayName: text(entry['displayName'], 128) ?? id,
      entryType: 'makefile',
      entryPath,
      workdir,
      target,
      toolchain: 'gcc',
    })
  }
  if (!buildConfigs.some(config => config.id === defaultBuildConfigId)) {
    return { ok: false, code: 'invalid', error: 'defaultBuildConfigId must reference a declared build config' }
  }
  return {
    ok: true,
    config: {
      schemaVersion: 1,
      displayName,
      defaultBuildConfigId,
      buildConfigs,
      fileDigest: createHash('sha256').update(source, 'utf8').digest('hex'),
    },
  }
}

export function projectConfigPath(projectRoot: string): string {
  return join(projectRoot, 'mcustudio.json')
}

/** 读工程配置；缺失与不可读分开报告，页面据此给出具体缺项。 */
export function readProjectConfig(projectRoot: string): ProjectConfigResult {
  const path = projectConfigPath(projectRoot)
  if (!existsSync(path)) return { ok: false, code: 'missing', error: 'mcustudio.json is missing from the project root' }
  try {
    return parseProjectConfig(readFileSync(path, 'utf8'))
  } catch (error) {
    return { ok: false, code: 'invalid', error: error instanceof Error ? error.message : 'mcustudio.json is unreadable' }
  }
}

type DetailFields<T> = { [K in keyof T]: T[K] extends boolean ? 'boolean' : number }

const HARDWARE_FIELDS: DetailFields<HardwareDraft> = {
  part: PROJECT_DETAIL_TEXT_LIMIT,
  packageName: PROJECT_DETAIL_TEXT_LIMIT,
  board: PROJECT_DETAIL_TEXT_LIMIT,
  note: PROJECT_DETAIL_LONG_TEXT_LIMIT,
  wire: 'boolean',
  target: 'boolean',
}

const DECLARATION_FIELDS: DetailFields<DeclarationDraft> = {
  sdk: PROJECT_DETAIL_TEXT_LIMIT,
  hal: PROJECT_DETAIL_TEXT_LIMIT,
  pack: PROJECT_DETAIL_TEXT_LIMIT,
  macros: PROJECT_DETAIL_LONG_TEXT_LIMIT,
  note: PROJECT_DETAIL_LONG_TEXT_LIMIT,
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

function detailsFrom(config: Record<string, unknown>): ProjectDetails {
  const hardware = readDraft(config['hardware'], HARDWARE_FIELDS)
  const declaration = readDraft(config['declaration'], DECLARATION_FIELDS)
  return {
    ...(hardware === undefined ? {} : { hardware }),
    ...(declaration === undefined ? {} : { declaration }),
  }
}

function validateDetailsPatch(input: unknown): ProjectDetailsPatch {
  if (isPlainRecord(input) && Reflect.ownKeys(input).length === 1) {
    const hardware = readDraft(Object.getOwnPropertyDescriptor(input, 'hardware')?.value, HARDWARE_FIELDS)
    if (hardware !== undefined) return { hardware }
    const declaration = readDraft(Object.getOwnPropertyDescriptor(input, 'declaration')?.value, DECLARATION_FIELDS)
    if (declaration !== undefined) return { declaration }
  }
  throw new Error('工程资料格式无效，请检查字段及长度。')
}

function sameFile(left: BigIntStats, right: BigIntStats): boolean {
  return left.dev === right.dev && left.ino === right.ino
}

function unchangedConfig(before: BigIntStats, current: BigIntStats): boolean {
  return current.isFile() && current.nlink === 1n && sameFile(before, current)
    && before.size === current.size && before.mtimeNs === current.mtimeNs && before.ctimeNs === current.ctimeNs
}

function readDetailsConfig(projectRoot: string) {
  const root = realpathSync.native(projectRoot)
  const directory = lstatSync(root, { bigint: true })
  if (!directory.isDirectory()) throw new Error('工程根目录不可用。')
  const path = projectConfigPath(root)
  const file = lstatSync(path, { bigint: true })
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
  const result = validateProjectConfig(parsed, source)
  if (!result.ok) throw new Error(result.error)
  return { root, directory, path, file, source, config: parsed as Record<string, unknown> }
}

/** 缺少或无法读取的工程资料显示为空，构建配置错误由原入口报告。 */
export function readProjectDetails(root: string): ProjectDetails {
  try {
    return detailsFrom(readDetailsConfig(root).config)
  } catch {
    return {}
  }
}

// Node's JSON reviver exposes the numeric source so future config fields keep their full precision.
const losslessJson = JSON as JSON & {
  parse(source: string, reviver: (key: string, value: unknown, context: { source?: string }) => unknown): unknown
  rawJSON(source: string): unknown
}

/** 只更新一个资料节。调用者提供已登记的工程根，失败通过异常报告。 */
export function saveProjectDetails(root: string, input: unknown): ProjectDetails {
  const patch = validateDetailsPatch(input)
  const current = readDetailsConfig(root)
  const key = patch.hardware === undefined ? 'declaration' : 'hardware'
  const previousDetails = detailsFrom(current.config)
  if (JSON.stringify(previousDetails[key]) === JSON.stringify(patch[key])) return previousDetails

  const preserved = losslessJson.parse(current.source, (_key: string, value: unknown, context: { source?: string }) => (
    typeof value === 'number' && context.source !== undefined ? losslessJson.rawJSON(context.source) : value
  )) as Record<string, unknown>
  const next = `${JSON.stringify({ ...preserved, ...patch }, null, 2)}\n`
  const assertCurrent = (): void => {
    const directory = lstatSync(current.root, { bigint: true })
    if (!directory.isDirectory() || !sameFile(current.directory, directory)
      || !unchangedConfig(current.file, lstatSync(current.path, { bigint: true }))) {
      throw new Error('工程目录或 mcustudio.json 已变更，请重新读取后重试。')
    }
  }

  assertCurrent()
  const temporary = join(current.root, `.mcustudio-${randomUUID()}.tmp`)
  const mode = Number(current.file.mode & 0o777n)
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
    renameSync(temporary, current.path)
  } catch (error) {
    try { rmSync(temporary, { force: true }) } catch { /* Preserve the write failure. */ }
    throw error
  }
  return { ...previousDetails, ...patch }
}

/**
 * 工程配置修订：内容摘要变化时递增，避免把“文件改过”说成“配置修订未变”。
 * 状态保存在应用 `userData`，不写入共享的 `mcustudio.json`。
 */
export class ProjectConfigRevisions {
  private readonly revisions = new Map<string, { digest: string; revision: number }>()

  constructor(private readonly load: () => unknown = () => undefined, private readonly save: (value: unknown) => void = () => undefined) {
    const stored = load()
    if (!isRecord(stored)) return
    for (const [projectId, entry] of Object.entries(stored)) {
      if (!isRecord(entry)) continue
      const digest = entry['digest']
      const revision = entry['revision']
      if (typeof digest === 'string' && Number.isSafeInteger(revision) && (revision as number) >= 1) {
        this.revisions.set(projectId, { digest, revision: revision as number })
      }
    }
  }

  /** 返回该工程当前的配置修订；摘要变化时递增一次。 */
  revisionFor(projectId: string, digest: string): number {
    const existing = this.revisions.get(projectId)
    if (existing === undefined) {
      this.revisions.set(projectId, { digest, revision: 1 })
      this.persist()
      return 1
    }
    if (existing.digest === digest) return existing.revision
    const next = existing.revision + 1
    this.revisions.set(projectId, { digest, revision: next })
    this.persist()
    return next
  }

  private persist(): void {
    this.save(Object.fromEntries(this.revisions))
  }
}
