/**
 * 知识运行时随包资源：固定版本受管 Python + 依赖 + 执行器 + 本地 Schema。
 *
 * 唯一构建与核验入口（任务 4「Windows 随包交付」）。打包、产物核验和本地离线
 * 自查都从这里走，避免布局、清单和指纹在多处复写：
 *
 * - `fetch`：按 `knowledge-runtime.lock.json` 的固定版本与 SHA-256 取回官方发行物
 *   和依赖轮子，缓存到仓库外的 `.cache/`；不允许用系统 Python 冒充运行时。
 * - `stage`：生成 `<resources>/knowledge/` 目录树、`NOTICE.md` 和 `manifest.json`
 *   （逐文件 SHA-256、运行时/依赖版本、分发与运行环境指纹）。
 * - `verify`：核对清单与哈希、运行时可执行且与系统隔离、固定入口离线可调用
 *   （协议探测，`--sample` 时用本机 local_only 样本跑 context/facts/assess）。
 *
 * 安装后的布局（Electron `resources/knowledge/`）：
 *
 * ```text
 * knowledge/
 *   manifest.json                                 清单（本目录唯一事实来源）
 *   NOTICE.md                                     来源与许可
 *   runtime/                                      受管 CPython（固定版本）
 *     python.exe  python312.dll  python312.zip ...
 *     Lib/site-packages/<固定依赖>
 *   licenses/<发行物>/<许可文本>
 *   engine/                                      任务 1 固定入口及判定实现
 *     knowledge/local_query/{kb_local_query.py,schema_registry.py}
 *     knowledge/tools/{kbq.py,kbq_assessment.py}
 *     docs/mcu-studio/design/*.schema.json        入口按相对路径解析的本地 Schema
 *   skills/                                       通用 Skill 目录（默认空；项目 kb-* 不随包）
 * ```
 *
 * `engine/` 保持设计仓的相对布局，是因为固定入口用 `Path(__file__).parents[2]`
 * 解析 Schema，不允许为打包改动执行器源码。运行时 `python312._pth` 只列本目录内
 * 的路径（含 `..\engine\knowledge\...`），因此不读系统 Python、用户 site-packages
 * 或 `PYTHONPATH`。
 */
import { spawnSync } from 'node:child_process'
import { createHash, randomBytes } from 'node:crypto'
import {
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { contentDigest } from '../packages/knowledge-assets/src/canonical.ts'

export const RESOURCE_FORMAT = 'mcu-desktop-knowledge-resources/0.1'
export const LOCK_FORMAT = 'mcu-desktop-knowledge-runtime-lock/0.1'

/** 安装后布局；清单是唯一事实来源，别处不再复制这些路径。 */
export const RESOURCE_PATHS = {
  manifest: 'manifest.json',
  notice: 'NOTICE.md',
  runtime: 'runtime',
  python: 'runtime/python.exe',
  pth: 'runtime/python312._pth',
  engine: 'engine',
  entry: 'engine/knowledge/local_query/kb_local_query.py',
  schema: 'engine/docs/mcu-studio/design',
  skills: 'skills',
  licenses: 'licenses',
  sitePackages: 'runtime/Lib/site-packages',
} as const

const HASH_PATTERN = /^[a-f0-9]{64}$/u
const SHA256_FIELD = /^sha256:[a-f0-9]{64}$/u

export const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..')
export const defaultCacheDir = join(repoRoot, '.cache', 'knowledge-runtime', 'artifacts')
export const lockFile = join(dirname(fileURLToPath(import.meta.url)), 'knowledge-runtime.lock.json')

/** 资源核验/构件的可诊断失败；`code` 用于 CLI 与测试断言，不合并成自由文本。 */
export class KnowledgeResourceError extends Error {
  constructor(
    readonly code: string,
    detail: string,
    readonly hint?: string,
  ) {
    super(detail)
    this.name = 'KnowledgeResourceError'
  }
}

export interface LockedRuntime {
  readonly id: string
  readonly version: string
  readonly archive: string
  readonly url: string
  readonly sha256: string
  readonly python_version: string
  readonly implementation: string
  readonly platform: string
  readonly license: string
  readonly license_file: string
  readonly path_entries: readonly string[]
}

export interface LockedDependency {
  readonly name: string
  readonly version: string
  readonly wheel: string
  readonly url: string
  readonly sha256: string
  readonly license: string
}

export interface LockedEngineFile {
  readonly path: string
  readonly sha256: string
}

export interface KnowledgeRuntimeLock {
  readonly format: string
  readonly distribution: { readonly id: string; readonly version: string }
  readonly runtime: LockedRuntime
  readonly dependencies: readonly LockedDependency[]
  readonly engine: { readonly source_env: string; readonly default_source: string; readonly files: readonly LockedEngineFile[] }
  readonly skills: { readonly names: readonly string[] }
}

export interface ResourceFile {
  readonly path: string
  readonly bytes: number
  readonly sha256: string
}

export interface RuntimeIdentity {
  readonly python_version: string
  readonly implementation: string
  readonly platform: string
  readonly version: string
  readonly jsonschema: string
  readonly executable: string
  readonly prefix: string
  readonly base_prefix: string
  readonly isolated: boolean
  readonly path: readonly string[]
}

export interface KnowledgeResourceManifest {
  readonly format: string
  readonly id: string
  readonly version: string
  readonly entry: { readonly path: string; readonly sha256: string }
  readonly python: { readonly path: string; readonly sha256: string; readonly pth: string; readonly path_entries: readonly string[] }
  readonly skills: { readonly root: string; readonly names: readonly string[] }
  readonly schema: { readonly root: string; readonly files: readonly string[] }
  readonly runtime: {
    readonly id: string
    readonly version: string
    readonly source: string
    readonly artifact_sha256: string
    readonly license: string
    readonly python_version: string
    readonly implementation: string
    readonly platform: string
    readonly jsonschema: string
  }
  readonly dependencies: readonly LockedDependency[]
  readonly fingerprints: { readonly distribution: string; readonly runtime: string }
  readonly files: readonly ResourceFile[]
}

export function sha256File(path: string): string {
  return createHash('sha256').update(readFileSync(path)).digest('hex')
}

function sha256Text(text: string): string {
  return createHash('sha256').update(Buffer.from(text, 'utf8')).digest('hex')
}

function sha256Field(value: string): string {
  return `sha256:${value}`
}

function readJson(path: string, label: string): unknown {
  let text: string
  try {
    text = readFileSync(path, 'utf8')
  } catch (error) {
    throw new KnowledgeResourceError('unreadable', `${label} cannot be read: ${error instanceof Error ? error.message : String(error)}`)
  }
  try {
    return JSON.parse(text)
  } catch (error) {
    throw new KnowledgeResourceError('invalid_json', `${label} is not valid JSON: ${error instanceof Error ? error.message : String(error)}`)
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function requireString(value: unknown, label: string): string {
  if (typeof value !== 'string' || value.trim() === '') {
    throw new KnowledgeResourceError('lock_invalid', `${label} must be a non-empty string`)
  }
  return value
}

/** 读取并严格校验固定的运行时锁文件。 */
export function readLock(path = lockFile): KnowledgeRuntimeLock {
  const document = readJson(path, `runtime lock ${path}`)
  if (!isRecord(document)) throw new KnowledgeResourceError('lock_invalid', 'runtime lock must be a JSON object')
  if (document['format'] !== LOCK_FORMAT) {
    throw new KnowledgeResourceError('lock_invalid', `runtime lock format must be ${LOCK_FORMAT}`)
  }
  const distribution = document['distribution']
  if (!isRecord(distribution)) throw new KnowledgeResourceError('lock_invalid', 'runtime lock distribution must be an object')
  const runtime = document['runtime']
  if (!isRecord(runtime)) throw new KnowledgeResourceError('lock_invalid', 'runtime lock runtime must be an object')
  const sha256 = requireString(runtime['sha256'], 'runtime.sha256')
  if (!HASH_PATTERN.test(sha256)) throw new KnowledgeResourceError('lock_invalid', 'runtime.sha256 must be lowercase hex')
  const pathEntries = runtime['path_entries']
  if (!Array.isArray(pathEntries) || pathEntries.length === 0 || pathEntries.some(entry => typeof entry !== 'string')) {
    throw new KnowledgeResourceError('lock_invalid', 'runtime.path_entries must be a non-empty string array')
  }
  const dependencies = document['dependencies']
  if (!Array.isArray(dependencies) || dependencies.length === 0) {
    throw new KnowledgeResourceError('lock_invalid', 'runtime lock dependencies must be a non-empty array')
  }
  const engine = document['engine']
  if (!isRecord(engine) || !Array.isArray(engine['files']) || engine['files'].length === 0) {
    throw new KnowledgeResourceError('lock_invalid', 'runtime lock engine.files must be a non-empty array')
  }
  const engineFiles: LockedEngineFile[] = []
  for (const [index, file] of (engine['files'] as unknown[]).entries()) {
    if (!isRecord(file)) throw new KnowledgeResourceError('lock_invalid', `engine.files[${index}] must be an object`)
    const enginePath = requireString(file['path'], `engine.files[${index}].path`)
    if (isAbsolute(enginePath) || enginePath.includes('..') || /^[\\/]/u.test(enginePath)) {
      throw new KnowledgeResourceError('lock_invalid', `engine.files[${index}].path must be relative without parent segments`)
    }
    const engineSha = requireString(file['sha256'], `engine.files[${index}].sha256`)
    if (!HASH_PATTERN.test(engineSha)) throw new KnowledgeResourceError('lock_invalid', `engine.files[${index}].sha256 must be lowercase hex`)
    engineFiles.push({ path: enginePath.replaceAll('\\', '/'), sha256: engineSha })
  }
  const skills = document['skills']
  if (!isRecord(skills) || !Array.isArray(skills['names'])) {
    throw new KnowledgeResourceError('lock_invalid', 'runtime lock skills.names must be an array')
  }
  const lockedDependencies: LockedDependency[] = []
  for (const [index, entry] of dependencies.entries()) {
    if (!isRecord(entry)) throw new KnowledgeResourceError('lock_invalid', `dependencies[${index}] must be an object`)
    const dependencySha = requireString(entry['sha256'], `dependencies[${index}].sha256`)
    if (!HASH_PATTERN.test(dependencySha)) throw new KnowledgeResourceError('lock_invalid', `dependencies[${index}].sha256 must be lowercase hex`)
    const wheel = requireString(entry['wheel'], `dependencies[${index}].wheel`)
    if (!wheel.endsWith('.whl')) throw new KnowledgeResourceError('lock_invalid', `dependencies[${index}].wheel must be a .whl`)
    lockedDependencies.push({
      name: requireString(entry['name'], `dependencies[${index}].name`),
      version: requireString(entry['version'], `dependencies[${index}].version`),
      wheel,
      url: requireString(entry['url'], `dependencies[${index}].url`),
      sha256: dependencySha,
      license: requireString(entry['license'], `dependencies[${index}].license`),
    })
  }
  return {
    format: LOCK_FORMAT,
    distribution: {
      id: requireString(distribution['id'], 'distribution.id'),
      version: requireString(distribution['version'], 'distribution.version'),
    },
    runtime: {
      id: requireString(runtime['id'], 'runtime.id'),
      version: requireString(runtime['version'], 'runtime.version'),
      archive: requireString(runtime['archive'], 'runtime.archive'),
      url: requireString(runtime['url'], 'runtime.url'),
      sha256,
      python_version: requireString(runtime['python_version'], 'runtime.python_version'),
      implementation: requireString(runtime['implementation'], 'runtime.implementation'),
      platform: requireString(runtime['platform'], 'runtime.platform'),
      license: requireString(runtime['license'], 'runtime.license'),
      license_file: requireString(runtime['license_file'], 'runtime.license_file'),
      path_entries: pathEntries as string[],
    },
    dependencies: lockedDependencies,
    engine: {
      source_env: requireString(engine['source_env'], 'engine.source_env'),
      default_source: requireString(engine['default_source'], 'engine.default_source'),
      files: engineFiles,
    },
    skills: { names: skills['names'] as string[] },
  }
}

/** 运行时锁对应的 Python 解释器 `_pth` 文件名（`3.12.x` → `python312._pth`）。 */
export function pthFileName(pythonVersion: string): string {
  const [major, minor] = pythonVersion.split('.')
  if (major === undefined || minor === undefined || !/^\d+$/u.test(major) || !/^\d+$/u.test(minor)) {
    throw new KnowledgeResourceError('lock_invalid', `runtime.python_version must be <major>.<minor>[.patch]: ${pythonVersion}`)
  }
  return `python${major}${minor}._pth`
}

export interface FetchOptions {
  readonly lock?: KnowledgeRuntimeLock
  readonly cacheDir?: string
  readonly download?: (url: string) => Promise<Uint8Array>
  readonly log?: (line: string) => void
}

interface FetchTarget {
  readonly file: string
  readonly url: string
  readonly sha256: string
}

function artifactTargets(lock: KnowledgeRuntimeLock): FetchTarget[] {
  return [
    { file: lock.runtime.archive, url: lock.runtime.url, sha256: lock.runtime.sha256 },
    ...lock.dependencies.map(dependency => ({ file: dependency.wheel, url: dependency.url, sha256: dependency.sha256 })),
  ]
}

/**
 * 取回固定版本的运行时发行物与依赖轮子。
 *
 * 已缓存且哈希匹配时不联网；缺失或不匹配时下载并按锁文件哈希校验。python.org
 * 发行物可用 `MCU_KNOWLEDGE_RUNTIME_MIRROR` 指向镜像，但校验值始终来自锁文件；
 * 依赖轮子以 PyPI 记录的 SHA-256 为准。
 */
export async function fetchRuntimeArtifacts(options: FetchOptions = {}): Promise<{ cacheDir: string; fetched: string[]; cached: string[] }> {
  const lock = options.lock ?? readLock()
  const cacheDir = options.cacheDir ?? defaultCacheDir
  const download = options.download ?? defaultDownload
  const log = options.log ?? (() => {})
  const mirror = process.env['MCU_KNOWLEDGE_RUNTIME_MIRROR']?.trim()
  mkdirSync(cacheDir, { recursive: true })
  const fetched: string[] = []
  const cached: string[] = []
  for (const target of artifactTargets(lock)) {
    const path = join(cacheDir, target.file)
    if (existsSync(path) && sha256File(path) === target.sha256) {
      cached.push(target.file)
      continue
    }
    const url = mirror !== undefined && mirror !== '' && target.file === lock.runtime.archive
      ? `${mirror.replace(/\/+$/u, '')}/${target.file}`
      : target.url
    log(`fetch ${target.file} <- ${url}`)
    const bytes = await download(url)
    const actual = createHash('sha256').update(bytes).digest('hex')
    if (actual !== target.sha256) {
      throw new KnowledgeResourceError('artifact_hash_mismatch', `${target.file} SHA-256 ${actual} does not match the locked ${target.sha256}`, 'refuse to stage an unverified runtime artifact')
    }
    writeFileSync(path, bytes)
    fetched.push(target.file)
  }
  return { cacheDir, fetched, cached }
}

async function defaultDownload(url: string): Promise<Uint8Array> {
  const response = await fetch(url)
  if (!response.ok) throw new KnowledgeResourceError('download_failed', `GET ${url} failed with ${response.status} ${response.statusText}`)
  return new Uint8Array(await response.arrayBuffer())
}

function extractArchive(archive: string, destination: string): void {
  mkdirSync(destination, { recursive: true })
  // Windows 自带 bsdtar 可解析 zip 与 wheel（同为 zip）；不引入打包期依赖。
  const result = spawnSync('tar', ['-xf', archive, '-C', destination], { encoding: 'utf8', windowsHide: true })
  if (result.error !== undefined || result.status !== 0) {
    throw new KnowledgeResourceError(
      'artifact_extract_failed',
      `cannot extract ${archive}: ${result.error?.message ?? result.stderr?.trim() ?? `tar exited ${result.status ?? 'unknown'}`}`,
    )
  }
}

function walkFiles(directory: string, prefix = ''): string[] {
  const files: string[] = []
  for (const entry of readdirSync(join(directory, prefix), { withFileTypes: true })) {
    const path = prefix === '' ? entry.name : `${prefix}/${entry.name}`
    if (entry.isDirectory()) files.push(...walkFiles(directory, path))
    else if (entry.isFile()) files.push(path)
  }
  return files
}

function inventory(directory: string): ResourceFile[] {
  return walkFiles(directory)
    .sort((left, right) => (left < right ? -1 : left > right ? 1 : 0))
    .map((path) => {
      const absolute = join(directory, ...path.split('/'))
      return { path, bytes: statSync(absolute).size, sha256: sha256File(absolute) }
    })
}

function pythonEnvironment(cwd: string): NodeJS.ProcessEnv {
  // 干净解释器环境：不继承 PYTHONPATH/PYTHONHOME/PYTHONSTARTUP，且禁用用户 site。
  return {
    SystemRoot: process.env['SystemRoot'] ?? 'C:\\Windows',
    PATH: process.env['PATH'] ?? '',
    TEMP: cwd,
    TMP: cwd,
    PYTHONUTF8: '1',
    PYTHONDONTWRITEBYTECODE: '1',
    PYTHONNOUSERSITE: '1',
  }
}

const IDENTITY_PROBE = [
  'import json, platform, sys',
  'from importlib.metadata import version',
  'print(json.dumps({',
  '  "python_version": platform.python_version(),',
  '  "implementation": platform.python_implementation(),',
  '  "platform": sys.platform,',
  '  "version": sys.version,',
  '  "jsonschema": version("jsonschema"),',
  '  "executable": sys.executable,',
  '  "prefix": sys.prefix,',
  '  "base_prefix": sys.base_prefix,',
  '  "isolated": bool(sys.flags.isolated),',
  '  "path": sys.path,',
  '}))',
].join('\n')

export interface ProbeResult {
  readonly status: number | null
  readonly stdout: string
  readonly stderr: string
}

/** 用随包解释器执行一段脚本（不加宿主信封，不读工作区）。 */
function runPython(python: string, args: readonly string[], options: { readonly cwd: string; readonly stdin?: string }): ProbeResult {
  const result = spawnSync(python, [...args], {
    cwd: options.cwd,
    input: options.stdin ?? '',
    encoding: 'utf8',
    timeout: 120_000,
    windowsHide: true,
    env: pythonEnvironment(options.cwd),
  })
  if (result.error !== undefined) {
    throw new KnowledgeResourceError('runtime_unavailable', `cannot start the managed interpreter ${python}: ${result.error.message}`)
  }
  return { status: result.status, stdout: result.stdout ?? '', stderr: result.stderr ?? '' }
}

function inside(root: string, candidate: string): boolean {
  const tail = relative(resolve(root), resolve(candidate))
  return tail === '' || (!isAbsolute(tail) && tail !== '..' && !tail.startsWith(`..${sep}`))
}

function createTempDir(): string {
  const directory = join(tmpdir(), `mcu-kb-probe-${randomBytes(6).toString('hex')}`)
  mkdirSync(directory, { recursive: true })
  return directory
}

export interface RuntimeProbeOptions {
  readonly python: string
  readonly bundleRoot: string
  readonly cwd: string
}

/**
 * 解释器身份与隔离性：版本/实现/平台/`jsonschema`，且 `sys.path` 全部位于资源包内。
 *
 * 资源包内 = 运行时可读执行器与本地 Schema 的 `engine/`，但不含系统 Python、
 * 用户 site-packages、工作区或 `PYTHONPATH`。
 */
export function probeRuntimeIdentity(options: RuntimeProbeOptions): RuntimeIdentity {
  const result = runPython(options.python, ['-c', IDENTITY_PROBE], { cwd: options.cwd })
  if (result.status !== 0) {
    throw new KnowledgeResourceError('runtime_unavailable', `managed interpreter failed: ${result.stderr.trim() || `exit ${result.status ?? 'unknown'}`}`)
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(result.stdout)
  } catch (error) {
    throw new KnowledgeResourceError('runtime_unavailable', `managed interpreter identity is not JSON: ${error instanceof Error ? error.message : String(error)}`)
  }
  if (!isRecord(parsed) || !Array.isArray(parsed['path'])) {
    throw new KnowledgeResourceError('runtime_unavailable', 'managed interpreter identity is malformed')
  }
  const identity: RuntimeIdentity = {
    python_version: String(parsed['python_version']),
    implementation: String(parsed['implementation']),
    platform: String(parsed['platform']),
    version: String(parsed['version']),
    jsonschema: String(parsed['jsonschema']),
    executable: String(parsed['executable']),
    prefix: String(parsed['prefix']),
    base_prefix: String(parsed['base_prefix']),
    isolated: parsed['isolated'] === true,
    path: (parsed['path'] as unknown[]).map(entry => String(entry)),
  }
  const outside = identity.path.filter(entry => entry !== '' && !inside(options.bundleRoot, entry))
  if (outside.length > 0) {
    throw new KnowledgeResourceError(
      'runtime_not_isolated',
      `managed interpreter imports from outside the resource bundle: ${outside.join(', ')}`,
      'a packaged runtime must not read the system Python, the user site-packages, the workspace or PYTHONPATH',
    )
  }
  return identity
}

export interface ContractProbeResult {
  readonly exitCode: number | null
  readonly code: string
  readonly stderr: string
}

/**
 * 固定入口离线可调用性：无 request 的宿主信封必须得到契约错误回执（退出 2）。
 *
 * 这一步真正加载了受管解释器、`jsonschema`、本地 Schema 注册表和任务 1 入口；
 * 成功回执由 `--sample` 的 context/facts/assess 覆盖。
 */
export function probeContract(entry: string, cwd: string, python: string): ContractProbeResult {
  const result = runPython(python, ['-B', entry], { cwd, stdin: `${JSON.stringify({ contract: 'mcu-kb-local-query/0.1' })}\n` })
  let code = ''
  if (result.stdout.trim() !== '') {
    try {
      const receipt = JSON.parse(result.stdout) as unknown
      if (isRecord(receipt) && isRecord(receipt['error']) && typeof receipt['error']['code'] === 'string') code = receipt['error']['code']
    } catch {
      code = ''
    }
  }
  return { exitCode: result.status, code, stderr: result.stderr.trim() }
}

export interface SampleProbeOptions {
  /** 本机 local_only 样本目录：`hardware/`、`release.json`、`snapshot.json`、`ruleset.json`、`sdk-binding.json`。 */
  readonly sampleRoot: string
  readonly entry: string
  readonly python: string
  readonly cwd: string
}

export interface SampleProbeReport {
  readonly context: { readonly exitCode: number | null; readonly contextRef: string }
  readonly facts: { readonly exitCode: number | null; readonly status: string; readonly bytes: number; readonly evidenceRefs: number }
  readonly assess: { readonly exitCode: number | null; readonly status: string; readonly snapshotRef: string } | null
  readonly executionProfile: Record<string, unknown>
}

function sampleJson(sampleRoot: string, name: string): Record<string, unknown> {
  const value = readJson(join(sampleRoot, name), `sample ${name}`)
  if (!isRecord(value)) throw new KnowledgeResourceError('sample_invalid', `sample ${name} must be a JSON object`)
  return value
}

/**
 * 用本机导入的 local_only 样本跑一次真实离线调用（context → facts → assess）。
 *
 * 样本和资产只在本机，不进安装包；这里构造的是任务 1 的宿主信封，不经过模型。
 */
export function probeSample(options: SampleProbeOptions): SampleProbeReport {
  const release = sampleJson(options.sampleRoot, 'release.json')
  const snapshot = sampleJson(options.sampleRoot, 'snapshot.json')
  const target = snapshot['target']
  if (!isRecord(target) || typeof target['instance'] !== 'string') {
    throw new KnowledgeResourceError('sample_invalid', 'sample snapshot.json target.instance is required')
  }
  const instanceRef = target['instance']
  const identityTarget = Object.fromEntries(Object.entries(target).filter(([key]) => key !== 'instance'))
  const baseInput: Record<string, unknown> = { id: 'basis:sample-usart1' }
  for (const key of ['clock_inputs', 'board_inputs', 'project_resources']) {
    if (snapshot[key] !== undefined) baseInput[key] = snapshot[key]
  }
  const base = { ...baseInput, content_fingerprint: contentDigest(baseInput) }
  const contextRef = `ctx_${randomBytes(16).toString('hex')}`
  const binding = {
    context_ref: contextRef,
    source: 'catalog',
    target,
    assessment_profile: 'hardware_config',
    release,
    base_snapshot: base,
    sections: ['capabilities', 'pins', 'resources', 'clocks'],
    defaults: { max_abs_baud_error_ppm: 7000, baud_tolerance_source_ref: 'sample:project.constraints' },
  }
  const assets = [
    { kind: 'hardware', ref: release['package'], directory: join(options.sampleRoot, 'hardware') },
    { kind: 'ruleset', ref: release['ruleset_ref'], path: join(options.sampleRoot, 'ruleset.json') },
    { kind: 'sdk_binding', ref: release['sdk_binding_ref'], path: join(options.sampleRoot, 'sdk-binding.json') },
  ]
  const invoke = (argumentsValue: Record<string, unknown>): { exitCode: number | null; receipt: Record<string, unknown> } => {
    const document = {
      contract: 'mcu-kb-local-query/0.1',
      request: { contract: 'mcu-kb-local-query/0.1', request_id: `req-${randomBytes(8).toString('hex')}`, arguments: argumentsValue },
      host: {
        context: binding,
        assets,
        ...(argumentsValue['operation'] === 'assess' ? { proposal_snapshot_id: `snap:probe-${randomBytes(6).toString('hex')}` } : {}),
        timeout_s: 60,
      },
    }
    const result = runPython(options.python, ['-B', options.entry], { cwd: options.cwd, stdin: `${JSON.stringify(document)}\n` })
    let receipt: Record<string, unknown> = {}
    try {
      const parsed = JSON.parse(result.stdout) as unknown
      if (isRecord(parsed)) receipt = parsed
    } catch {
      receipt = {}
    }
    if (result.status !== 0 || isRecord(receipt['error'])) {
      const detail = isRecord(receipt['error']) ? String(receipt['error']['detail'] ?? receipt['error']['code']) : result.stderr.trim()
      throw new KnowledgeResourceError('sample_call_failed', `${String(argumentsValue['operation'])} failed (exit ${result.status ?? 'unknown'}): ${detail}`)
    }
    return { exitCode: result.status, receipt }
  }
  const context = invoke({ operation: 'context', source: 'catalog', target: identityTarget, hardware_ref: release['package'] })
  const contextData = context.receipt['data']
  if (!isRecord(contextData) || contextData['context_ref'] !== contextRef) {
    throw new KnowledgeResourceError('sample_call_failed', 'context receipt does not echo the host-generated context_ref')
  }
  const profile = contextData['execution_profile']
  if (!isRecord(profile)) throw new KnowledgeResourceError('sample_call_failed', 'context receipt carries no execution_profile')
  const facts = invoke({ operation: 'facts', context_ref: contextRef, instance_ref: instanceRef, section: 'pins', limit: 24 })
  const factsData = facts.receipt['data']
  const projection = isRecord(factsData) && isRecord(factsData['projection']) ? factsData['projection'] : {}
  const evidenceRefs = isRecord(factsData) && Array.isArray(factsData['evidence_refs']) ? factsData['evidence_refs'].length : 0
  const configuration = isRecord(snapshot['configuration']) ? snapshot['configuration'] : null
  let assess: SampleProbeReport['assess'] = null
  if (configuration !== null) {
    const { baud_tolerance_source_ref: _tolerance, max_abs_baud_error_ppm: _ppm, ...proposal } = configuration
    const receipt = invoke({
      operation: 'assess',
      context_ref: contextRef,
      instance_ref: instanceRef,
      assessment_profile: 'hardware_config',
      assessment_scope: 'package',
      proposal,
    })
    const data = receipt.receipt['data']
    const result = isRecord(data) && isRecord(data['result']) ? data['result'] : {}
    const snapshotRef = isRecord(data) && isRecord(data['snapshot_ref']) ? data['snapshot_ref'] : {}
    assess = { exitCode: receipt.exitCode, status: String(result['status'] ?? 'unknown'), snapshotRef: String(snapshotRef['id'] ?? '') }
  }
  return {
    context: { exitCode: context.exitCode, contextRef },
    facts: { exitCode: facts.exitCode, status: isRecord(factsData) ? String(factsData['status'] ?? '') : '', bytes: Buffer.byteLength(JSON.stringify(projection), 'utf8'), evidenceRefs },
    assess,
    executionProfile: profile,
  }
}

export interface StageOptions {
  readonly target: string
  readonly lock: KnowledgeRuntimeLock
  readonly cacheDir: string
  readonly sourceRoot: string
  /** 可选：源码树通用 Skill 目录；缺省时只保留空 `skills/` 目录。 */
  readonly skillsRoot?: string
  readonly log?: (line: string) => void
}

type FingerprintInput = Pick<
  KnowledgeResourceManifest,
  'format' | 'id' | 'version' | 'runtime' | 'dependencies' | 'entry' | 'python' | 'schema' | 'skills' | 'files'
>

/** 分发指纹：运行时发行物 + 依赖轮子 + 执行器/Schema/Skill 文件。 */
function distributionFingerprint(manifest: FingerprintInput): string {
  const pick = (prefix: string): ResourceFile[] => manifest.files.filter(file => file.path.startsWith(prefix))
  return contentDigest({
    format: manifest.format,
    id: manifest.id,
    version: manifest.version,
    runtime: { id: manifest.runtime.id, version: manifest.runtime.version, artifact_sha256: manifest.runtime.artifact_sha256 },
    dependencies: manifest.dependencies
      .map(dependency => ({ name: dependency.name, version: dependency.version, sha256: sha256Field(dependency.sha256) }))
      .sort((left, right) => (left.name < right.name ? -1 : left.name > right.name ? 1 : 0)),
    entry: manifest.entry,
    schema: manifest.schema,
    skills: manifest.skills,
    engine_files: pick(`${RESOURCE_PATHS.engine}/`).map(file => ({ path: file.path, sha256: file.sha256 })),
    skill_files: pick(`${RESOURCE_PATHS.skills}/`).map(file => ({ path: file.path, sha256: file.sha256 })),
  })
}

/** 运行环境指纹：解释器身份 + 分发指纹（覆盖运行时与依赖发行清单）。 */
export function runtimeFingerprint(
  distribution: string,
  identity: Pick<RuntimeIdentity, 'python_version' | 'version' | 'implementation' | 'platform' | 'jsonschema'>,
): string {
  return contentDigest({
    distribution,
    python: identity.version,
    python_version: identity.python_version,
    implementation: identity.implementation,
    platform: identity.platform,
    jsonschema: identity.jsonschema,
  })
}

function noticeText(lock: KnowledgeRuntimeLock): string {
  const dependencies = lock.dependencies
    .slice()
    .sort((left, right) => (left.name < right.name ? -1 : left.name > right.name ? 1 : 0))
  return [
    '# 知识运行时随包资源：来源与许可',
    '',
    '本目录由 `scripts/knowledge-resources.ts` 按 `scripts/knowledge-runtime.lock.json` 生成；',
    '逐文件 SHA-256、版本与指纹见 `manifest.json`。运行时不读取系统 Python、用户 site-packages 或网络。',
    '',
    '## 受管运行时',
    '',
    `- ${lock.runtime.id}（Python ${lock.runtime.python_version}，${lock.runtime.implementation}）`,
    `- 发行物：${lock.runtime.url}`,
    `- SHA-256：\`${lock.runtime.sha256}\``,
    `- 许可：${lock.runtime.license}，原文见 \`${RESOURCE_PATHS.runtime}/${lock.runtime.license_file}\``,
    '',
    '## 固定依赖',
    '',
    '| 包 | 版本 | 轮子 SHA-256 | 许可 |',
    '|---|---|---|---|',
    ...dependencies.map(dependency =>
      `| ${dependency.name} | ${dependency.version} | \`${dependency.sha256}\` | ${dependency.license}（原文见 \`${RESOURCE_PATHS.licenses}/${dependency.name}-${dependency.version}/\`） |`),
    '',
    '## 执行器与本地 Schema',
    '',
    '来源：知识库设计仓 `knowledge/local_query/`、`knowledge/tools/` 与 `docs/mcu-studio/design/`，',
    '按《知识库首版接入实施方案》任务 1 的固定版本随包交付。入口按设计仓相对布局解析本地 Schema，',
    '因此 `engine/` 保留 `knowledge/` 与 `docs/mcu-studio/design/` 的上级目录结构。文件哈希见 manifest `files`。',
    '',
    '## 通用 Skill',
    '',
    '通用 Skill 不再随应用仓库交付；`skills/` 目录默认空。系列知识库 Skill 按项目 `.agent/` 安装，',
    `不进入随包资源。正文与 Reference 只由 Pi 的 \`read_skill\` 按需加载。`,
    '',
  ].join('\n')
}

/**
 * 为已就位的资源目录写 `manifest.json`：逐文件清单、版本与两级指纹。
 *
 * `stage` 用它落盘；单独可用是为审核/测试提供“只封清单、不重建运行时”的入口。
 */
export function sealResourceManifest(options: SealOptions): { manifest: KnowledgeResourceManifest; manifestSha256: string } {
  const log = options.log ?? (() => {})
  const target = resolve(options.target)
  const { lock, identity } = options
  const pth = pthFileName(lock.runtime.python_version)
  const pathEntries = lock.runtime.path_entries.map(entry => entry.replaceAll('/', '\\'))
  const files = inventory(target)
  const entry = files.find(file => file.path === RESOURCE_PATHS.entry)
  if (entry === undefined) throw new KnowledgeResourceError('manifest_invalid', `the staged tree has no fixed entry at ${RESOURCE_PATHS.entry}`)
  const python = files.find(file => file.path === RESOURCE_PATHS.python)
  if (python === undefined) throw new KnowledgeResourceError('manifest_invalid', `the staged tree has no managed interpreter at ${RESOURCE_PATHS.python}`)
  const schemaFiles = files
    .filter(file => file.path.startsWith(`${RESOURCE_PATHS.schema}/`))
    .map(file => file.path.slice(RESOURCE_PATHS.schema.length + 1))
    .sort()
  if (schemaFiles.length === 0) throw new KnowledgeResourceError('manifest_invalid', `the staged tree has no local Schema under ${RESOURCE_PATHS.schema}`)
  const base: FingerprintInput = {
    format: RESOURCE_FORMAT,
    id: lock.distribution.id,
    version: lock.distribution.version,
    entry: { path: entry.path, sha256: sha256Field(entry.sha256) },
    python: {
      path: python.path,
      sha256: sha256Field(python.sha256),
      pth: `${RESOURCE_PATHS.runtime}/${pth}`,
      path_entries: pathEntries,
    },
    skills: { root: RESOURCE_PATHS.skills, names: [...lock.skills.names].sort() },
    schema: { root: RESOURCE_PATHS.schema, files: schemaFiles },
    runtime: {
      id: lock.runtime.id,
      version: lock.runtime.version,
      source: lock.runtime.url,
      artifact_sha256: sha256Field(lock.runtime.sha256),
      license: lock.runtime.license,
      python_version: identity.python_version,
      implementation: identity.implementation,
      platform: identity.platform,
      jsonschema: identity.jsonschema,
    },
    dependencies: lock.dependencies.slice().sort((left, right) => (left.name < right.name ? -1 : left.name > right.name ? 1 : 0)),
    files,
  }
  const distribution = distributionFingerprint(base)
  const manifest: KnowledgeResourceManifest = {
    ...base,
    fingerprints: { distribution, runtime: runtimeFingerprint(distribution, identity) },
  }
  const text = `${JSON.stringify(manifest, null, 2)}\n`
  writeFileSync(join(target, RESOURCE_PATHS.manifest), text, 'utf8')
  const manifestSha256 = sha256Text(text)
  log(`sealed ${files.length} files; distribution ${distribution}; runtime ${manifest.fingerprints.runtime}`)
  return { manifest, manifestSha256 }
}

export interface SealOptions {
  readonly target: string
  readonly lock: KnowledgeRuntimeLock
  readonly identity: RuntimeIdentity
  readonly log?: (line: string) => void
}

/**
 * 生成随包资源目录：解压受管运行时、安装固定轮子、复制执行器/Schema/Skill、
 * 生成 `NOTICE.md`、逐文件清单和指纹，最后写 `manifest.json`。
 */
export function stageKnowledgeResources(options: StageOptions): { manifest: KnowledgeResourceManifest; manifestSha256: string; target: string } {
  const log = options.log ?? (() => {})
  if (process.platform !== 'win32') {
    throw new KnowledgeResourceError('unsupported_platform', `the managed runtime is win-${process.arch}; staging runs on Windows only (got ${process.platform})`)
  }
  const { lock } = options
  const cache = options.cacheDir
  const targets = artifactTargets(lock)
  const missing = targets.filter(target => !existsSync(join(cache, target.file)))
  if (missing.length > 0) {
    throw new KnowledgeResourceError(
      'artifact_missing',
      `runtime artifacts are not cached: ${missing.map(target => target.file).join(', ')}`,
      'run `pnpm knowledge:resources:fetch` (network, hash-pinned) before packing',
    )
  }
  for (const target of targets) {
    const actual = sha256File(join(cache, target.file))
    if (actual !== target.sha256) {
      throw new KnowledgeResourceError('artifact_hash_mismatch', `${target.file} SHA-256 ${actual} does not match the locked ${target.sha256}`)
    }
  }
  const target = resolve(options.target)
  rmSync(target, { recursive: true, force: true })
  mkdirSync(target, { recursive: true })
  log(`stage ${target}`)

  const runtimeDir = join(target, RESOURCE_PATHS.runtime)
  extractArchive(join(cache, lock.runtime.archive), runtimeDir)
  const pth = pthFileName(lock.runtime.python_version)
  const pthPath = join(runtimeDir, pth)
  if (!existsSync(pthPath)) {
    throw new KnowledgeResourceError('runtime_invalid', `the runtime archive has no ${pth}`)
  }
  const pathEntries = lock.runtime.path_entries.map(entry => entry.replaceAll('/', '\\'))
  writeFileSync(pthPath, `${pathEntries.join('\n')}\n`, 'utf8')

  const sitePackages = join(target, RESOURCE_PATHS.sitePackages)
  mkdirSync(sitePackages, { recursive: true })
  for (const dependency of lock.dependencies) {
    extractArchive(join(cache, dependency.wheel), sitePackages)
    const distName = `${dependency.name.replaceAll('-', '_')}-${dependency.version}.dist-info`
    const distInfo = readdirSync(sitePackages).find(name => name.toLowerCase() === distName.toLowerCase())
    if (distInfo === undefined) {
      throw new KnowledgeResourceError('dependency_invalid', `${dependency.wheel} did not install ${distName}`)
    }
    const licenseDirectory = join(sitePackages, distInfo, 'licenses')
    if (existsSync(licenseDirectory)) {
      for (const licenseFile of readdirSync(licenseDirectory)) {
        const destination = join(target, RESOURCE_PATHS.licenses, `${dependency.name}-${dependency.version}`)
        mkdirSync(destination, { recursive: true })
        cpSync(join(licenseDirectory, licenseFile), join(destination, licenseFile))
      }
    }
  }

  for (const file of lock.engine.files) {
    const source = join(options.sourceRoot, ...file.path.split('/'))
    if (!existsSync(source)) {
      throw new KnowledgeResourceError('engine_missing', `engine source file is missing: ${source}`, 'point MCU_KB_DESIGN_ROOT at the knowledge design repository')
    }
    const actual = sha256File(source)
    if (actual !== file.sha256) {
      throw new KnowledgeResourceError(
        'engine_hash_mismatch',
        `${file.path} SHA-256 ${actual} does not match the locked ${file.sha256}`,
        'the executor/Schema baseline moved; re-record the lock only after reviewing the change',
      )
    }
    const destination = join(target, RESOURCE_PATHS.engine, ...file.path.split('/'))
    mkdirSync(dirname(destination), { recursive: true })
    cpSync(source, destination)
  }

  const skillsTarget = join(target, RESOURCE_PATHS.skills)
  mkdirSync(skillsTarget, { recursive: true })
  if (options.skillsRoot !== undefined && existsSync(options.skillsRoot)) {
    cpSync(options.skillsRoot, skillsTarget, { recursive: true })
  }
  for (const name of lock.skills.names) {
    if (!existsSync(join(skillsTarget, name, 'SKILL.md'))) {
      throw new KnowledgeResourceError('skills_invalid', `打包的 Skill 目录缺少 ${name}/SKILL.md`)
    }
  }

  writeFileSync(join(target, RESOURCE_PATHS.notice), noticeText(lock), 'utf8')

  const probeCwd = createTempDir()
  const identity = probeRuntimeIdentity({ python: join(target, RESOURCE_PATHS.python), bundleRoot: target, cwd: probeCwd })
  rmSync(probeCwd, { recursive: true, force: true })
  if (identity.python_version !== lock.runtime.python_version) {
    throw new KnowledgeResourceError('runtime_mismatch', `managed interpreter is ${identity.python_version}, lock pins ${lock.runtime.python_version}`)
  }
  if (identity.implementation !== lock.runtime.implementation || identity.platform !== lock.runtime.platform) {
    throw new KnowledgeResourceError('runtime_mismatch', `managed interpreter is ${identity.implementation}/${identity.platform}`)
  }
  const jsonschemaPin = lock.dependencies.find(dependency => dependency.name === 'jsonschema')
  if (jsonschemaPin !== undefined && identity.jsonschema !== jsonschemaPin.version) {
    throw new KnowledgeResourceError('dependency_mismatch', `jsonschema is ${identity.jsonschema}, lock pins ${jsonschemaPin.version}`)
  }

  const sealed = sealResourceManifest({ target, lock, identity, log })
  return { ...sealed, target }
}

export interface VerifyProbes {
  readonly identity?: (python: string, bundleRoot: string, cwd: string) => RuntimeIdentity
  readonly contract?: (entry: string, python: string, cwd: string) => ContractProbeResult
  readonly sample?: (options: SampleProbeOptions) => SampleProbeReport
}

export interface VerifyOptions {
  readonly resourcesRoot: string
  readonly sampleRoot?: string | undefined
  /** 测试注入点：默认用真实受管解释器探测。 */
  readonly probes?: VerifyProbes | undefined
}

export interface VerifyReport {
  readonly ok: boolean
  readonly errors: readonly { readonly code: string; readonly detail: string }[]
  readonly manifestSha256?: string
  readonly manifest?: KnowledgeResourceManifest
  readonly identity?: RuntimeIdentity
  readonly contract?: ContractProbeResult
  readonly sample?: SampleProbeReport
}

function requireManifestField(value: unknown, label: string, pattern?: RegExp): string {
  if (typeof value !== 'string' || value === '') {
    throw new KnowledgeResourceError('manifest_invalid', `${label} must be a non-empty string`)
  }
  if (pattern !== undefined && !pattern.test(value)) {
    throw new KnowledgeResourceError('manifest_invalid', `${label} has an unexpected value: ${value}`)
  }
  return value
}

/** 解析并校验随包清单的最小形状；未知格式一律失败关闭。 */
export function parseManifest(text: string): KnowledgeResourceManifest {
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch (error) {
    throw new KnowledgeResourceError('manifest_invalid', `manifest.json is not valid JSON: ${error instanceof Error ? error.message : String(error)}`)
  }
  if (!isRecord(parsed)) throw new KnowledgeResourceError('manifest_invalid', 'manifest.json must be a JSON object')
  if (parsed['format'] !== RESOURCE_FORMAT) {
    throw new KnowledgeResourceError('manifest_invalid', `manifest.json format must be ${RESOURCE_FORMAT}`)
  }
  const entry = parsed['entry']
  const python = parsed['python']
  const skills = parsed['skills']
  const schema = parsed['schema']
  const runtime = parsed['runtime']
  const fingerprints = parsed['fingerprints']
  if (!isRecord(entry) || !isRecord(python) || !isRecord(skills) || !isRecord(schema) || !isRecord(runtime) || !isRecord(fingerprints)) {
    throw new KnowledgeResourceError('manifest_invalid', 'manifest.json lacks entry/python/skills/schema/runtime/fingerprints objects')
  }
  requireManifestField(entry['path'], 'entry.path')
  requireManifestField(entry['sha256'], 'entry.sha256', SHA256_FIELD)
  requireManifestField(python['path'], 'python.path')
  requireManifestField(python['sha256'], 'python.sha256', SHA256_FIELD)
  requireManifestField(python['pth'], 'python.pth')
  requireManifestField(skills['root'], 'skills.root')
  requireManifestField(schema['root'], 'schema.root')
  requireManifestField(runtime['id'], 'runtime.id')
  requireManifestField(runtime['version'], 'runtime.version')
  requireManifestField(runtime['python_version'], 'runtime.python_version')
  requireManifestField(runtime['jsonschema'], 'runtime.jsonschema')
  requireManifestField(fingerprints['distribution'], 'fingerprints.distribution', SHA256_FIELD)
  requireManifestField(fingerprints['runtime'], 'fingerprints.runtime', SHA256_FIELD)
  if (!Array.isArray(skills['names'])) throw new KnowledgeResourceError('manifest_invalid', 'skills.names must be an array')
  if (!Array.isArray(schema['files']) || schema['files'].length === 0) throw new KnowledgeResourceError('manifest_invalid', 'schema.files must be a non-empty array')
  if (!Array.isArray(parsed['files']) || parsed['files'].length === 0) throw new KnowledgeResourceError('manifest_invalid', 'files must be a non-empty array')
  if (!Array.isArray(parsed['dependencies'])) throw new KnowledgeResourceError('manifest_invalid', 'dependencies must be an array')
  if (!Array.isArray(python['path_entries']) || python['path_entries'].length === 0) throw new KnowledgeResourceError('manifest_invalid', 'python.path_entries must be a non-empty array')
  return parsed as unknown as KnowledgeResourceManifest
}

/**
 * 核验一个已安装/已暂存的随包资源目录。
 *
 * 覆盖：清单存在且格式正确、逐文件哈希、无未登记文件、入口/解释器/Skill/Schema
 * 存在、指纹与内容一致、受管解释器可运行且与系统隔离、固定入口离线可调用；
 * `sampleRoot` 给出时再跑一次本机 local_only 样本的 context/facts/assess。
 */
export function verifyKnowledgeResources(options: VerifyOptions): VerifyReport {
  const errors: { code: string; detail: string }[] = []
  const root = resolve(options.resourcesRoot)
  const fail = (error: unknown): void => {
    const code = error instanceof KnowledgeResourceError ? error.code : 'internal'
    errors.push({ code, detail: error instanceof Error ? error.message : String(error) })
  }
  if (!existsSync(root) || !statSync(root).isDirectory()) {
    return { ok: false, errors: [{ code: 'resources_missing', detail: `knowledge resources are not installed: ${root}` }] }
  }
  const manifestPath = join(root, RESOURCE_PATHS.manifest)
  if (!existsSync(manifestPath)) {
    return {
      ok: false,
      errors: [{ code: 'manifest_missing', detail: `${manifestPath} is missing; the packaged app has no verified knowledge runtime` }],
    }
  }
  const manifestText = readFileSync(manifestPath, 'utf8')
  let manifest: KnowledgeResourceManifest
  try {
    manifest = parseManifest(manifestText)
  } catch (error) {
    fail(error)
    return { ok: false, errors }
  }
  const manifestSha256 = sha256Text(manifestText)

  const registered = new Map<string, ResourceFile>()
  for (const file of manifest.files) {
    if (registered.has(file.path)) {
      errors.push({ code: 'manifest_invalid', detail: `duplicate manifest entry ${file.path}` })
      continue
    }
    registered.set(file.path, file)
  }
  for (const file of manifest.files) {
    const absolute = join(root, ...file.path.split('/'))
    if (!existsSync(absolute)) {
      errors.push({ code: 'missing_file', detail: `${file.path} is listed in manifest.json but missing on disk` })
      continue
    }
    const bytes = statSync(absolute).size
    if (bytes !== file.bytes) {
      errors.push({ code: 'size_mismatch', detail: `${file.path} is ${bytes} bytes, manifest says ${file.bytes}` })
      continue
    }
    const actual = sha256File(absolute)
    if (actual !== file.sha256) {
      errors.push({ code: 'hash_mismatch', detail: `${file.path} SHA-256 ${actual} does not match the manifest ${file.sha256}` })
    }
  }
  for (const path of walkFiles(root)) {
    if (path === RESOURCE_PATHS.manifest) continue
    if (!registered.has(path)) errors.push({ code: 'unregistered_file', detail: `${path} is not listed in manifest.json` })
  }

  const entryPath = join(root, ...manifest.entry.path.split('/'))
  const pythonPath = join(root, ...manifest.python.path.split('/'))
  const skillsRoot = join(root, ...manifest.skills.root.split('/'))
  const schemaRoot = join(root, ...manifest.schema.root.split('/'))
  for (const [label, manifestPathValue, absolute] of [
    ['entry', manifest.entry.path, entryPath],
    ['python', manifest.python.path, pythonPath],
  ] as const) {
    if (!existsSync(absolute) || !statSync(absolute).isFile()) {
      errors.push({ code: `${label}_missing`, detail: `${label} ${manifestPathValue} does not exist under the resource root` })
    }
  }
  for (const name of manifest.skills.names) {
    if (!existsSync(join(skillsRoot, name, 'SKILL.md'))) {
      errors.push({ code: 'skill_missing', detail: `${manifest.skills.root}/${name}/SKILL.md is missing` })
    }
  }
  for (const file of manifest.schema.files) {
    if (!existsSync(join(schemaRoot, ...file.split('/')))) {
      errors.push({ code: 'schema_missing', detail: `${manifest.schema.root}/${file} is missing` })
    }
  }
  const expectedDistribution = distributionFingerprint(manifest)
  if (expectedDistribution !== manifest.fingerprints.distribution) {
    errors.push({
      code: 'fingerprint_mismatch',
      detail: `manifest distribution fingerprint ${manifest.fingerprints.distribution} does not match its content ${expectedDistribution}`,
    })
  }

  let identity: RuntimeIdentity | undefined
  let contract: ContractProbeResult | undefined
  let sample: SampleProbeReport | undefined
  if (errors.length === 0) {
    const cwd = createTempDir()
    try {
      identity = (options.probes?.identity ?? ((python, bundleRoot, probeCwd) => probeRuntimeIdentity({ python, bundleRoot, cwd: probeCwd })))(pythonPath, root, cwd)
      if (identity.python_version !== manifest.runtime.python_version) {
        errors.push({ code: 'runtime_mismatch', detail: `managed interpreter is ${identity.python_version}, manifest says ${manifest.runtime.python_version}` })
      }
      if (identity.implementation !== manifest.runtime.implementation || identity.platform !== manifest.runtime.platform) {
        errors.push({ code: 'runtime_mismatch', detail: `managed interpreter is ${identity.implementation}/${identity.platform}, manifest says ${manifest.runtime.implementation}/${manifest.runtime.platform}` })
      }
      if (identity.jsonschema !== manifest.runtime.jsonschema) {
        errors.push({ code: 'dependency_mismatch', detail: `jsonschema is ${identity.jsonschema}, manifest says ${manifest.runtime.jsonschema}` })
      }
      const expectedRuntime = runtimeFingerprint(manifest.fingerprints.distribution, identity)
      if (expectedRuntime !== manifest.fingerprints.runtime) {
        errors.push({ code: 'fingerprint_mismatch', detail: `manifest runtime fingerprint does not match the probed interpreter (${expectedRuntime})` })
      }
      const pthPath = join(root, ...manifest.python.pth.split('/'))
      const pthText = existsSync(pthPath) ? readFileSync(pthPath, 'utf8') : ''
      for (const entry of manifest.python.path_entries) {
        if (!pthText.split(/\r?\n/u).includes(entry)) {
          errors.push({ code: 'runtime_path_entry_missing', detail: `${manifest.python.pth} lost the path entry ${entry}` })
        }
      }
    } catch (error) {
      fail(error)
    }
    if (errors.length === 0) {
      try {
        contract = (options.probes?.contract ?? ((entry, python, probeCwd) => probeContract(entry, probeCwd, python)))(entryPath, pythonPath, cwd)
        if (contract.exitCode !== 2 || contract.code !== 'invalid_request') {
          errors.push({
            code: 'entry_probe_failed',
            detail: `fixed entry must answer an empty invocation with invalid_request (exit 2); got exit ${contract.exitCode ?? 'unknown'} code "${contract.code}"${contract.stderr === '' ? '' : `: ${contract.stderr}`}`,
          })
        }
      } catch (error) {
        fail(error)
      }
    }
    if (errors.length === 0 && options.sampleRoot !== undefined) {
      try {
        sample = (options.probes?.sample ?? probeSample)({ sampleRoot: resolve(options.sampleRoot), entry: entryPath, python: pythonPath, cwd })
      } catch (error) {
        fail(error)
      }
    }
    rmSync(cwd, { recursive: true, force: true })
  }
  return {
    ok: errors.length === 0,
    errors,
    manifestSha256,
    manifest,
    ...(identity === undefined ? {} : { identity }),
    ...(contract === undefined ? {} : { contract }),
    ...(sample === undefined ? {} : { sample }),
  }
}

// ------------------------------------------------------------------ CLI ---

interface CliOptions {
  readonly command: string
  readonly flags: Map<string, string>
}

function parseCli(argv: readonly string[]): CliOptions {
  const [command = '', ...rest] = argv
  const flags = new Map<string, string>()
  for (let index = 0; index < rest.length; index += 1) {
    const token = rest[index]!
    if (!token.startsWith('--')) throw new KnowledgeResourceError('cli_invalid', `unexpected argument ${token}`)
    const value = rest[index + 1]
    if (value === undefined || value.startsWith('--')) throw new KnowledgeResourceError('cli_invalid', `${token} needs a value`)
    flags.set(token.slice(2), value)
    index += 1
  }
  return { command, flags }
}

function flag(options: CliOptions, name: string, fallback?: string): string | undefined {
  return options.flags.get(name) ?? fallback
}

function printError(error: unknown): void {
  const code = error instanceof KnowledgeResourceError ? error.code : 'internal'
  const detail = error instanceof Error ? error.message : String(error)
  const hint = error instanceof KnowledgeResourceError ? error.hint : undefined
  console.error(`KNOWLEDGE_RESOURCE_ERROR ${code}: ${detail}`)
  if (hint !== undefined) console.error(`hint: ${hint}`)
}

/** CLI 入口；退出码 0 表示通过，1 表示任一项失败。 */
async function main(argv: readonly string[]): Promise<number> {
  const options = parseCli(argv)
  switch (options.command) {
    case 'fetch': {
      const lock = readLock()
      const result = await fetchRuntimeArtifacts({
        lock,
        cacheDir: resolve(flag(options, 'cache', defaultCacheDir)!),
        log: line => console.log(line),
      })
      console.log(`KNOWLEDGE_RUNTIME_FETCH_OK cache=${result.cacheDir} fetched=${result.fetched.length} cached=${result.cached.length}`)
      for (const dependency of lock.dependencies) console.log(`  ${dependency.name} ${dependency.version} sha256:${dependency.sha256}`)
      console.log(`  ${lock.runtime.id} sha256:${lock.runtime.sha256}`)
      return 0
    }
    case 'stage': {
      const target = flag(options, 'target')
      if (target === undefined) throw new KnowledgeResourceError('cli_invalid', 'stage needs --target <resources/knowledge>')
      const lock = readLock()
      // 默认取仓库内固定副本，受控构建不再依赖开发机的设计仓路径；显式 --source
      // 或 source_env 仍可覆盖，但哈希必须与锁文件一致。
      const sourceFlag = flag(options, 'source')
      const sourceEnv = process.env[lock.engine.source_env]?.trim()
      const sourceRoot = sourceFlag !== undefined
        ? resolve(sourceFlag)
        : sourceEnv !== undefined && sourceEnv !== ''
          ? resolve(sourceEnv)
          : resolve(repoRoot, lock.engine.default_source)
      const skillsFlag = flag(options, 'skills')
      const skillsRoot = skillsFlag === undefined ? undefined : resolve(skillsFlag)
      if (!existsSync(sourceRoot)) throw new KnowledgeResourceError('missing_input', `engine source root does not exist: ${sourceRoot}`)
      if (skillsRoot !== undefined && !existsSync(skillsRoot)) {
        throw new KnowledgeResourceError('missing_input', `skills root does not exist: ${skillsRoot}`)
      }
      const result = stageKnowledgeResources({
        target: resolve(target),
        lock,
        cacheDir: resolve(flag(options, 'cache', defaultCacheDir)!),
        sourceRoot,
        ...(skillsRoot === undefined ? {} : { skillsRoot }),
        log: line => console.log(line),
      })
      console.log(`KNOWLEDGE_RESOURCES_STAGED ${result.target}`)
      console.log(`manifest_sha256 sha256:${result.manifestSha256}`)
      console.log(`distribution ${result.manifest.fingerprints.distribution}`)
      console.log(`runtime ${result.manifest.fingerprints.runtime}`)
      console.log(`files ${result.manifest.files.length}`)
      return 0
    }
    case 'verify': {
      const resourcesRoot = flag(options, 'resources')
      if (resourcesRoot === undefined) throw new KnowledgeResourceError('cli_invalid', 'verify needs --resources <resources/knowledge>')
      const sampleRoot = flag(options, 'sample')
      const report = verifyKnowledgeResources({
        resourcesRoot: resolve(resourcesRoot),
        ...(sampleRoot === undefined ? {} : { sampleRoot: resolve(sampleRoot) }),
      })
      if (!report.ok) {
        for (const error of report.errors) console.error(`KNOWLEDGE_RESOURCE_ERROR ${error.code}: ${error.detail}`)
        console.error(`KNOWLEDGE_RESOURCES_INVALID ${resolve(resourcesRoot)} (${report.errors.length} issue(s))`)
        return 1
      }
      console.log(`KNOWLEDGE_RESOURCES_OK ${resolve(resourcesRoot)}`)
      console.log(`manifest_sha256 sha256:${report.manifestSha256 ?? ''}`)
      console.log(`files ${report.manifest?.files.length ?? 0}`)
      console.log(`runtime ${report.manifest?.runtime.id ?? ''} python=${report.manifest?.runtime.python_version ?? ''} jsonschema=${report.manifest?.runtime.jsonschema ?? ''}`)
      console.log(`distribution ${report.manifest?.fingerprints.distribution ?? ''}`)
      console.log(`runtime_fingerprint ${report.manifest?.fingerprints.runtime ?? ''}`)
      console.log(`python ${report.identity?.version ?? ''}`)
      console.log(`entry_probe exit=${report.contract?.exitCode ?? ''} code=${report.contract?.code ?? ''}`)
      if (report.sample !== undefined) {
        console.log(`sample_context_ref ${report.sample.context.contextRef}`)
        console.log(`sample_facts status=${report.sample.facts.status} bytes=${report.sample.facts.bytes} evidence=${report.sample.facts.evidenceRefs}`)
        console.log(`sample_assess ${report.sample.assess === null ? 'skipped' : `${report.sample.assess.status} ${report.sample.assess.snapshotRef}`}`)
        console.log(`sample_execution_profile ${JSON.stringify(report.sample.executionProfile)}`)
      }
      return 0
    }
    default:
      throw new KnowledgeResourceError(
        'cli_invalid',
        'usage: knowledge-resources <fetch|stage|verify> [--cache|--target|--source|--skills|--resources|--sample <value>]',
      )
  }
}

const invokedDirectly = process.argv[1] !== undefined && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url))

if (invokedDirectly) {
  try {
    process.exitCode = await main(process.argv.slice(2))
  } catch (error) {
    printError(error)
    process.exitCode = 1
  }
}
