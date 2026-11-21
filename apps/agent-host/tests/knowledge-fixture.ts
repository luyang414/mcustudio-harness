/**
 * 知识接线夹具：真实设计原型包 + 真实 Python 子进程，或任务 2 的受管合成资产。
 *
 * 设计仓只读引用：把原型包复制到测试工作区后再运行，避免测试改动设计仓。
 * 缺少设计仓或 `python`/`jsonschema` 时，相关用例显式跳过并给出原因。
 */
import { spawnSync } from 'node:child_process'
import { copyFileSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import {
  canonicalJson,
  contentDigest,
  fingerprintInput,
  KnowledgeAssetStore,
  sha256Hex,
  type AssetRef,
} from '@agent-desktop/knowledge-assets'
import {
  PROJECT_BINDING_FORMAT,
  type BaseSnapshotInput,
  type ManagedAssets,
  type EvidenceCatalogEntry,
  type ProtocolRelease,
  type QueryTarget,
} from '../src/knowledge/index.ts'

/** 设计仓位置：任务 1 的固定入口、Schema 与原型包都在这里。 */
export const DESIGN_ROOT = process.env['MCU_KB_DESIGN_ROOT']?.trim() || 'D:/WorkSpace/AI/chip-knowledge-design'
/**
 * 固定入口位置。默认取设计仓；打包验收时用 `MCU_KB_KNOWLEDGE_ENTRY` 指向安装目录
 * `resources/knowledge/engine/...`，用同一批协议测试核对随包运行时。
 */
export const KNOWLEDGE_ENTRY = process.env['MCU_KB_KNOWLEDGE_ENTRY']?.trim() || join(DESIGN_ROOT, 'knowledge', 'local_query', 'kb_local_query.py')
const PROTOTYPE = join(DESIGN_ROOT, 'knowledge', 'prototype', 'puya.py32f072e')

export interface DesignFixture {
  readonly available: boolean
  readonly reason: string
  readonly python: string
}

let cached: DesignFixture | undefined
let cachedPython: { available: boolean; python: string; reason: string } | undefined

/** 只探测 Python 解释器；执行器单元测试不依赖设计仓入口。 */
export function pythonFixture(): { available: boolean; python: string; reason: string } {
  if (cachedPython !== undefined) return cachedPython
  const python = process.env['MCU_KNOWLEDGE_PYTHON']?.trim() || 'python'
  const probe = spawnSync(python, ['-B', '-c', 'print("ok")'], { encoding: 'utf8', timeout: 20_000 })
  cachedPython = probe.status === 0
    ? { available: true, python, reason: 'ok' }
    : { available: false, python, reason: probe.stderr?.trim() || probe.error?.message || 'python is not available' }
  return cachedPython
}

/** 一次性探测：入口、原型包与 Python `jsonschema` 是否可用。 */
export function designFixture(): DesignFixture {
  if (cached !== undefined) return cached
  const python = process.env['MCU_KNOWLEDGE_PYTHON']?.trim() || 'python'
  try {
    if (!statSync(KNOWLEDGE_ENTRY).isFile()) {
      cached = { available: false, reason: `task 1 entry is missing: ${KNOWLEDGE_ENTRY}`, python }
      return cached
    }
    if (!statSync(join(PROTOTYPE, 'hardware', 'manifest.json')).isFile()) {
      cached = { available: false, reason: `design prototype package is missing: ${PROTOTYPE}`, python }
      return cached
    }
    const probe = spawnSync(python, ['-B', '-c', 'import jsonschema; print("ok")'], { encoding: 'utf8', timeout: 20_000 })
    if (probe.status !== 0) {
      cached = { available: false, reason: `python with jsonschema is unavailable: ${probe.stderr?.trim() || probe.error?.message || 'not found'}`, python }
      return cached
    }
    cached = { available: true, reason: 'ok', python }
  } catch (error) {
    cached = { available: false, reason: error instanceof Error ? error.message : String(error), python }
  }
  return cached
}

function readJson<T>(path: string): T {
  return JSON.parse(readFileSync(path, 'utf8')) as T
}

function copyTree(source: string, target: string): void {
  const stat = statSync(source)
  if (stat.isDirectory()) {
    mkdirSync(target, { recursive: true })
    for (const name of readdirSync(source)) copyTree(join(source, name), join(target, name))
    return
  }
  mkdirSync(dirname(target), { recursive: true })
  copyFileSync(source, target)
}

export interface CatalogFixture {
  readonly catalogFile: string
  readonly release: ProtocolRelease
  readonly target: QueryTarget
  /** 模型面目标：协议 `QueryTarget` 不含 `instance`。 */
  readonly contextTarget: { vendor: string; family: string; part: string; package_definition_id: string; silicon_revision?: string }
  readonly base: BaseSnapshotInput
  readonly evidenceCatalog: readonly EvidenceCatalogEntry[]
  /** 测试自有的硬件包副本（`manifest.json` 直接位于目录下）。 */
  readonly hardwareDirectory: string
  readonly rulesetPath: string
  readonly sdkBindingPath: string
  /** 原型快照里的 USART1 8N1 配置提议（去掉宿主补齐的容差输入）。 */
  readonly proposal: Record<string, unknown>
  readonly configuration: Record<string, unknown>
}

interface PrototypeFacts {
  readonly release: ProtocolRelease
  readonly target: QueryTarget
  readonly contextTarget: { vendor: string; family: string; part: string; package_definition_id: string; silicon_revision?: string }
  readonly base: BaseSnapshotInput
  readonly evidenceCatalog: readonly EvidenceCatalogEntry[]
  readonly proposal: Record<string, unknown>
  readonly configuration: Record<string, unknown>
}

/**
 * Test-only source whose USART1 routes are source_checked.
 *
 * The design prototype marks those routes `candidate`; known/BRR assertions
 * still need a fully verified package.  Flip only the review state and reseal
 * every dependent fingerprint, leaving the design sample untouched.
 */
function verifiedPrototypeRoot(root: string): string {
  const target = join(root, 'verified-prototype')
  copyTree(join(PROTOTYPE, 'hardware'), join(target, 'hardware'))
  for (const name of ['release.json', 'ruleset.json', 'sdk-binding.json', 'snapshot.json']) {
    copyFileSync(join(PROTOTYPE, name), join(target, name))
  }
  const corePath = join(target, 'hardware', 'system', 'core.json')
  const core = readJson<Record<string, unknown>>(corePath)
  const routes = core['routes'] as Record<string, unknown>[]
  for (const route of routes) {
    if (route['id'] === 'puya:route.usart1.tx.pa9' || route['id'] === 'puya:route.usart1.rx.pa10') {
      route['review_status'] = 'source_checked'
      delete route['evidence_gap']
    }
  }
  writeFileSync(corePath, `${canonicalJson(core as never)}\n`, 'utf8')
  const manifestPath = join(target, 'hardware', 'manifest.json')
  const manifest = readJson<Record<string, unknown>>(manifestPath)
  const files = manifest['files'] as { path: string; sha256: string }[]
  for (const file of files) {
    file.sha256 = sha256Hex(readFileSync(join(target, 'hardware', ...file.path.split('/'))))
  }
  manifest['content_fingerprint'] = contentDigest(fingerprintInput(manifest as never))
  writeFileSync(manifestPath, `${canonicalJson(manifest as never)}\n`, 'utf8')
  const releasePath = join(target, 'release.json')
  const release = readJson<Record<string, unknown>>(releasePath)
  const packageRef = release['package'] as Record<string, unknown>
  packageRef['content_fingerprint'] = manifest['content_fingerprint']
  const sdkPath = join(target, 'sdk-binding.json')
  const sdk = readJson<Record<string, unknown>>(sdkPath)
  const hardwareRef = sdk['hardware_ref'] as Record<string, unknown>
  hardwareRef['content_fingerprint'] = manifest['content_fingerprint']
  const { content_fingerprint: _fingerprint, ...sdkContent } = sdk
  sdk['content_fingerprint'] = contentDigest(sdkContent as never)
  writeFileSync(sdkPath, `${canonicalJson(sdk as never)}\n`, 'utf8')
  const sdkRef = release['sdk_binding_ref'] as Record<string, unknown>
  sdkRef['content_fingerprint'] = sdk['content_fingerprint']
  writeFileSync(releasePath, `${canonicalJson(release as never)}\n`, 'utf8')
  const snapshotPath = join(target, 'snapshot.json')
  const snapshot = readJson<Record<string, unknown>>(snapshotPath)
  snapshot['release_fingerprint'] = contentDigest(release as never)
  writeFileSync(snapshotPath, `${canonicalJson(snapshot as never)}\n`, 'utf8')
  return target
}

/** 设计原型包的真实事实：目标、基础快照、证据导航与 8N1 提议。 */
function prototypeFacts(sourceRoot = PROTOTYPE): PrototypeFacts {
  const release = readJson<ProtocolRelease>(join(sourceRoot, 'release.json'))
  const snapshot = readJson<{
    target: QueryTarget
    configuration?: Record<string, unknown>
    clock_inputs?: Record<string, unknown>
    board_inputs?: Record<string, unknown>
    project_resources?: Record<string, unknown>
  }>(join(sourceRoot, 'snapshot.json'))
  const base: BaseSnapshotInput = {
    id: 'basis:puya-usart1',
    ...(snapshot.clock_inputs === undefined ? {} : { clock_inputs: snapshot.clock_inputs }),
    ...(snapshot.board_inputs === undefined ? {} : { board_inputs: snapshot.board_inputs }),
    ...(snapshot.project_resources === undefined ? {} : { project_resources: snapshot.project_resources }),
  }
  const evidenceCatalog: EvidenceCatalogEntry[] = [
    { kind: 'project', ref: 'fixture:clock.config', source_version: 'project-rev-7', title: 'Clock configuration', locator: 'project://clock/rev-7' },
    { kind: 'board', ref: 'fixture:board.wiring', source_version: 'board-profile:1', title: 'Board wiring profile', locator: 'board://fixture/wiring' },
    { kind: 'project', ref: 'fixture:resource.scan', source_version: 'project-rev-7', title: 'Project resource scan', locator: 'project://resources/rev-7' },
    { kind: 'project', ref: 'fixture:project.constraints', source_version: 'project-rev-7', title: 'Project constraints', locator: 'project://constraints/rev-7' },
  ]
  const { instance: _instance, ...contextTarget } = snapshot.target
  const configuration = snapshot.configuration ?? {}
  const { baud_tolerance_source_ref: _tolerance, max_abs_baud_error_ppm: _ppm, ...proposal } = configuration
  return { release, target: snapshot.target, contextTarget, base, evidenceCatalog, proposal, configuration }
}

/**
 * 目录模式夹具：把设计原型包复制到工作区，登记固定引用、目标与基础快照。
 *
 * 原型包提供的是真实 PY32F072E USART1/ADC1 数据，因此 `facts`/`assess` 会经过
 * 完整子进程链路，而不是假回执。
 */
export function catalogFixture(root: string, options: { readonly verifiedRoutes?: boolean } = {}): CatalogFixture {
  const sourceRoot = options.verifiedRoutes === true ? verifiedPrototypeRoot(root) : PROTOTYPE
  const hardwareDirectory = join(root, 'fixtures', 'puya.py32f072e', 'hardware')
  copyTree(join(sourceRoot, 'hardware'), hardwareDirectory)
  const rulesetPath = join(root, 'fixtures', 'puya.py32f072e', 'ruleset.json')
  const sdkBindingPath = join(root, 'fixtures', 'puya.py32f072e', 'sdk-binding.json')
  copyFileSync(join(sourceRoot, 'ruleset.json'), rulesetPath)
  copyFileSync(join(sourceRoot, 'sdk-binding.json'), sdkBindingPath)
  const { release, target, contextTarget, base, evidenceCatalog, proposal, configuration } = prototypeFacts(sourceRoot)
  const catalogFile = join(root, 'knowledge-catalog.json')
  writeFileSync(catalogFile, `${JSON.stringify({
    format: 'mcu-desktop-knowledge-catalog/0.1',
    packages: [{
      release,
      target,
      directory: hardwareDirectory,
      ruleset_path: rulesetPath,
      sdk_binding_path: sdkBindingPath,
      base,
      defaults: { max_abs_baud_error_ppm: 7000, baud_tolerance_source_ref: 'fixture:project.constraints' },
      evidence_catalog: evidenceCatalog,
    }],
  }, null, 2)}\n`, 'utf8')
  return { catalogFile, release, target, contextTarget, base, evidenceCatalog, hardwareDirectory, rulesetPath, sdkBindingPath, proposal, configuration }
}

export interface ManagedPrototypeFixture extends PrototypeFacts {
  readonly store: KnowledgeAssetStore
  readonly assetsRoot: string
  readonly releaseV1: ProtocolRelease
  readonly releaseV2: ProtocolRelease
  readonly managedV1: ManagedAssets
  readonly managedV2: ManagedAssets
  readonly sdkInstalled: boolean
}

const CONFIRMATION = { confirmed: true as const, confirmed_at: '2026-11-20T00:00:00.000Z', confirmed_by: 'knowledge fixture' }

async function installSource(store: KnowledgeAssetStore, kind: 'hardware' | 'ruleset' | 'sdk-binding', sourceDirectory: string): Promise<{ ref: AssetRef | null; issues: readonly string[] }> {
  const plan = await store.preflightImport({ kind, sourceDirectory })
  if (plan.action !== 'install' || plan.ref === null) {
    return { ref: null, issues: plan.issues.map(issue => `${issue.code}: ${issue.message}`) }
  }
  const receipt = await store.commitImport({ candidate_id: plan.candidate_id, plan_digest: plan.plan_digest, confirmation: CONFIRMATION })
  return { ref: receipt.status === 'installed' ? receipt.ref : null, issues: receipt.issues.map(issue => `${issue.code}: ${issue.message}`) }
}

/** 复制原型硬件包并写入新的 package.version 与规范化内容指纹。 */
function copyHardwareWithVersion(source: string, target: string, version: string): void {
  copyTree(source, target)
  const manifestPath = join(target, 'manifest.json')
  const manifest = readJson<Record<string, unknown>>(manifestPath)
  const pkg = manifest['package'] as Record<string, unknown>
  pkg['version'] = version
  manifest['content_fingerprint'] = contentDigest(fingerprintInput(manifest as never))
  writeFileSync(manifestPath, `${canonicalJson(manifest as never)}\n`, 'utf8')
}

/**
 * 工程模式夹具：用任务 2 的 store 装入真实 0.5 原型硬件（V1、改写版本号的 V2）、
 * 规则集与 SDK 绑定，再按安装回执构造自洽的协议 `KnowledgeRelease`。
 *
 * 源目录一律先复制到临时工作区：设计仓只读，导入过程会做暂存与发布。
 */
export async function managedPrototypeFixture(root: string, options: { readonly verifiedRoutes?: boolean } = {}): Promise<ManagedPrototypeFixture> {
  const sourceRoot = options.verifiedRoutes === true ? verifiedPrototypeRoot(root) : PROTOTYPE
  const facts = prototypeFacts(sourceRoot)
  const assetsRoot = join(root, 'knowledge-assets')
  const sources = join(root, 'knowledge-sources')
  const hardwareV1Source = join(sources, 'hardware-v1')
  const hardwareV2Source = join(sources, 'hardware-v2')
  copyTree(join(sourceRoot, 'hardware'), hardwareV1Source)
  copyHardwareWithVersion(hardwareV1Source, hardwareV2Source, '0.5.0-review.3')
  const rulesetSource = join(sources, 'ruleset')
  const sdkSource = join(sources, 'sdk-binding')
  mkdirSync(rulesetSource, { recursive: true })
  mkdirSync(sdkSource, { recursive: true })
  copyFileSync(join(sourceRoot, 'ruleset.json'), join(rulesetSource, 'ruleset.json'))
  copyFileSync(join(sourceRoot, 'sdk-binding.json'), join(sdkSource, 'sdk-binding.json'))

  const store = KnowledgeAssetStore.open({ root: assetsRoot })
  const hardwareV1 = await installSource(store, 'hardware', hardwareV1Source)
  const hardwareV2 = await installSource(store, 'hardware', hardwareV2Source)
  const ruleset = await installSource(store, 'ruleset', rulesetSource)
  const sdk = await installSource(store, 'sdk-binding', sdkSource)
  // 工程模式判定必须有真实规则集：装不上就是夹具/契约问题，直接失败而不是降级。
  if (hardwareV1.ref === null || hardwareV2.ref === null || ruleset.ref === null) {
    throw new Error(`managed prototype assets did not install: ${[...hardwareV1.issues, ...hardwareV2.issues, ...ruleset.issues].join('; ')}`)
  }
  const managedV1: ManagedAssets = { hardware: hardwareV1.ref, ruleset: ruleset.ref, sdk_binding: sdk.ref }
  const managedV2: ManagedAssets = { hardware: hardwareV2.ref, ruleset: ruleset.ref, sdk_binding: sdk.ref }
  const releaseV1: ProtocolRelease = {
    ...facts.release,
    package: hardwareV1.ref,
    ruleset_ref: ruleset.ref,
    ...(sdk.ref === null ? {} : { sdk_binding_ref: sdk.ref }),
  }
  const releaseV2: ProtocolRelease = {
    ...releaseV1,
    id: 'fixture:release:2',
    package: hardwareV2.ref,
    ...(sdk.ref === null ? {} : { sdk_binding_ref: sdk.ref }),
  }
  return {
    ...facts,
    store,
    assetsRoot,
    releaseV1,
    releaseV2,
    managedV1,
    managedV2,
    sdkInstalled: sdk.ref !== null,
  }
}

/** 知识相关环境变量；未给出 `MCU_KNOWLEDGE` 时保持默认关闭。 */
export function knowledgeEnv(root: string, extra: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv {
  return {
    MCU_KNOWLEDGE: '1',
    MCU_KNOWLEDGE_ENTRY: KNOWLEDGE_ENTRY,
    MCU_KNOWLEDGE_PYTHON: designFixture().python,
    MCU_KNOWLEDGE_ROOT: join(root, 'knowledge-assets'),
    ...extra,
  }
}

export { PROJECT_BINDING_FORMAT }
