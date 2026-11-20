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
  entryType: 'makefile'
  entryPath: string
  workdir: string
  target: string
  toolchain: 'gcc'
  /** 工程配置文件的修订（由 Main 按文件内容摘要派生）。 */
  projectConfigRevision: number
  executable: BuildExecutableSnapshot
  argv: string[]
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
const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/u
const WINDOWS_ABSOLUTE = /^[A-Za-z]:[\\/]/u
/** 只允许这些键进入 Make 环境；其余键代表调用方想夹带环境。 */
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

function relativeEntry(value: unknown): string | undefined {
  const candidate = text(value, 512)
  if (candidate === undefined) return undefined
  if (candidate.startsWith('/') || candidate.startsWith('\\') || WINDOWS_ABSOLUTE.test(candidate)) return undefined
  const segments = candidate.split(/[\\/]/u)
  if (segments.some(segment => segment === '..' || segment === '')) return undefined
  return segments.join('\\')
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
  if (value['entryType'] !== 'makefile') return { ok: false, error: 'only makefile entries are supported', code: 'unsupported' }
  const entryPath = relativeEntry(value['entryPath'])
  if (entryPath === undefined) return fail('entryPath must be a relative path inside the project')
  const workdir = relativeEntry(value['workdir'])
  if (workdir === undefined) return fail('workdir must be a relative path inside the project')
  const target = text(value['target'], 64)
  if (target === undefined || !TARGET.test(target)) return fail('invalid target')
  if (value['toolchain'] !== 'gcc') return { ok: false, error: 'only gcc toolchains are supported', code: 'unsupported' }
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
    entryType: 'makefile',
    entryPath,
    workdir,
    target,
    toolchain: 'gcc',
    projectConfigRevision: projectConfigRevision as number,
    executable: { path: executablePath, version, size: size as number, sha256 },
    argv,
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
