import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { canonicalJson, contentDigest, parseStrictJsonBytes, sha256Hex, type JsonValue } from '../canonical.js'
import { fingerprintInput } from '../manifest.js'
import { KnowledgeAssetStore } from '../store.js'
import { createKnowledgeRelease } from '../release.js'
import { assertAssetRef } from '../release.js'
import type {
  AssetKind,
  AssetRef,
  ImportConfirmation,
  ImportPlan,
  ImportReceipt,
  ImportTransactionHooks,
  KnowledgeRelease,
} from '../types.js'

/**
 * Synthetic knowledge packages for development acceptance.
 *
 * These fixtures mirror the deep series layout (`system/`, `peripherals/`,
 * `evidence.json`, `NOTICE.md`) and are generated from data, so every digest is
 * consistent by construction. Hand-written variants only exist to prove that a
 * specific defect is rejected.
 */
export const SYNTHETIC_SOURCE_ID = 'demo:ds'
export const SYNTHETIC_EVIDENCE_ID = 'demo:ev-tx'
export const SYNTHETIC_SOURCE_TEXT = 'Synthetic demo datasheet for managed asset tests.\n'
export const SYNTHETIC_NOTICE = '# Synthetic demo package notice\n\nSynthetic fixture data only. No third-party material is included.\n'

export interface SyntheticFile {
  readonly path: string
  readonly content: string
  readonly sha256: string
  readonly bytes: number
}

export interface BuiltPackage {
  readonly directory: string
  readonly kind: AssetKind
  readonly ref: AssetRef
  readonly manifest: Record<string, JsonValue>
  readonly files: readonly SyntheticFile[]
}

export interface SyntheticHardwareOptions {
  readonly id?: string
  readonly version?: string
  readonly formatVersion?: string
  readonly structureProfile?: string
  readonly queryContract?: string
  readonly title?: string
  readonly vendor?: string
  readonly family?: string
  readonly distribution?: JsonValue
  readonly dependencies?: JsonValue
  readonly inputs?: JsonValue
  readonly sections?: JsonValue
  readonly notice?: string
  /** Replace or add data files; every entry is declared unless listed in `undeclared`. */
  readonly files?: Readonly<Record<string, string>>
  /** Files written to disk but intentionally absent from the manifest. */
  readonly undeclared?: Readonly<Record<string, string>>
  /** Declared files intentionally not written to disk. */
  readonly missing?: readonly string[]
  readonly contentFingerprint?: string
  readonly omitContentFingerprint?: boolean
  /** Emit `files[].bytes`; the 0.5 contract omits it, the 0.4 sample carries it. */
  readonly includeBytes?: boolean
  /** Extra top-level manifest fields, e.g. `counts` or a generator stamp. */
  readonly manifestOverrides?: Readonly<Record<string, JsonValue>>
}

export interface SyntheticSingleOptions {
  readonly id?: string
  readonly version?: string
  readonly formatVersion?: string
  /** The 0.5 prototype rule set omits `format_version`; the profile supplies it. */
  readonly includeFormatVersion?: boolean
  readonly contentFingerprint?: string
  readonly omitContentFingerprint?: boolean
  readonly extraFields?: Readonly<Record<string, JsonValue>>
}

function writeJson(directory: string, relativePath: string, value: JsonValue): void {
  const target = join(directory, ...relativePath.split('/'))
  mkdirSync(dirname(target), { recursive: true })
  writeFileSync(target, `${canonicalJson(value)}\n`, 'utf8')
}

function writeText(directory: string, relativePath: string, content: string): void {
  const target = join(directory, ...relativePath.split('/'))
  mkdirSync(dirname(target), { recursive: true })
  writeFileSync(target, content, 'utf8')
}

function syntheticSourceSha256(): string {
  return sha256Hex(Buffer.from(SYNTHETIC_SOURCE_TEXT, 'utf8'))
}

const DEFAULT_DATA_FILES: Readonly<Record<string, string>> = {
  'system/core.json': `${canonicalJson({
    format_version: 'mcu-kb/0.3',
    scope: { vendor: 'puya', family: 'DEMO', part_numbers: ['DEMO001'], package_definition_ids: ['DEMO001:LQFP64'] },
    pads: [{ id: 'pad:pa9', name: 'PA9' }, { id: 'pad:pa10', name: 'PA10' }],
    routes: [{ id: 'route:usart1.tx', signal: 'usart1.tx', pad_ref: 'pad:pa9' }],
  })}\n`,
  'system/dialect.json': `${canonicalJson({ format_version: 'mcu-kb/0.3', sdk: { id: 'demo-sdk' }, selectors: {} })}\n`,
  'peripherals/usart/core.json': `${canonicalJson({
    format_version: 'mcu-kb/0.3',
    peripheral: { instances: [{ id: 'instance:usart1', name: 'USART1' }] },
    scope_ref: 'puya:DEMO:LQFP64',
  })}\n`,
  'peripherals/usart/dialect.json': `${canonicalJson({ format_version: 'mcu-kb/0.3', peripheral: { symbols: { tx: 'USART1_TX' } } })}\n`,
  'evidence.json': `${canonicalJson({
    format_version: 'mcu-kb/0.3',
    sources: {
      [SYNTHETIC_SOURCE_ID]: {
        kind: 'datasheet',
        title: 'Synthetic demo datasheet',
        publisher: 'Synthetic',
        version: 'V1.0',
        sha256: syntheticSourceSha256(),
        size_bytes: Buffer.byteLength(SYNTHETIC_SOURCE_TEXT, 'utf8'),
        license: { declared: 'synthetic', redistribution: 'not_reviewed' },
      },
    },
    evidence: {
      [SYNTHETIC_EVIDENCE_ID]: {
        source_ref: SYNTHETIC_SOURCE_ID,
        anchor: 'USART1_TX',
        lines: [42, 44],
        kind: 'text',
        review: 'source_checked',
      },
    },
  })}\n`,
  'NOTICE.md': SYNTHETIC_NOTICE,
}

function defaultInputs(): JsonValue {
  return [{
    source_id: SYNTHETIC_SOURCE_ID,
    version: 'V1.0',
    sha256: syntheticSourceSha256(),
    redistribution: 'not_reviewed',
  }]
}

function defaultSections(): JsonValue {
  return [
    {
      id: 'system',
      kind: 'system',
      files: ['system/core.json', 'system/dialect.json'],
      scope_refs: ['puya:DEMO:LQFP64'],
      source_refs: [SYNTHETIC_SOURCE_ID],
      coverage: 'partial',
      counts: { routes: 1 },
    },
    {
      id: 'peripherals/usart',
      kind: 'peripheral',
      files: ['peripherals/usart/core.json', 'peripherals/usart/dialect.json'],
      scope_refs: ['puya:DEMO:LQFP64'],
      source_refs: [SYNTHETIC_SOURCE_ID],
      coverage: 'partial',
    },
  ]
}

function packageDescriptor(options: SyntheticHardwareOptions, version: string): JsonValue {
  return {
    id: options.id ?? 'puya.demo',
    version,
    title: options.title ?? 'Synthetic demo series package',
    vendor: options.vendor ?? 'puya',
    family: options.family ?? 'DEMO',
    created_at: '2026-11-20T00:00:00.000Z',
    updated_at: '2026-11-20T00:00:00.000Z',
  }
}

export function buildSyntheticHardwarePackage(directory: string, options: SyntheticHardwareOptions = {}): BuiltPackage {
  rmSync(directory, { recursive: true, force: true })
  mkdirSync(directory, { recursive: true })
  const version = options.version ?? '1.0.0'
  const disk: Record<string, string> = { ...DEFAULT_DATA_FILES, ...options.files }
  if (options.notice !== undefined) disk['NOTICE.md'] = options.notice
  const missing = new Set(options.missing ?? [])
  const undeclared = options.undeclared ?? {}
  const declaredPaths = Object.keys(disk).sort()
  const files: SyntheticFile[] = declaredPaths.map((path) => {
    const content = disk[path] as string
    return { path, content, sha256: sha256Hex(Buffer.from(content, 'utf8')), bytes: Buffer.byteLength(content, 'utf8') }
  })
  const manifest: Record<string, JsonValue> = {
    package: packageDescriptor(options, version),
    format_version: options.formatVersion ?? 'mcu-kb/0.3',
    structure_profile: options.structureProfile ?? 'mcu-kb-deep/0.5-review',
    query_contract: options.queryContract ?? 'mcu-kb-query/0.3',
    files: files.map(file => ({
      path: file.path,
      sha256: file.sha256,
      ...(options.includeBytes === false ? {} : { bytes: file.bytes }),
    })),
    sections: options.sections ?? defaultSections(),
    inputs: options.inputs ?? defaultInputs(),
    dependencies: options.dependencies ?? [],
    distribution: options.distribution ?? { status: 'local_only', basis: 'synthetic fixture' },
    notice: 'NOTICE.md',
    counts: { pads: 2, routes: 1 },
    generator: { name: 'knowledge-assets fixture', version: '0.1.0', method: 'synthetic' },
  }
  if (options.manifestOverrides !== undefined) Object.assign(manifest, options.manifestOverrides)
  const computed = contentDigest(fingerprintInput(manifest))
  if (options.omitContentFingerprint !== true) manifest['content_fingerprint'] = options.contentFingerprint ?? computed
  const fingerprint = typeof manifest['content_fingerprint'] === 'string' && manifest['content_fingerprint'].startsWith('sha256:')
    ? manifest['content_fingerprint']
    : computed
  for (const file of files) {
    if (missing.has(file.path)) continue
    writeText(directory, file.path, file.content)
  }
  for (const [path, content] of Object.entries(undeclared)) writeText(directory, path, content)
  writeJson(directory, 'manifest.json', manifest)
  const packageValue = manifest['package'] as Record<string, JsonValue>
  return {
    directory,
    kind: 'hardware',
    ref: { id: String(packageValue['id']), version: String(packageValue['version']), content_fingerprint: fingerprint },
    manifest,
    files,
  }
}

export interface SyntheticSdkBindingOptions extends SyntheticSingleOptions {
  readonly hardwareRef: AssetRef
  readonly sdk?: JsonValue
}

export function buildSyntheticSdkBinding(directory: string, options: SyntheticSdkBindingOptions): BuiltPackage {
  rmSync(directory, { recursive: true, force: true })
  mkdirSync(directory, { recursive: true })
  const hardwareRef = assertAssetRef(options.hardwareRef, 'hardware_ref')
  const extraFields = options.extraFields ?? {}
  const document: Record<string, JsonValue> = {
    ...(options.includeFormatVersion === false ? {} : { format_version: options.formatVersion ?? 'mcu-kb-sdk-binding/0.1' }),
    id: options.id ?? 'demo-sdk-binding',
    version: options.version ?? '1.0.0',
    hardware_ref: { id: hardwareRef.id, version: hardwareRef.version, content_fingerprint: hardwareRef.content_fingerprint },
    sdk: options.sdk ?? { vendor: 'synthetic', header: 'demo.h', symbols: { USART1_TX: 'LL_USART_TX' } },
    ...extraFields,
  }
  addFingerprint(document, options)
  writeJson(directory, 'sdk-binding.json', document)
  return singlePackage(directory, 'sdk-binding', document)
}

export interface SyntheticRulesetOptions extends SyntheticSingleOptions {
  readonly implementationRegistry?: AssetRef
}

export function buildSyntheticRuleset(directory: string, options: SyntheticRulesetOptions = {}): BuiltPackage {
  rmSync(directory, { recursive: true, force: true })
  mkdirSync(directory, { recursive: true })
  const registry = options.implementationRegistry ?? {
    id: 'mcu-kb-assessment-python',
    version: '0.1.0',
    content_fingerprint: contentDigest({ implementation: 'synthetic', version: '0.1.0' }),
  }
  const extraFields = options.extraFields ?? {}
  const document: Record<string, JsonValue> = {
    ...(options.includeFormatVersion === false ? {} : { format_version: options.formatVersion ?? 'mcu-kb-ruleset/0.1' }),
    id: options.id ?? 'demo-ruleset',
    version: options.version ?? '1.0.0',
    implementation_registry_ref: {
      id: registry.id,
      version: registry.version,
      content_fingerprint: registry.content_fingerprint,
    },
    rules: [{ id: 'rule:demo', scope: 'silicon', outcome: 'unknown' }],
    ...extraFields,
  }
  addFingerprint(document, options)
  writeJson(directory, 'ruleset.json', document)
  return singlePackage(directory, 'ruleset', document)
}

function addFingerprint(document: Record<string, JsonValue>, options: SyntheticSingleOptions): void {
  const content = { ...document }
  delete content['content_fingerprint']
  if (options.omitContentFingerprint !== true) document['content_fingerprint'] = options.contentFingerprint ?? contentDigest(content)
}

function singlePackage(directory: string, kind: AssetKind, document: Record<string, JsonValue>): BuiltPackage {
  const file = kind === 'hardware' ? 'manifest.json' : kind === 'sdk-binding' ? 'sdk-binding.json' : 'ruleset.json'
  const content = `${canonicalJson(document)}\n`
  return {
    directory,
    kind,
    ref: {
      id: String(document['id']),
      version: String(document['version']),
      content_fingerprint: String(document['content_fingerprint']),
    },
    manifest: document,
    files: [{ path: file, content, sha256: sha256Hex(Buffer.from(content, 'utf8')), bytes: Buffer.byteLength(content, 'utf8') }],
  }
}

/** Rewrite the manifest through a mutation callback; useful for negative fixtures. */
export function rewriteManifest(directory: string, mutate: (manifest: Record<string, JsonValue>) => void): void {
  const path = join(directory, 'manifest.json')
  const manifest = parseStrictJsonBytes(readFileSync(path), 'manifest.json').value as Record<string, JsonValue>
  mutate(manifest)
  writeJson(directory, 'manifest.json', manifest)
}

/** Rewrite a single-document asset through a mutation callback. */
export function rewriteDocument(directory: string, filename: string, mutate: (document: Record<string, JsonValue>) => void): void {
  const path = join(directory, filename)
  const document = parseStrictJsonBytes(readFileSync(path), filename).value as Record<string, JsonValue>
  mutate(document)
  writeJson(directory, filename, document)
}

/** Replace one data file's bytes without touching the manifest. */
export function tamperFile(directory: string, relativePath: string, content: string): void {
  writeText(directory, relativePath, content)
}

/** Write an extra file that the manifest does not declare. */
export function smuggleFile(directory: string, relativePath: string, content: string): void {
  writeText(directory, relativePath, content)
}

export function syntheticConfirmation(confirmedBy = 'synthetic fixture'): ImportConfirmation {
  return { confirmed: true, confirmed_at: '2026-11-20T00:00:00.000Z', confirmed_by: confirmedBy }
}

/** Run the full preflight → confirmation → commit path for one synthetic package. */
export async function installSyntheticPackage(store: KnowledgeAssetStore, directory: string, kind: AssetKind): Promise<{ plan: ImportPlan; receipt: ImportReceipt }> {
  const plan = await store.preflightImport({ kind, sourceDirectory: directory })
  if (plan.action !== 'install') return { plan, receipt: failedReceipt(plan) }
  const receipt = await store.commitImport({
    candidate_id: plan.candidate_id,
    plan_digest: plan.plan_digest,
    confirmation: syntheticConfirmation(),
  })
  return { plan, receipt }
}

function failedReceipt(plan: ImportPlan): ImportReceipt {
  return {
    format: 'mcu-kb-import/0.1',
    status: 'failed',
    code: plan.issues[0]?.code ?? 'invalid_manifest',
    ref: plan.ref,
    record: null,
    index_revision: plan.index_revision,
    managed_location: null,
    reused: false,
    issues: plan.issues,
  }
}

export interface InstalledSyntheticKnowledge {
  readonly store: KnowledgeAssetStore
  readonly workspace: string
  readonly hardware_v1: AssetRef
  readonly hardware_v2: AssetRef
  readonly sdk_binding_v1: AssetRef
  readonly sdk_binding_v2: AssetRef
  readonly ruleset: AssetRef
  readonly release_v1: KnowledgeRelease
  readonly release_v2: KnowledgeRelease
  readonly original_path: string
  readonly sourceDirectory: (name: string) => string
}

export interface InstallSyntheticKnowledgeOptions {
  /** Managed knowledge root, normally `<temp>/knowledge`. */
  readonly root: string
  /** Workspace that holds the synthetic candidate sources; must stay outside `root`. */
  readonly workspace: string
  readonly hooks?: ImportTransactionHooks
  readonly registerOriginal?: boolean
}

function v2Files(): Readonly<Record<string, string>> {
  return {
    'system/core.json': `${canonicalJson({
      format_version: 'mcu-kb/0.3',
      scope: { vendor: 'puya', family: 'DEMO', part_numbers: ['DEMO001'], package_definition_ids: ['DEMO001:LQFP64'] },
      pads: [{ id: 'pad:pa9', name: 'PA9' }, { id: 'pad:pa10', name: 'PA10' }],
      routes: [
        { id: 'route:usart1.tx', signal: 'usart1.tx', pad_ref: 'pad:pa9' },
        { id: 'route:usart1.rx', signal: 'usart1.rx', pad_ref: 'pad:pa10' },
      ],
    })}\n`,
  }
}

/**
 * Build, preflight and install the standard synthetic set: hardware v1 and v2,
 * an SDK binding per hardware version, one rule set and a registered original.
 * Task 3 can use the returned fixed references directly.
 */
export async function installSyntheticKnowledgeAssets(options: InstallSyntheticKnowledgeOptions): Promise<InstalledSyntheticKnowledge> {
  const workspace = options.workspace
  const sources = join(workspace, 'sources')
  const originals = join(workspace, 'originals')
  mkdirSync(sources, { recursive: true })
  mkdirSync(originals, { recursive: true })
  const originalPath = join(originals, 'demo-datasheet.md')
  writeText(originals, 'demo-datasheet.md', SYNTHETIC_SOURCE_TEXT)
  const hardwareV1 = buildSyntheticHardwarePackage(join(sources, 'puya.demo', '1.0.0'), { version: '1.0.0' })
  const hardwareV2 = buildSyntheticHardwarePackage(join(sources, 'puya.demo', '2.0.0'), { version: '2.0.0', files: v2Files() })
  const sdkV1 = buildSyntheticSdkBinding(join(sources, 'demo-sdk-binding', '1.0.0'), { hardwareRef: hardwareV1.ref })
  const sdkV2 = buildSyntheticSdkBinding(join(sources, 'demo-sdk-binding', '2.0.0'), {
    version: '2.0.0',
    hardwareRef: hardwareV2.ref,
    sdk: { vendor: 'synthetic', header: 'demo_v2.h' },
  })
  const ruleset = buildSyntheticRuleset(join(sources, 'demo-ruleset', '1.0.0'))
  let installCounter = 0
  const store = KnowledgeAssetStore.open({
    root: options.root,
    now: () => new Date('2026-11-20T00:00:00.000Z'),
    installId: () => `synthetic-install-${++installCounter}`,
    // Synthetic fixtures are deliberately minimal and are not 0.5 Schema-valid.
    validateDataSchema: false,
    ...(options.hooks === undefined ? {} : { hooks: options.hooks }),
  })
  const install = async (built: BuiltPackage): Promise<void> => {
    const { receipt } = await installSyntheticPackage(store, built.directory, built.kind)
    if (receipt.status !== 'installed') {
      throw new Error(`synthetic install failed: ${receipt.code ?? receipt.status} ${receipt.issues.map(issue => issue.code).join(', ')}`)
    }
  }
  await install(hardwareV1)
  await install(hardwareV2)
  await install(sdkV1)
  await install(sdkV2)
  await install(ruleset)
  if (options.registerOriginal !== false) {
    store.registerSourceOriginal({ source_id: SYNTHETIC_SOURCE_ID, path: originalPath, sha256: syntheticSourceSha256(), label: 'synthetic demo datasheet' })
  }
  const releaseV1 = createKnowledgeRelease({
    hardware: hardwareV1.ref,
    sdkBinding: sdkV1.ref,
    ruleset: ruleset.ref,
    createdAt: '2026-11-20T00:00:00.000Z',
  })
  const releaseV2 = createKnowledgeRelease({
    hardware: hardwareV2.ref,
    sdkBinding: sdkV2.ref,
    ruleset: ruleset.ref,
    createdAt: '2026-11-20T00:00:00.000Z',
  })
  return {
    store,
    workspace,
    hardware_v1: hardwareV1.ref,
    hardware_v2: hardwareV2.ref,
    sdk_binding_v1: sdkV1.ref,
    sdk_binding_v2: sdkV2.ref,
    ruleset: ruleset.ref,
    release_v1: releaseV1,
    release_v2: releaseV2,
    original_path: originalPath,
    sourceDirectory: (name: string) => join(sources, ...name.split('/')),
  }
}
