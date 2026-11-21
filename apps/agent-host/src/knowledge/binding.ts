/**
 * 工程知识绑定：`KnowledgeRelease` 的解析、校验与保存。
 *
 * 工程记录两类事实：模型/执行器看到的协议 `KnowledgeRelease`，以及任务 2 受管资产的
 * 固定三元组。两者必须一致（`release.package` = 硬件三元组等），Host 只按完整三元组
 * 解析，不做“最新版本”回退。
 *
 * 历史工程没有绑定文件：读取返回 `unbound`，知识调用按 `project_unbound` 失败，
 * 其他 Coding 路径不受影响。
 */
import { existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { contentDigest } from '@agent-desktop/knowledge-assets'
import type { AssetRefValue, EvidenceRefValue, QueryTarget, QueryTargetInput } from './protocol.js'
import { FINGERPRINT_PATTERN, ID_PATTERN, QUERY_CONTRACT, SNAPSHOT_REF_PATTERN, SDK_FINGERPRINT_PATTERN } from './protocol.js'

export const PROJECT_BINDING_FORMAT = 'mcu-desktop-knowledge-binding/0.1'
export const CATALOG_FORMAT = 'mcu-desktop-knowledge-catalog/0.1'
const MAX_BINDING_BYTES = 1024 * 1024

/** 设计契约的 `KnowledgeRelease`（`mcu-kb-query/0.3`），工程与历史按原样保存。 */
export interface ProtocolRelease {
  readonly id: string
  readonly package: AssetRefValue
  readonly format_version: string
  readonly structure_profile: string
  readonly query_contract: string
  readonly ruleset_ref: AssetRefValue
  readonly sdk_binding_ref?: AssetRefValue
  readonly sdk_ref?: { readonly id: string; readonly version: string; readonly content_fingerprint: string }
  readonly board_profile_ref?: { readonly id: string; readonly revision: string; readonly content_fingerprint: string }
  readonly template_ref?: AssetRefValue
  readonly toolchain_profile_ref?: AssetRefValue
  readonly correction_ref?: { readonly id: string; readonly revision: string; readonly content_fingerprint: string }
}

/** 工程固定的受管资产三元组；`null` 表示该资产不参与本次绑定。 */
export interface ManagedAssets {
  readonly hardware: AssetRefValue
  readonly ruleset: AssetRefValue | null
  readonly sdk_binding: AssetRefValue | null
}

/** 基础快照输入：由工程提供，Host 计算指纹后交给适配器。 */
export interface BaseSnapshotInput {
  readonly id: string
  readonly clock_inputs?: Record<string, unknown>
  readonly board_inputs?: Record<string, unknown>
  readonly project_resources?: Record<string, unknown>
}

/** 工程/板上证据的宿主导航记录；用于 `evidence` 回查非知识包引用。 */
export interface EvidenceCatalogEntry {
  readonly kind: string
  readonly ref: string
  readonly source_version: string
  readonly title: string
  readonly locator: string
  readonly open_ref?: string
  readonly original_status?: 'available' | 'missing'
}

export interface ProjectKnowledgeBinding {
  readonly format: typeof PROJECT_BINDING_FORMAT
  readonly revision: number
  readonly catalog_key?: string
  readonly release: ProtocolRelease
  readonly assets: ManagedAssets
  readonly target: QueryTarget
  readonly base: BaseSnapshotInput
  readonly defaults?: { readonly max_abs_baud_error_ppm?: number; readonly baud_tolerance_source_ref?: string }
  readonly evidence_catalog?: readonly EvidenceCatalogEntry[]
  readonly updated_at: string
}

export type ProjectBindingRead =
  | { readonly status: 'bound'; readonly binding: ProjectKnowledgeBinding; readonly file: string }
  | { readonly status: 'unbound'; readonly file: string }
  | { readonly status: 'invalid'; readonly file: string; readonly detail: string }

export interface CatalogEntry {
  readonly release: ProtocolRelease
  readonly target: QueryTarget
  /** 直接安装布局的硬件包目录（`manifest.json` 直接位于目录下）。 */
  readonly directory: string
  readonly ruleset_path: string | null
  readonly sdk_binding_path: string | null
  readonly base: BaseSnapshotInput
  readonly defaults?: { readonly max_abs_baud_error_ppm?: number; readonly baud_tolerance_source_ref?: string }
  readonly evidence_catalog?: readonly EvidenceCatalogEntry[]
}

export type CatalogRead =
  | { readonly status: 'ok'; readonly entries: readonly CatalogEntry[] }
  | { readonly status: 'unavailable'; readonly detail: string }

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function fail(message: string): never {
  throw new Error(message)
}

function text(value: unknown, label: string, pattern?: RegExp): string {
  if (typeof value !== 'string' || value.length === 0) fail(`${label} must be a non-empty string`)
  if (pattern !== undefined && !pattern.test(value)) fail(`${label} is not a valid identifier`)
  return value
}

function refOf(value: unknown, label: string): AssetRefValue {
  if (!isRecord(value)) fail(`${label} must be an object`)
  const keys = Object.keys(value).sort().join(',')
  if (keys !== 'content_fingerprint,id,version') fail(`${label} must be {id, version, content_fingerprint}`)
  const id = text(value['id'], `${label}.id`, ID_PATTERN)
  const version = text(value['version'], `${label}.version`)
  if (version.length > 64) fail(`${label}.version is too long`)
  if (typeof value['content_fingerprint'] !== 'string' || !FINGERPRINT_PATTERN.test(value['content_fingerprint'])) {
    fail(`${label}.content_fingerprint must be "sha256:<hex>"`)
  }
  return { id, version, content_fingerprint: value['content_fingerprint'] }
}

function optionalRef(value: unknown, label: string): AssetRefValue | undefined {
  return value === undefined || value === null ? undefined : refOf(value, label)
}

function sdkRefOf(value: unknown): ProtocolRelease['sdk_ref'] {
  if (!isRecord(value)) fail('release.sdk_ref must be an object')
  const fingerprint = value['content_fingerprint']
  if (typeof fingerprint !== 'string' || !SDK_FINGERPRINT_PATTERN.test(fingerprint)) {
    fail('release.sdk_ref.content_fingerprint must be "sha256-tree:<hex>" or "sha256-tree-v1:<hex>"')
  }
  return {
    id: text(value['id'], 'release.sdk_ref.id', ID_PATTERN),
    version: text(value['version'], 'release.sdk_ref.version'),
    content_fingerprint: fingerprint,
  }
}

function revisionRefOf(value: unknown, label: string): { id: string; revision: string; content_fingerprint: string } {
  if (!isRecord(value)) fail(`${label} must be an object`)
  const fingerprint = value['content_fingerprint']
  if (typeof fingerprint !== 'string' || !FINGERPRINT_PATTERN.test(fingerprint)) fail(`${label}.content_fingerprint must be "sha256:<hex>"`)
  return {
    id: text(value['id'], `${label}.id`, ID_PATTERN),
    revision: text(value['revision'], `${label}.revision`, SNAPSHOT_REF_PATTERN),
    content_fingerprint: fingerprint,
  }
}

export function parseTarget(value: unknown, label = 'target'): QueryTarget {
  if (!isRecord(value)) fail(`${label} must be an object`)
  const allowed = ['vendor', 'family', 'part', 'package_definition_id', 'instance', 'silicon_revision']
  const unknown = Object.keys(value).filter(key => !allowed.includes(key))
  if (unknown.length > 0) fail(`${label} has unknown fields: ${unknown.sort().join(', ')}`)
  const target: QueryTarget = {
    vendor: text(value['vendor'], `${label}.vendor`, ID_PATTERN),
    family: text(value['family'], `${label}.family`, ID_PATTERN),
    part: text(value['part'], `${label}.part`, ID_PATTERN),
    package_definition_id: text(value['package_definition_id'], `${label}.package_definition_id`, ID_PATTERN),
    instance: text(value['instance'], `${label}.instance`, ID_PATTERN),
    ...(value['silicon_revision'] === undefined ? {} : { silicon_revision: text(value['silicon_revision'], `${label}.silicon_revision`, ID_PATTERN) }),
  }
  return target
}

/** 解析并严格校验协议 `KnowledgeRelease`（`mcu-kb-query/0.3`）。 */
export function parseProtocolRelease(value: unknown): ProtocolRelease {
  if (!isRecord(value)) fail('release must be an object')
  const queryContract = text(value['query_contract'], 'release.query_contract')
  if (queryContract !== QUERY_CONTRACT) fail(`release.query_contract must be ${QUERY_CONTRACT}`)
  const sdkBinding = optionalRef(value['sdk_binding_ref'], 'release.sdk_binding_ref')
  const sdk = value['sdk_ref'] === undefined ? undefined : sdkRefOf(value['sdk_ref'])
  if (sdkBinding !== undefined && sdk === undefined) fail('release.sdk_binding_ref requires release.sdk_ref')
  if (sdk !== undefined && sdkBinding === undefined) fail('release.sdk_ref requires release.sdk_binding_ref')
  return {
    id: text(value['id'], 'release.id', ID_PATTERN),
    package: refOf(value['package'], 'release.package'),
    format_version: text(value['format_version'], 'release.format_version'),
    structure_profile: text(value['structure_profile'], 'release.structure_profile'),
    query_contract: queryContract,
    ruleset_ref: refOf(value['ruleset_ref'], 'release.ruleset_ref'),
    ...(sdkBinding === undefined ? {} : { sdk_binding_ref: sdkBinding }),
    ...(sdk === undefined ? {} : { sdk_ref: sdk }),
    ...(value['board_profile_ref'] === undefined ? {} : { board_profile_ref: revisionRefOf(value['board_profile_ref'], 'release.board_profile_ref') }),
    ...(value['template_ref'] === undefined ? {} : { template_ref: refOf(value['template_ref'], 'release.template_ref') }),
    ...(value['toolchain_profile_ref'] === undefined ? {} : { toolchain_profile_ref: refOf(value['toolchain_profile_ref'], 'release.toolchain_profile_ref') }),
    ...(value['correction_ref'] === undefined ? {} : { correction_ref: revisionRefOf(value['correction_ref'], 'release.correction_ref') }),
  }
}

function baseSnapshotOf(value: unknown, persisted = false): BaseSnapshotInput {
  if (!isRecord(value)) fail('base must be an object')
  const allowed = ['id', 'clock_inputs', 'board_inputs', 'project_resources']
  if (persisted) allowed.push('content_fingerprint')
  const unknown = Object.keys(value).filter(key => !allowed.includes(key))
  if (unknown.length > 0) fail(`base has unknown fields: ${unknown.sort().join(', ')}`)
  const base = {
    id: text(value['id'], 'base.id', SNAPSHOT_REF_PATTERN),
    ...(value['clock_inputs'] === undefined ? {} : { clock_inputs: value['clock_inputs'] as Record<string, unknown> }),
    ...(value['board_inputs'] === undefined ? {} : { board_inputs: value['board_inputs'] as Record<string, unknown> }),
    ...(value['project_resources'] === undefined ? {} : { project_resources: value['project_resources'] as Record<string, unknown> }),
  }
  if (persisted && value['content_fingerprint'] !== undefined
    && value['content_fingerprint'] !== baseSnapshotOfInput(base).content_fingerprint) {
    fail('base.content_fingerprint does not match the base inputs')
  }
  return base
}

function defaultsOf(value: unknown): ProjectKnowledgeBinding['defaults'] {
  if (value === undefined) return undefined
  if (!isRecord(value)) fail('defaults must be an object')
  const unknown = Object.keys(value).filter(key => !['max_abs_baud_error_ppm', 'baud_tolerance_source_ref'].includes(key))
  if (unknown.length > 0) fail(`defaults has unknown fields: ${unknown.sort().join(', ')}`)
  const ppm = value['max_abs_baud_error_ppm']
  if (ppm !== undefined && (typeof ppm !== 'number' || !Number.isSafeInteger(ppm) || ppm < 0)) fail('defaults.max_abs_baud_error_ppm must be a non-negative integer')
  const source = value['baud_tolerance_source_ref']
  const defaults: { max_abs_baud_error_ppm?: number; baud_tolerance_source_ref?: string } = {}
  if (ppm !== undefined) defaults.max_abs_baud_error_ppm = ppm as number
  if (source !== undefined) defaults.baud_tolerance_source_ref = text(source, 'defaults.baud_tolerance_source_ref', SNAPSHOT_REF_PATTERN)
  return defaults
}

function evidenceCatalogOf(value: unknown): readonly EvidenceCatalogEntry[] | undefined {
  if (value === undefined) return undefined
  if (!Array.isArray(value)) fail('evidence_catalog must be an array')
  if (value.length > 128) fail('evidence_catalog has too many entries')
  return value.map((row, index) => {
    if (!isRecord(row)) fail(`evidence_catalog[${index}] must be an object`)
    const status = row['original_status']
    if (status !== undefined && status !== 'available' && status !== 'missing') fail(`evidence_catalog[${index}].original_status is invalid`)
    return {
      kind: text(row['kind'], `evidence_catalog[${index}].kind`, ID_PATTERN),
      ref: text(row['ref'], `evidence_catalog[${index}].ref`, ID_PATTERN),
      source_version: text(row['source_version'], `evidence_catalog[${index}].source_version`),
      title: text(row['title'], `evidence_catalog[${index}].title`),
      locator: text(row['locator'], `evidence_catalog[${index}].locator`),
      ...(row['open_ref'] === undefined ? {} : { open_ref: text(row['open_ref'], `evidence_catalog[${index}].open_ref`, ID_PATTERN) }),
      ...(status === undefined ? {} : { original_status: status }),
    }
  })
}

/**
 * 绑定必须自洽：已登记的受管三元组必须与协议 release 对应。
 *
 * 规则集与 SDK 绑定允许为 `null`（未安装/未登记）：硬件可单独登记，事实查询不依赖
 * 它们；判定在缺少规则集时由固定入口返回 `package_unavailable`，SDK 映射按
 * `sdk_binding_not_covered` 降级，故障只影响当次调用。
 */
export function assertBindingConsistent(release: ProtocolRelease, assets: ManagedAssets): void {
  const same = (left: AssetRefValue, right: AssetRefValue): boolean =>
    left.id === right.id && left.version === right.version && left.content_fingerprint === right.content_fingerprint
  if (!same(release.package, assets.hardware)) fail('release.package does not match the managed hardware triple')
  if (release.ruleset_ref === undefined) fail('release.ruleset_ref is required')
  if (assets.ruleset !== null && !same(release.ruleset_ref, assets.ruleset)) {
    fail('release.ruleset_ref does not match the managed ruleset triple')
  }
  if (release.sdk_binding_ref === undefined) {
    if (assets.sdk_binding !== null) fail('managed SDK binding is present but the release does not declare sdk_binding_ref')
  } else if (assets.sdk_binding !== null && !same(release.sdk_binding_ref, assets.sdk_binding)) {
    fail('release.sdk_binding_ref does not match the managed SDK binding triple')
  }
}

/** 基础快照：外部输入 + 按设计规范化摘要计算的内容指纹。 */
export function baseSnapshotOfInput(base: BaseSnapshotInput): { id: string; content_fingerprint: string; clock_inputs?: Record<string, unknown>; board_inputs?: Record<string, unknown>; project_resources?: Record<string, unknown> } {
  const content: Record<string, unknown> = { id: base.id }
  if (base.clock_inputs !== undefined) content['clock_inputs'] = base.clock_inputs
  if (base.board_inputs !== undefined) content['board_inputs'] = base.board_inputs
  if (base.project_resources !== undefined) content['project_resources'] = base.project_resources
  return { ...content, content_fingerprint: contentDigest(content) } as { id: string; content_fingerprint: string; clock_inputs?: Record<string, unknown>; board_inputs?: Record<string, unknown>; project_resources?: Record<string, unknown> }
}

export function projectBindingFile(hostRoot: string, workspaceId: string): string {
  return join(hostRoot, 'projects', `${workspaceId}.json`)
}

/** 读取工程绑定；文件缺失按未绑定处理，损坏按无效处理（不猜测、不修补）。 */
export function readProjectBinding(hostRoot: string, workspaceId: string): ProjectBindingRead {
  const file = projectBindingFile(hostRoot, workspaceId)
  if (!existsSync(file)) return { status: 'unbound', file }
  try {
    if (statSync(file).size > MAX_BINDING_BYTES) return { status: 'invalid', file, detail: 'project binding is too large' }
    const parsed = JSON.parse(readFileSync(file, 'utf8')) as unknown
    if (!isRecord(parsed)) return { status: 'invalid', file, detail: 'project binding must be an object' }
    if (parsed['format'] !== PROJECT_BINDING_FORMAT) return { status: 'invalid', file, detail: `unsupported binding format ${JSON.stringify(parsed['format'] ?? null)}` }
    const revision = parsed['revision']
    if (typeof revision !== 'number' || !Number.isSafeInteger(revision) || revision < 1) return { status: 'invalid', file, detail: 'binding revision must be a positive integer' }
    const release = parseProtocolRelease(parsed['release'])
    if (!isRecord(parsed['assets'])) return { status: 'invalid', file, detail: 'binding.assets must be an object' }
    const assets: ManagedAssets = {
      hardware: refOf(parsed['assets']['hardware'], 'assets.hardware'),
      ruleset: parsed['assets']['ruleset'] === null ? null : refOf(parsed['assets']['ruleset'], 'assets.ruleset'),
      sdk_binding: parsed['assets']['sdk_binding'] === null || parsed['assets']['sdk_binding'] === undefined
        ? null : refOf(parsed['assets']['sdk_binding'], 'assets.sdk_binding'),
    }
    assertBindingConsistent(release, assets)
    const updatedAt = text(parsed['updated_at'], 'updated_at')
    const catalogKey = parsed['catalog_key']
    return {
      status: 'bound',
      file,
      binding: {
        format: PROJECT_BINDING_FORMAT,
        revision,
        ...(catalogKey === undefined ? {} : { catalog_key: text(catalogKey, 'catalog_key', FINGERPRINT_PATTERN) }),
        release,
        assets,
        target: parseTarget(parsed['target']),
        base: baseSnapshotOf(parsed['base'], true),
        ...(defaultsOf(parsed['defaults']) === undefined ? {} : { defaults: defaultsOf(parsed['defaults']) as NonNullable<ProjectKnowledgeBinding['defaults']> }),
        ...(evidenceCatalogOf(parsed['evidence_catalog']) === undefined ? {} : { evidence_catalog: evidenceCatalogOf(parsed['evidence_catalog']) as readonly EvidenceCatalogEntry[] }),
        updated_at: updatedAt,
      },
    }
  } catch (error) {
    return { status: 'invalid', file, detail: error instanceof Error ? error.message : String(error) }
  }
}

/**
 * 保存工程绑定。相同绑定只保留原修订号；任何实质变化递增 `revision`，
 * 使旧上下文在发布前核对时按 `context_stale` 失效。
 */
export function writeProjectBinding(hostRoot: string, workspaceId: string, input: {
  readonly release: ProtocolRelease
  readonly assets: ManagedAssets
  readonly target: QueryTarget
  readonly base: BaseSnapshotInput
  readonly defaults?: ProjectKnowledgeBinding['defaults']
  readonly evidence_catalog?: readonly EvidenceCatalogEntry[]
  readonly catalog_key?: string
  readonly expectedRevision?: number | null
  readonly now?: () => number
}): ProjectKnowledgeBinding {
  assertBindingConsistent(input.release, input.assets)
  const file = projectBindingFile(hostRoot, workspaceId)
  const current = readProjectBinding(hostRoot, workspaceId)
  const currentRevision = current.status === 'bound' ? current.binding.revision : null
  if (input.expectedRevision !== undefined) {
    if (current.status === 'invalid') fail(`The current project knowledge binding is invalid: ${current.detail}`)
    if (input.expectedRevision !== currentRevision) fail('Project knowledge revision changed. Refresh the binding before selecting again.')
  }
  const { content_fingerprint: _fingerprint, ...base } = baseSnapshotOfInput(input.base)
  const now = input.now ?? (() => Date.now())
  const sameBinding = current.status === 'bound'
    && current.binding.catalog_key === input.catalog_key
    && contentDigest(current.binding.release) === contentDigest(input.release)
    && contentDigest(current.binding.assets) === contentDigest(input.assets)
    && contentDigest(current.binding.target) === contentDigest(input.target)
    && contentDigest(current.binding.base) === contentDigest(base)
    && contentDigest(current.binding.defaults ?? null) === contentDigest(input.defaults ?? null)
    && contentDigest(current.binding.evidence_catalog ?? []) === contentDigest(input.evidence_catalog ?? [])
  if (sameBinding) return current.binding
  const revision = (currentRevision ?? 0) + 1
  const binding: ProjectKnowledgeBinding = {
    format: PROJECT_BINDING_FORMAT,
    revision,
    ...(input.catalog_key === undefined ? {} : { catalog_key: input.catalog_key }),
    release: input.release,
    assets: input.assets,
    target: input.target,
    base,
    ...(input.defaults === undefined ? {} : { defaults: input.defaults }),
    ...(input.evidence_catalog === undefined ? {} : { evidence_catalog: input.evidence_catalog }),
    updated_at: new Date(now()).toISOString(),
  }
  mkdirSync(join(hostRoot, 'projects'), { recursive: true })
  const temporary = `${file}.${process.pid}.${Date.now()}.tmp`
  writeFileSync(temporary, `${JSON.stringify(binding, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 })
  renameSync(temporary, file)
  return binding
}

/** 读取目录模式登记：用户显式选择的本地包与目标，Host 不猜路径。 */
export function readCatalog(file: string | undefined): CatalogRead {
  if (file === undefined) return { status: 'unavailable', detail: 'MCU_KNOWLEDGE_CATALOG is not configured' }
  if (!existsSync(file)) return { status: 'unavailable', detail: `catalog file does not exist: ${file}` }
  try {
    if (statSync(file).size > MAX_BINDING_BYTES) return { status: 'unavailable', detail: 'catalog file is too large' }
    const parsed = JSON.parse(readFileSync(file, 'utf8')) as unknown
    if (!isRecord(parsed) || parsed['format'] !== CATALOG_FORMAT) return { status: 'unavailable', detail: 'catalog format is not supported' }
    const packages = parsed['packages']
    if (!Array.isArray(packages) || packages.length === 0 || packages.length > 32) return { status: 'unavailable', detail: 'catalog.packages must be a non-empty array' }
    const entries = packages.map((row, index): CatalogEntry => {
      if (!isRecord(row)) fail(`catalog.packages[${index}] must be an object`)
      const directory = text(row['directory'], `catalog.packages[${index}].directory`)
      const rulesetPath = row['ruleset_path']
      const sdkPath = row['sdk_binding_path']
      return {
        release: parseProtocolRelease(row['release']),
        target: parseTarget(row['target'], `catalog.packages[${index}].target`),
        directory,
        ruleset_path: rulesetPath === undefined || rulesetPath === null ? null : text(rulesetPath, `catalog.packages[${index}].ruleset_path`),
        sdk_binding_path: sdkPath === undefined || sdkPath === null ? null : text(sdkPath, `catalog.packages[${index}].sdk_binding_path`),
        base: baseSnapshotOf(row['base']),
        ...(defaultsOf(row['defaults']) === undefined ? {} : { defaults: defaultsOf(row['defaults']) as NonNullable<ProjectKnowledgeBinding['defaults']> }),
        ...(evidenceCatalogOf(row['evidence_catalog']) === undefined ? {} : { evidence_catalog: evidenceCatalogOf(row['evidence_catalog']) as readonly EvidenceCatalogEntry[] }),
      }
    })
    return { status: 'ok', entries }
  } catch (error) {
    return { status: 'unavailable', detail: error instanceof Error ? error.message : String(error) }
  }
}

/** 目录模式按固定引用 + 器件标识匹配；同一包同一器件出现多条登记时按歧义处理。 */
export function matchCatalogEntries(entries: readonly CatalogEntry[], hardwareRef: AssetRefValue, target: QueryTargetInput): readonly CatalogEntry[] {
  return entries.filter(entry => entry.release.package.id === hardwareRef.id
    && entry.release.package.version === hardwareRef.version
    && entry.release.package.content_fingerprint === hardwareRef.content_fingerprint
    && entry.target.vendor === target.vendor
    && entry.target.family === target.family
    && entry.target.part === target.part
    && entry.target.package_definition_id === target.package_definition_id
    && (entry.target.silicon_revision ?? '') === (target.silicon_revision ?? ''))
}

export type { EvidenceRefValue }
