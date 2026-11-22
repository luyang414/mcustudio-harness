/**
 * 不可变构建配置快照：Main 登记、Host 确认后才可被页面引用。
 *
 * 页面永远只给 `buildConfigId + revision + requestId`；可执行文件、参数、工作
 * 目录与环境由 Main 从工程配置和本机绑定解析后登记到这里。Host 不读
 * `mcustudio.json`，也不接受 renderer 提供的执行参数。
 *
 * 修订语义：同一 `(projectId, buildConfigId)` 下修订号必须递增；同号不同摘要视为
 * 登记冲突（环境或配置被绕过 Host 改动），拒绝并保留旧快照，不静默覆盖。
 */
import { win32 } from 'node:path'
import { lstatSync, realpathSync } from 'node:fs'
import { digestOf } from './contract/canonical.js'

export interface BuildExecutableSnapshot {
  path: string
  version: string
  size: number
  sha256: string
}

export interface BuildConfigSnapshot {
  projectId: string
  projectRoot: string
  buildConfigId: string
  revision: number
  displayName: string
  entryType: 'makefile' | 'keil-project' | 'cmake-project' | 'iar-project'
  entryPath: string
  workdir: string
  target: string
  toolchain: 'gcc' | 'keil-mdk' | 'cmake-gcc' | 'iar-ewarm'
  /** 工程配置文件的修订（由 Main 按文件内容摘要派生）。 */
  projectConfigRevision: number
  executable: BuildExecutableSnapshot
  argv: string[]
  configureArgv?: string[]
  outputDirectory?: string
  outputBasename?: string
  listingDirectory?: string
  inputFiles?: { path: string; sha256: string }[]
  cwd: string
  envWhitelist: { name: string; valueRef: string }[]
  writeScopes: string[]
  /** 含 `{operationId}` 占位符；派发时展开为本次输出目录。 */
  outputScopeTemplate: string
  externalRoots: string[]
  macros: string[]
  /** 快照自身摘要；不含本字段与 `registeredAt`。 */
  configDigest: string
}

export type SnapshotValidation =
  | { ok: true; snapshot: BuildConfigSnapshot }
  | { ok: false; error: string; code: 'project_config_error' | 'unsupported' }

const ID = /^[A-Za-z0-9._-]{1,64}$/u
const TARGET = /^[A-Za-z0-9._-]{1,64}$/u
const CONTROL_CHARACTER = /\p{Cc}/u
const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/u
const WINDOWS_ABSOLUTE = /^[A-Za-z]:[\\/]/u
const FINGERPRINT = /^[a-f0-9]{64}$/u
const PRESET = /^[A-Za-z0-9_.-]{1,128}$/u
const TOOLCHAINS = { makefile: 'gcc', 'keil-project': 'keil-mdk', 'cmake-project': 'cmake-gcc', 'iar-project': 'iar-ewarm' } as const
/** 允许登记的构建环境变量。 */
const ALLOWED_ENV = new Set(['GCC_PATH', 'PATH', 'TEMP', 'TMP', 'SystemRoot', 'COMSPEC', 'HOME', 'USERPROFILE', 'NUMBER_OF_PROCESSORS'])

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function text(value: unknown, limit = 512): string | undefined {
  if (typeof value !== 'string') return undefined
  const trimmed = value.trim()
  if (trimmed === '' || trimmed.length > limit || trimmed.includes('\0')) return undefined
  return trimmed
}

function absolutePath(value: unknown): string | undefined {
  const candidate = text(value, 1024)
  if (candidate === undefined || !WINDOWS_ABSOLUTE.test(candidate)) return undefined
  if (candidate.includes('/../') || candidate.includes('\\..\\')) return undefined
  return candidate
}

function inside(root: string, candidate: string): boolean {
  const normalizedRoot = root.replace(/[\\/]+$/u, '').toLowerCase()
  const normalizedCandidate = candidate.replace(/[\\/]+$/u, '').toLowerCase()
  return normalizedCandidate === normalizedRoot
    || normalizedCandidate.startsWith(`${normalizedRoot}\\`)
    || normalizedCandidate.startsWith(`${normalizedRoot}/`)
}

function managedPath(value: unknown): string | undefined {
  const path = absolutePath(value)
  if (path === undefined || path !== value || path !== win32.normalize(path)) return undefined
  const segments = path.slice(3).split('\\')
  if (segments.some(segment => segment === '' || /[:*?"<>|\p{Cc}]|[. ]$/u.test(segment)
    || /^(?:CON|NUL|AUX|PRN|COM[1-9¹²³]|LPT[1-9¹²³])(?:\.|$)/iu.test(segment))) return undefined
  return path
}

/** Prove the location of every existing component, including when the output does not exist yet. */
export function verifyManagedPath(root: string, path: string, kind: 'file' | 'directory' | 'output'): void {
  if (!inside(root, path) || (kind === 'file' && samePath(root, path))) throw new Error('managed path escapes its project root')
  const rootInfo = lstatSync(root)
  if (!rootInfo.isDirectory() || realpathSync.native(root) !== root) throw new Error('project root is no longer canonical')
  let current = root
  const segments = win32.relative(root, path).split('\\').filter(Boolean)
  for (const [index, segment] of segments.entries()) {
    current = win32.join(current, segment)
    const info = lstatSync(current, { throwIfNoEntry: false })
    if (info === undefined && kind === 'output') return
    const file = kind === 'file' && index === segments.length - 1
    if (info === undefined || (file ? !info.isFile() || info.nlink !== 1 : !info.isDirectory())
      || realpathSync.native(current) !== current) throw new Error(`non-canonical or unavailable path: ${win32.relative(root, current)}`)
  }
}

function samePath(a: string, b: string): boolean {
  return win32.relative(a, b) === ''
}

function outputPath(value: unknown, root: string, cwd: string): string | undefined {
  const path = managedPath(value)
  const reserved = ['.mcu-desktop', '.git'].map(name => win32.join(root, name))
  if (path === undefined || !inside(root, path) || inside(path, cwd)
    || reserved.some(dir => inside(dir, path) || inside(path, dir))) return undefined
  return path
}

function readManagedInputs(value: unknown, root: string, output: string | undefined, entry: string): BuildConfigSnapshot['inputFiles'] {
  if (!Array.isArray(value) || value.length < 1 || value.length > 128) return undefined
  const seen = new Set<string>()
  const files: NonNullable<BuildConfigSnapshot['inputFiles']> = []
  for (const input of value) {
    if (!isRecord(input) || Object.keys(input).some(key => key !== 'path' && key !== 'sha256')) return undefined
    const path = managedPath(input['path'])
    const sha256 = input['sha256']
    if (path === undefined || !inside(root, path) || samePath(root, path) || (output !== undefined && inside(output, path))
      || typeof sha256 !== 'string' || !FINGERPRINT.test(sha256) || seen.has(path.toLowerCase())) return undefined
    seen.add(path.toLowerCase())
    files.push({ path, sha256 })
  }
  return files.some(file => samePath(file.path, entry)) ? files : undefined
}

function relativeEntry(value: unknown): string | undefined {
  const candidate = text(value, 512)
  if (candidate === undefined) return undefined
  if (candidate.startsWith('/') || candidate.startsWith('\\') || WINDOWS_ABSOLUTE.test(candidate)) return undefined
  const segments = candidate.split(/[\\/]/u)
  if (segments.some(segment => segment === '..' || segment === '')) return undefined
  return segments.join('\\')
}

function keilTarget(value: unknown): string | undefined {
  if (typeof value !== 'string' || value.length > 128 || CONTROL_CHARACTER.test(value)) return undefined
  const trimmed = value.trimStart()
  return trimmed === '' || trimmed.startsWith('-') ? undefined : value
}

function matchesKeilCommand(
  argv: string[], projectRoot: string, entryPath: string, workdir: string, cwd: string, target: string,
): boolean {
  if (argv.length !== 5 || argv[0] !== '-r' || argv[2] !== '-t' || argv[3] !== target || argv[4] !== '-j0') return false
  if (win32.extname(entryPath).toLowerCase() !== '.uvprojx' || /[:*?"<>|\p{Cc}]/u.test(entryPath)) return false
  if (win32.relative(cwd, win32.resolve(projectRoot, workdir)) !== '') return false
  const relativeProject = win32.relative(cwd, win32.resolve(projectRoot, entryPath))
  const argument = argv[1]
  return argument !== undefined && !argument.trimStart().startsWith('-')
    && argument.replaceAll('/', '\\').toLowerCase() === relativeProject.toLowerCase()
}

/** 快照摘要；`registeredAt` 不属于配置事实，不参与摘要。 */
export function configDigestOf(snapshot: Omit<BuildConfigSnapshot, 'configDigest'>): string {
  return digestOf(snapshot)
}

export function validateBuildConfigSnapshot(value: unknown, expectedProjectId: string): SnapshotValidation {
  if (!isRecord(value)) return { ok: false, error: 'invalid build config snapshot', code: 'project_config_error' }
  const fail = (error: string): SnapshotValidation => ({ ok: false, error, code: 'project_config_error' })

  const projectId = text(value['projectId'], 128)
  if (projectId === undefined || !ID.test(projectId)) return fail('invalid projectId')
  if (projectId !== expectedProjectId) return fail('snapshot projectId does not match the request')
  const projectRoot = absolutePath(value['projectRoot'])
  if (projectRoot === undefined) return fail('projectRoot must be an absolute Windows path')
  const buildConfigId = text(value['buildConfigId'], 64)
  if (buildConfigId === undefined || !ID.test(buildConfigId)) return fail('invalid buildConfigId')
  const revision = value['revision']
  if (!Number.isSafeInteger(revision) || (revision as number) < 1 || (revision as number) > 1_000_000) return fail('invalid revision')
  const displayName = text(value['displayName'], 128)
  if (displayName === undefined) return fail('invalid displayName')
  const entryType = value['entryType']
  if (entryType !== 'makefile' && entryType !== 'keil-project' && entryType !== 'cmake-project' && entryType !== 'iar-project') {
    return { ok: false, error: 'unsupported build entry type', code: 'unsupported' }
  }
  const entryPath = relativeEntry(value['entryPath'])
  if (entryPath === undefined) return fail('entryPath must be a relative path inside the project')
  const workdir = relativeEntry(value['workdir'])
  if (workdir === undefined) return fail('workdir must be a relative path inside the project')
  const target = entryType === 'makefile' ? text(value['target'], 64) : keilTarget(value['target'])
  if (target === undefined || (entryType === 'makefile' && !TARGET.test(target))) return fail('invalid target')
  const toolchain = TOOLCHAINS[entryType]
  if (value['toolchain'] !== toolchain) {
    const error = `${entryType} requires the ${toolchain} toolchain`
    return { ok: false, error, code: 'unsupported' }
  }
  const projectConfigRevision = value['projectConfigRevision']
  if (!Number.isSafeInteger(projectConfigRevision) || (projectConfigRevision as number) < 1) return fail('invalid projectConfigRevision')

  if (!isRecord(value['executable'])) return fail('missing executable identity')
  const executablePath = absolutePath(value['executable']['path'])
  if (executablePath === undefined) return fail('executable.path must be an absolute Windows path')
  const version = text(value['executable']['version'], 64)
  if (version === undefined) return fail('executable.version is required')
  const size = value['executable']['size']
  if (!Number.isSafeInteger(size) || (size as number) < 0) return fail('executable.size must be a non-negative integer')
  const sha256 = value['executable']['sha256']
  if (typeof sha256 !== 'string' || !/^[a-f0-9]{64}$/u.test(sha256)) return fail('executable.sha256 must be 64 lowercase hex characters')

  if (!Array.isArray(value['argv']) || value['argv'].length > 64) return fail('invalid argv')
  const argv: string[] = []
  for (const argument of value['argv']) {
    if (typeof argument !== 'string' || argument.length > 4096 || argument.includes('\0')) return fail('invalid argv entry')
    argv.push(argument)
  }
  const cwd = absolutePath(value['cwd'])
  if (cwd === undefined) return fail('cwd must be an absolute Windows path')
  if (!inside(projectRoot, cwd)) return fail('cwd must stay inside the project root')
  if (toolchain === 'keil-mdk' && !matchesKeilCommand(argv, projectRoot, entryPath, workdir, cwd, target)) {
    return fail('invalid UV4 command for the registered project entry, working directory or target')
  }
  let configureArgv: string[] | undefined
  let outputDirectory: string | undefined
  let outputBasename: string | undefined
  let listingDirectory: string | undefined
  let inputFiles: BuildConfigSnapshot['inputFiles']
  if (entryType !== 'keil-project' && (value['outputBasename'] !== undefined || value['listingDirectory'] !== undefined)) {
    return fail('Keil output facts require a Keil project')
  }
  if (entryType === 'cmake-project' || entryType === 'iar-project') {
    const entry = win32.resolve(projectRoot, entryPath)
    const executableName = entryType === 'cmake-project' ? 'cmake.exe' : 'iarbuild.exe'
    if (managedPath(projectRoot) === undefined || managedPath(cwd) === undefined || managedPath(executablePath) === undefined
      || win32.basename(executablePath).toLowerCase() !== executableName
      || managedPath(entry) === undefined || !samePath(cwd, win32.resolve(projectRoot, workdir)) || !samePath(cwd, win32.dirname(entry))) {
      return fail('invalid executable, project entry or working directory for managed build')
    }
    outputDirectory = outputPath(value['outputDirectory'], projectRoot, cwd)
    if (outputDirectory === undefined) return fail('invalid managed output directory')
    inputFiles = readManagedInputs(value['inputFiles'], projectRoot, outputDirectory, entry)
    if (inputFiles === undefined) return fail('invalid registered build input fingerprints')
    if (entryType === 'cmake-project') {
      const configure = value['configureArgv']
      if (win32.basename(entry).toLowerCase() !== 'cmakelists.txt' || !PRESET.test(target) || target.startsWith('-')
        || argv.length !== 3 || argv[0] !== '--build' || argv[1] !== '--preset' || argv[2] !== target
        || !Array.isArray(configure) || configure.length !== 2 || configure[0] !== '--preset'
        || typeof configure[1] !== 'string' || !PRESET.test(configure[1]) || configure[1].startsWith('-')
        || !inputFiles.some(file => ['CMakePresets.json', 'CMakeUserPresets.json'].some(name => samePath(file.path, win32.join(cwd, name))))) {
        return fail('invalid CMake preset command or missing preset fingerprint')
      }
      configureArgv = ['--preset', configure[1]]
    } else if (value['configureArgv'] !== undefined || win32.extname(entry).toLowerCase() !== '.ewp'
      || target.trim() !== target || target.includes('"')
      || argv.length !== 5 || argv[0]?.toLowerCase() !== win32.basename(entry).toLowerCase()
      || argv[0].startsWith('-') || argv[1] !== '-make' || argv[2] !== target || argv[3] !== '-log' || argv[4] !== 'all') {
      return fail('invalid IarBuild command for the registered project entry or configuration')
    }
  } else if (entryType === 'keil-project' && (value['inputFiles'] !== undefined || value['outputDirectory'] !== undefined
    || value['outputBasename'] !== undefined || value['listingDirectory'] !== undefined)) {
    const entry = win32.resolve(projectRoot, entryPath)
    if ([projectRoot, cwd, executablePath, entry].some(path => managedPath(path) === undefined)
      || win32.basename(executablePath).toLowerCase() !== 'uv4.exe' || !samePath(cwd, win32.dirname(entry))
      || value['configureArgv'] !== undefined) return fail('invalid native Keil project or executable')
    outputDirectory = outputPath(value['outputDirectory'], projectRoot, cwd)
    listingDirectory = outputPath(value['listingDirectory'], projectRoot, cwd)
    if ((value['outputDirectory'] !== undefined && outputDirectory === undefined)
      || (value['listingDirectory'] !== undefined && listingDirectory === undefined)) return fail('invalid native Keil output directory')
    inputFiles = readManagedInputs(value['inputFiles'], projectRoot, outputDirectory, entry)
    if (inputFiles === undefined || (listingDirectory !== undefined && inputFiles.some(file => inside(listingDirectory!, file.path)))) {
      return fail('invalid registered Keil input fingerprints')
    }
    if (value['outputBasename'] !== undefined) {
      const name = value['outputBasename']
      if (typeof name !== 'string' || name.length > 128 || name.trim() !== name || name === '' || /[\\/]|[.]$/u.test(name)
        || managedPath(win32.join(cwd, name + '.hex')) === undefined) return fail('invalid native Keil output basename')
      outputBasename = name
    }
  } else if (value['configureArgv'] !== undefined || value['outputDirectory'] !== undefined || value['inputFiles'] !== undefined) {
    return fail('managed build fields require a native project')
  }

  if (!Array.isArray(value['envWhitelist']) || value['envWhitelist'].length > 16) return fail('invalid envWhitelist')
  const envWhitelist: { name: string; valueRef: string }[] = []
  for (const entry of value['envWhitelist']) {
    if (!isRecord(entry)) return fail('invalid envWhitelist entry')
    const name = text(entry['name'], 64)
    const valueRef = text(entry['valueRef'], 128)
    if (name === undefined || !ENV_NAME.test(name)) return fail('invalid environment variable name')
    if (!ALLOWED_ENV.has(name)) return fail(`environment variable is not allowed: ${name}`)
    if (valueRef === undefined || entry['value'] !== undefined) return fail('environment values must be references, not literals')
    if (envWhitelist.some(item => item.name === name)) return fail(`duplicate environment variable: ${name}`)
    envWhitelist.push({ name, valueRef })
  }

  if (!Array.isArray(value['writeScopes']) || value['writeScopes'].length === 0 || value['writeScopes'].length > 16) return fail('invalid writeScopes')
  const writeScopes: string[] = []
  for (const scope of value['writeScopes']) {
    const resolved = absolutePath(scope)
    if (resolved === undefined) return fail('writeScopes must be absolute Windows paths')
    writeScopes.push(resolved)
  }
  const outputScopeTemplate = absolutePath(value['outputScopeTemplate'])
  if (outputScopeTemplate === undefined) return fail('outputScopeTemplate must be an absolute Windows path')
  if (!inside(projectRoot, outputScopeTemplate)) return fail('outputScopeTemplate must stay inside the project root')
  if (!outputScopeTemplate.includes('{operationId}')) return fail('outputScopeTemplate must contain {operationId}')

  const externalRoots: string[] = []
  if (value['externalRoots'] !== undefined) {
    if (!Array.isArray(value['externalRoots']) || value['externalRoots'].length > 8) return fail('invalid externalRoots')
    for (const root of value['externalRoots']) {
      const resolved = absolutePath(root)
      if (resolved === undefined) return fail('externalRoots must be absolute Windows paths')
      externalRoots.push(resolved)
    }
  }

  const macros: string[] = []
  if (value['macros'] !== undefined) {
    if (!Array.isArray(value['macros']) || value['macros'].length > 128) return fail('invalid macros')
    for (const macro of value['macros']) {
      const resolved = text(macro, 128)
      if (resolved === undefined) return fail('invalid macro')
      macros.push(resolved)
    }
  }

  const snapshot: Omit<BuildConfigSnapshot, 'configDigest'> = {
    projectId,
    projectRoot,
    buildConfigId,
    revision: revision as number,
    displayName,
    entryType,
    entryPath,
    workdir,
    target,
    toolchain,
    projectConfigRevision: projectConfigRevision as number,
    executable: { path: executablePath, version, size: size as number, sha256 },
    argv,
    ...(configureArgv === undefined ? {} : { configureArgv }),
    ...(outputDirectory === undefined ? {} : { outputDirectory }),
    ...(outputBasename === undefined ? {} : { outputBasename }),
    ...(listingDirectory === undefined ? {} : { listingDirectory }),
    ...(inputFiles === undefined ? {} : { inputFiles }),
    cwd,
    envWhitelist,
    writeScopes,
    outputScopeTemplate,
    externalRoots,
    macros,
  }
  const stored = value['configDigest']
  const digest = configDigestOf(snapshot)
  if (stored !== undefined && stored !== digest) return fail('configDigest does not match the snapshot content')
  return { ok: true, snapshot: { ...snapshot, configDigest: digest } }
}
