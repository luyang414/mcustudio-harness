/**
 * 工程入口：读取并校验工程根的 `mcustudio.json`。
 *
 * 共享配置包含构建定义和用户登记的工程资料，不授予任何权限，也不包含本机工具路径。
 * 本机路径、工具身份与环境值属于本机绑定，由 `local-binding.ts` 解析并登记到
 * 操作 Host；两者都不来自页面。
 */
import { isUtf8 } from 'node:buffer'
import { createHash, randomUUID } from 'node:crypto'
import { closeSync, constants, fchmodSync, fstatSync, fsyncSync, linkSync, lstatSync, openSync, readdirSync, readFileSync, readSync, realpathSync, renameSync, rmSync, writeFileSync, type BigIntStats } from 'node:fs'
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { XMLParser, XMLValidator } from 'fast-xml-parser'
import { readCMakePresetGraph } from './cmake-build-config.js'
import { readIarProject } from './iar-build-config.js'
import { nativeOutput, nativeTarget, projectPath, readBuildInput, type BuildInputFile } from './native-build-paths.js'
import {
  PROJECT_DETAIL_LONG_TEXT_LIMIT, PROJECT_DETAIL_TEXT_LIMIT,
  type DeclarationDraft, type HardwareDraft, type ProjectDetails, type ProjectDetailsPatch,
} from './project-details.js'

export type { DeclarationDraft, HardwareDraft, ProjectDetails, ProjectDetailsPatch } from './project-details.js'

type BuildBackendPair =
  | { entryType: 'makefile'; toolchain: 'gcc' }
  | { entryType: 'keil-project'; toolchain: 'keil-mdk' }
  | { entryType: 'cmake-project'; toolchain: 'cmake-gcc' }
  | { entryType: 'iar-project'; toolchain: 'iar-ewarm' }

export type ProjectBuildConfig = {
  id: string
  revision: number
  displayName: string
  entryPath: string
  workdir: string
  target: string
} & BuildBackendPair

export interface ProjectConfig {
  schemaVersion: 1
  displayName: string
  defaultBuildConfigId: string
  buildConfigs: ProjectBuildConfig[]
  /** 配置文件内容的 SHA-256。 */
  fileDigest: string
}

export type ProjectConfigErrorCode = 'missing' | 'invalid' | 'unsupported'

export type ProjectConfigResult =
  | { ok: true; config: ProjectConfig }
  | { ok: false; code: ProjectConfigErrorCode; error: string }

const ID = /^[A-Za-z0-9._-]{1,64}$/u
const TARGET = /^[A-Za-z0-9._-]{1,64}$/u
const KEIL_TARGET = /^[^-\p{Cc}"][^\p{Cc}"]{0,127}$/u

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
    return { ok: false, code: 'invalid', error: 'mcustudio.json 不是合法 JSON' }
  }
  return validateProjectConfig(parsed, source)
}

function validateProjectConfig(parsed: unknown, source: string): ProjectConfigResult {
  if (!isRecord(parsed)) return { ok: false, code: 'invalid', error: 'mcustudio.json 顶层必须是对象' }
  const schemaVersion = parsed['schemaVersion']
  if (schemaVersion !== 1) {
    return { ok: false, code: 'unsupported', error: `不支持的 mcustudio.json schemaVersion：${String(schemaVersion)}` }
  }
  const displayName = text(parsed['displayName'], 128) ?? '未命名工程'
  if (!Object.hasOwn(parsed, 'defaultBuildConfigId') && !Object.hasOwn(parsed, 'buildConfigs')) {
    return { ok: false, code: 'missing', error: '工程未声明构建入口' }
  }
  const defaultBuildConfigId = text(parsed['defaultBuildConfigId'], 64)
  if (defaultBuildConfigId === undefined || !ID.test(defaultBuildConfigId)) {
    return { ok: false, code: 'invalid', error: 'mcustudio.json 缺少 defaultBuildConfigId' }
  }
  if (!Array.isArray(parsed['buildConfigs']) || parsed['buildConfigs'].length === 0) {
    return { ok: false, code: 'invalid', error: 'mcustudio.json 的 buildConfigs 必须是非空数组' }
  }
  const buildConfigs: ProjectBuildConfig[] = []
  for (const entry of parsed['buildConfigs']) {
    if (!isRecord(entry)) return { ok: false, code: 'invalid', error: 'buildConfigs 的每一项必须是对象' }
    const id = text(entry['id'], 64)
    if (id === undefined || !ID.test(id)) return { ok: false, code: 'invalid', error: 'buildConfigs[].id 无效' }
    if (buildConfigs.some(config => config.id === id)) return { ok: false, code: 'invalid', error: `构建配置编号重复：${id}` }
    const revision = entry['revision']
    if (!Number.isSafeInteger(revision) || (revision as number) < 1) {
      return { ok: false, code: 'invalid', error: `构建配置 ${id} 的 revision 无效` }
    }
    const entryType = entry['entryType']
    if (entryType !== 'makefile' && entryType !== 'keil-project' && entryType !== 'cmake-project' && entryType !== 'iar-project') {
      return { ok: false, code: 'unsupported', error: `构建配置 ${id} 的 entryType 不受支持` }
    }
    const entryPath = relativePath(entry['entryPath'])
    if (entryPath === undefined) return { ok: false, code: 'invalid', error: `构建配置 ${id} 的 entryPath 无效` }
    const workdir = relativePath(entry['workdir'])
    if (workdir === undefined) return { ok: false, code: 'invalid', error: `构建配置 ${id} 的 workdir 无效` }
    const target = text(entry['target'], entryType === 'makefile' ? 64 : 128)
    if (target === undefined || !(entryType === 'makefile' ? TARGET.test(target) : nativeTarget(target))
      || (entryType === 'cmake-project' && !/^[A-Za-z0-9_.-]+$/u.test(target))
      || ((entryType === 'cmake-project' || entryType === 'iar-project') && target !== entry['target'])) {
      return { ok: false, code: 'invalid', error: `构建配置 ${id} 的 target 无效` }
    }
    const toolchain = entry['toolchain']
    const backend = { entryType, toolchain }
    if (!isBuildBackendPair(backend)) {
      return { ok: false, code: 'unsupported', error: `构建配置 ${id} 的 toolchain 与入口类型不匹配` }
    }
    buildConfigs.push({
      id,
      revision: revision as number,
      displayName: text(entry['displayName'], 128) ?? id,
      entryPath,
      workdir,
      target,
      ...backend,
    })
  }
  if (!buildConfigs.some(config => config.id === defaultBuildConfigId)) {
    return { ok: false, code: 'invalid', error: 'defaultBuildConfigId 必须指向已声明的构建配置' }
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

function isBuildBackendPair(value: { entryType: string; toolchain: unknown }): value is BuildBackendPair {
  if (value.entryType !== 'makefile' && value.entryType !== 'keil-project'
    && value.entryType !== 'cmake-project' && value.entryType !== 'iar-project') return false
  return value.toolchain === { makefile: 'gcc', 'keil-project': 'keil-mdk',
    'cmake-project': 'cmake-gcc', 'iar-project': 'iar-ewarm' }[value.entryType]
}

export function projectConfigPath(projectRoot: string): string {
  return join(projectRoot, 'mcustudio.json')
}

/** 读工程配置；缺失与不可读分开报告，页面据此给出具体缺项。 */
export function readProjectConfig(projectRoot: string): ProjectConfigResult {
  const path = projectConfigPath(projectRoot)
  try {
    if (!lstatSync(path).isFile()) return { ok: false, code: 'invalid', error: 'mcustudio.json 必须是普通文件' }
    return parseProjectConfig(readFileSync(path, 'utf8'))
  } catch (error) {
    if (isRecord(error) && error['code'] === 'ENOENT') return { ok: false, code: 'missing', error: '工程根缺少 mcustudio.json' }
    return { ok: false, code: 'invalid', error: error instanceof Error ? error.message : 'mcustudio.json 无法读取' }
  }
}

/** Resolve the declared entry and cwd without executing the build tool. */
export function resolveProjectBuildEntry(projectRoot: string, config: ProjectBuildConfig): string {
  if (config.entryType === 'keil-project') return basename(resolveKeilBuildEntry(projectRoot, config).inputFiles[0].path)
  const root = realpathSync.native(projectRoot)
  const workdir = join(root, config.workdir)
  const cwd = realpathSync.native(workdir)
  const entry = join(root, config.entryPath)
  const cwdPath = relative(root, cwd)
  const entryPath = relative(root, realpathSync.native(entry))
  if (cwdPath !== relative(root, workdir)
    || entryPath !== relative(root, entry) || !lstatSync(entry).isFile()) {
    throw new Error('构建入口和工作目录必须位于当前工程内。')
  }
  return relative(cwd, entry).replaceAll('\\', '/')
}

interface KeilTarget {
  name: string
  outputDirectory?: string
  outputBasename?: string
  listingDirectory?: string
}

function keilTargets(source: string): KeilTarget[] {
  if (/<\s*!(?:DOCTYPE|ENTITY)\b/iu.test(source) || XMLValidator.validate(source) !== true) {
    throw new Error('Keil 工程的 XML 无效或包含不支持的声明。')
  }
  const document: unknown = new XMLParser({ parseTagValue: false, maxNestedTags: 64 }).parse(source)
  const project = isRecord(document) && isRecord(document.Project) ? document.Project : undefined
  const declarations = isRecord(project?.Targets) ? project.Targets.Target : undefined
  const targets = (Array.isArray(declarations) ? declarations : [declarations])
    .flatMap(item => {
      if (!isRecord(item)) return []
      const name = text(item.TargetName, 128)
      if (name === undefined || !KEIL_TARGET.test(name)) return []
      const options = isRecord(item.TargetOption) && isRecord(item.TargetOption.TargetCommonOption)
        ? item.TargetOption.TargetCommonOption : undefined
      const outputDirectory = text(options?.OutputDirectory, 512)
      const outputBasename = text(options?.OutputName, 128)
      const listingDirectory = text(options?.ListingPath, 512)
      return [{
        name,
        ...(outputDirectory === undefined ? {} : { outputDirectory }),
        ...(outputBasename === undefined ? {} : { outputBasename }),
        ...(listingDirectory === undefined ? {} : { listingDirectory }),
      }]
    })
  const counts = new Map<string, number>()
  for (const { name } of targets) counts.set(name.toLowerCase(), (counts.get(name.toLowerCase()) ?? 0) + 1)
  return targets.filter(({ name }) => counts.get(name.toLowerCase()) === 1)
}

/** Read and fingerprint the same document used to select the target and its native outputs. */
export function resolveKeilBuildEntry(projectRoot: string, config: ProjectBuildConfig): {
  inputFiles: [BuildInputFile]
  outputDirectory?: string
  outputBasename?: string
  listingDirectory?: string
} {
  const root = realpathSync.native(projectRoot)
  if (root !== resolve(projectRoot)) throw new Error('Keil 工程根必须使用实际路径。')
  const cwd = projectPath(root, root, config.workdir)
  const { input, source } = readBuildInput(root, root, config.entryPath)
  const target = /\.uvprojx$/iu.test(input.path) && cwd === dirname(input.path) && !basename(input.path).trimStart().startsWith('-')
    ? keilTargets(source).find(candidate => candidate.name === config.target) : undefined
  if (target === undefined) throw new Error('Keil 入口与工作目录须位于同一目录，且目标须存在于 .uvprojx 中。')
  const outputDirectory = keilProofDirectory(root, cwd, target.outputDirectory, input)
  const listingDirectory = keilProofDirectory(root, cwd, target.listingDirectory, input)
  const outputBasename = target.outputBasename
  const distinctListing = listingDirectory !== undefined
    && (outputDirectory === undefined || relative(outputDirectory, listingDirectory) !== '')
  return {
    inputFiles: [input],
    ...(outputDirectory === undefined ? {} : { outputDirectory }),
    ...(outputBasename === undefined || !keilOutputNameIsSafe(root, cwd, outputBasename) ? {} : { outputBasename }),
    ...(distinctListing ? { listingDirectory } : {}),
  }
}

function keilProofDirectory(root: string, cwd: string, value: string | undefined, input: BuildInputFile): string | undefined {
  if (value === undefined) return undefined
  const destination = resolve(cwd, value.replace(/[\\/]/gu, sep))
  const path = relative(root, destination)
  if (path === '..' || path.startsWith('..' + sep) || isAbsolute(path)) {
    throw new Error('Keil 的输出和列表目录必须位于当前工程内。')
  }
  let parent = root
  for (const part of path.split(sep).filter(Boolean)) {
    parent = join(parent, part)
    const existing = lstatSync(parent, { throwIfNoEntry: false })
    if (existing === undefined) break
    if (!existing.isDirectory() || realpathSync.native(parent) !== parent) {
      throw new Error('Keil 的输出和列表目录须为工程内的普通目录。')
    }
  }
  try {
    return nativeOutput(root, cwd, value, [input])
  } catch {
    // Legacy-compatible builds can run when an in-project directory cannot serve as artifact evidence.
    return undefined
  }
}

function keilOutputNameIsSafe(root: string, cwd: string, name: string): boolean {
  if (/[\\/]|\.$/u.test(name)) return false
  try {
    projectPath(root, cwd, name + '.hex')
    return true
  } catch {
    return false
  }
}

/** CMake stamps generated Makefiles and keeps its cache or metadata next to them. */
export function isCMakeGeneratedMakefile(path: string): boolean {
  const directory = dirname(path)
  if (!lstatSync(join(directory, 'CMakeCache.txt'), { throwIfNoEntry: false })?.isFile()
    && !lstatSync(join(directory, 'CMakeFiles'), { throwIfNoEntry: false })?.isDirectory()) return false
  const fd = openSync(path, 'r')
  try {
    const header = Buffer.alloc(1024)
    const length = readSync(fd, header)
    return /^#.*(?:CMAKE generated file|Generated by.*CMake)/imu.test(header.toString('utf8', 0, length))
  } finally {
    closeSync(fd)
  }
}

/** 只查构建器支持的固定相对入口。候选供本次构建使用。 */
export function discoverBuildEntries(projectRoot: string, onUnavailable?: (entry: ProjectBuildConfig['entryType'], error: unknown) => void): ProjectBuildConfig[] {
  const root = realpathSync.native(projectRoot)
  const entries: ProjectBuildConfig[] = []
  for (const { id, entryPath, workdir } of [
    { id: 'detected-root-make', entryPath: 'Makefile', workdir: '.' },
    { id: 'detected-eide-make', entryPath: 'EIDE/Makefile', workdir: 'EIDE' },
  ]) {
    const path = join(root, entryPath)
    if (!lstatSync(path, { throwIfNoEntry: false })?.isFile()) continue
    if (relative(root, realpathSync.native(path)).replaceAll('\\', '/') !== entryPath || isCMakeGeneratedMakefile(path)) continue
    entries.push({ id, revision: 1, displayName: entryPath, entryType: 'makefile', entryPath, workdir, target: 'all', toolchain: 'gcc' })
  }
  for (const workdir of ['.', 'MDK-ARM']) {
    const directory = join(root, workdir)
    if (!lstatSync(directory, { throwIfNoEntry: false })?.isDirectory()
      || relative(root, realpathSync.native(directory)) !== relative(root, directory)) continue
    const projects = readdirSync(directory, { withFileTypes: true })
      .filter(file => file.isFile() && /\.uvprojx$/iu.test(file.name))
      .sort((a, b) => a.name.localeCompare(b.name))
    for (const project of projects) {
      const absolutePath = join(directory, project.name)
      const entryPath = relative(root, absolutePath).replaceAll('\\', '/')
      let targets: ReturnType<typeof keilTargets>
      try {
        if (relative(root, realpathSync.native(absolutePath)).replaceAll('\\', '/') !== entryPath) continue
        targets = keilTargets(readBuildInput(root, root, absolutePath).source)
      } catch {
        continue
      }
      for (const { name: target } of targets) {
        const id = 'detected-keil-' + createHash('sha256').update(entryPath.toLowerCase()).update('\0').update(target).digest('hex').slice(0, 24)
        entries.push({ id, revision: 1, displayName: `Keil MDK · ${target}`, entryType: 'keil-project', entryPath, workdir, target, toolchain: 'keil-mdk' })
      }
    }
  }
  for (const workdir of ['.', 'CMake']) {
    const cwd = join(root, workdir)
    const entry = join(cwd, 'CMakeLists.txt')
    if (!lstatSync(cwd, { throwIfNoEntry: false })?.isDirectory() || realpathSync.native(cwd) !== cwd
      || lstatSync(entry, { throwIfNoEntry: false }) === undefined) continue
    try {
      const graph = readCMakePresetGraph(root, cwd)
      const entryPath = relative(root, entry).replaceAll('\\', '/')
      for (const { name: target, fields } of graph.presets.build.values()) {
        if (fields.hidden === true || fields.condition === false) continue
        const id = nativeEntryId('cmake', entryPath, target)
        entries.push({ id, revision: 1, displayName: ('CMake · ' + target).slice(0, 128), entryPath, workdir, target,
          entryType: 'cmake-project', toolchain: 'cmake-gcc' })
      }
    } catch (error) {
      onUnavailable?.('cmake-project', error)
    }
  }
  for (const workdir of ['.', 'EWARM', 'IAR']) {
    const cwd = join(root, workdir)
    if (!lstatSync(cwd, { throwIfNoEntry: false })?.isDirectory() || realpathSync.native(cwd) !== cwd) continue
    const projects = readdirSync(cwd, { withFileTypes: true })
      .filter(file => file.isFile() && /\.ewp$/iu.test(file.name)).sort((a, b) => a.name.localeCompare(b.name))
    for (const project of projects) {
      const entryPath = relative(root, join(cwd, project.name)).replaceAll('\\', '/')
      try {
        for (const { name: target } of readIarProject(root, entryPath).configurations) {
          const id = nativeEntryId('iar', entryPath, target)
          entries.push({ id, revision: 1, displayName: ('IAR · ' + target).slice(0, 128), entryPath, workdir, target,
            entryType: 'iar-project', toolchain: 'iar-ewarm' })
        }
      } catch (error) {
        onUnavailable?.('iar-project', error)
      }
    }
  }
  return entries
}

function nativeEntryId(backend: 'cmake' | 'iar', entryPath: string, target: string): string {
  return 'detected-' + backend + '-' + createHash('sha256').update(entryPath.toLowerCase()).update('\0').update(target).digest('hex').slice(0, 24)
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
  const result = validateProjectConfig(parsed, source)
  if (!result.ok && result.code !== 'missing') throw new Error(result.error)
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
  const current = readDetailsConfig(root, true)
  const key = patch.hardware === undefined ? 'declaration' : 'hardware'
  const previousDetails = detailsFrom(current.config)
  if (JSON.stringify(previousDetails[key]) === JSON.stringify(patch[key])) return previousDetails

  const preserved = losslessJson.parse(current.source, (_key: string, value: unknown, context: { source?: string }) => (
    typeof value === 'number' && context.source !== undefined ? losslessJson.rawJSON(context.source) : value
  )) as Record<string, unknown>
  const next = `${JSON.stringify({ ...preserved, ...patch }, null, 2)}\n`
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
  return { ...previousDetails, ...patch }
}

/**
 * 工程配置修订随构建定义递增。自动识别的入口使用宿主快照摘要。
 * 状态保存在应用 `userData`，不写入共享的 `mcustudio.json`。
 */
export class ProjectConfigRevisions {
  private readonly revisions = new Map<string, { digest: string; revision: number; buildDefinition?: string }>()

  constructor(private readonly load: () => unknown = () => undefined, private readonly save: (value: unknown) => void = () => undefined) {
    const stored = load()
    if (!isRecord(stored)) return
    for (const [projectId, entry] of Object.entries(stored)) {
      if (!isRecord(entry)) continue
      const digest = entry['digest']
      const revision = entry['revision']
      const buildDefinition = entry['buildDefinition']
      if (typeof digest === 'string' && Number.isSafeInteger(revision) && (revision as number) >= 1) {
        this.revisions.set(projectId, {
          digest, revision: revision as number,
          ...(typeof buildDefinition === 'string' ? { buildDefinition } : {}),
        })
      }
    }
  }

  /** Keep the existing revision when only descriptive project data changed. */
  revisionForConfig(projectId: string, config: ProjectConfig): number {
    const definition = createHash('sha256').update(JSON.stringify({
      defaultBuildConfigId: config.defaultBuildConfigId, buildConfigs: config.buildConfigs,
    })).digest('hex')
    return this.revisionFor(projectId, config.fileDigest, definition)
  }

  revisionFor(projectId: string, digest: string, buildDefinition?: string, minimumRevision = 1): number {
    const existing = this.revisions.get(projectId)
    if (existing?.digest === digest && existing.buildDefinition === buildDefinition && existing.revision >= minimumRevision) {
      return existing.revision
    }
    const sameDefinition = buildDefinition !== undefined && existing?.buildDefinition === buildDefinition
    const revision = Math.max(minimumRevision, existing === undefined ? 1 : existing.digest === digest || sameDefinition
      ? existing.revision : existing.revision + 1)
    this.revisions.set(projectId, { digest, revision, ...(buildDefinition === undefined ? {} : { buildDefinition }) })
    this.persist()
    return revision
  }

  matchesRevision(projectId: string, digest: string, revision: number | undefined): boolean {
    const recorded = this.revisions.get(projectId)
    return recorded !== undefined && recorded.digest === digest && recorded.revision === revision
  }

  private persist(): void {
    this.save(Object.fromEntries(this.revisions))
  }
}
