/**
 * 用户级知识库 Skill 存储。
 *
 * 内容装到 `<root>/skills/<skill_id>/<version>/`，工程只保存锁；本模块只负责
 * 安装、全树校验、registry、卸载事务与恢复。工程锁/会话快照/查询执行在后续模块接入。
 */
import { createHash, randomUUID } from 'node:crypto'
import {
  closeSync,
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmdirSync,
  rmSync,
  statSync,
  unlinkSync,
  writeFileSync,
  writeSync,
} from 'node:fs'
import { dirname, isAbsolute, join, relative, resolve } from 'node:path'
import {
  inspectProjectSkill,
  isProjectSkillRelativePath,
  readProjectSkillManifest,
  type ProjectSkillCoverage,
  type ProjectSkillFile,
  type ProjectSkillManifest,
} from './project-skills.js'

export const KNOWLEDGE_REGISTRY_FORMAT = 'mcu-knowledge-registry/0.1'
export const KNOWLEDGE_REFERENCES_FORMAT = 'mcu-knowledge-references/0.1'
export const KNOWLEDGE_SKILL_ID = /^kb-(?:mcu|motor|display|sensor|power|rf|board|protocol)-[a-z0-9]+(?:-[a-z0-9]+)+$/u
export const KNOWLEDGE_VERSION = /^[0-9][0-9A-Za-z._+-]{0,63}$/u
const SHA = /^sha256:[a-f0-9]{64}$/u
const TREE_SHA = /^sha256-tree:[a-f0-9]{64}$/u
const HEX = /^[a-f0-9]{64}$/u
const DISTRIBUTIONS = new Set(['local_only', 'distributable'])

export interface KnowledgeSkillManifest extends ProjectSkillManifest {
  readonly license?: string
  readonly distribution?: 'local_only' | 'distributable'
  readonly sources?: readonly Record<string, unknown>[]
}

export interface KnowledgeSkillEntry {
  readonly skillId: string
  readonly version: string
  readonly contentFingerprint: string
  readonly manifestSha256: string
  readonly querySha256?: string
  readonly generatorSha256?: string
  readonly treeFingerprint: string
  readonly integrity: 'protected' | 'docs-only'
  readonly installedAt: string
  readonly source: string
  readonly license?: string
  readonly distribution?: 'local_only' | 'distributable'
}

export interface KnowledgeRemovingEntry {
  readonly skillId: string
  readonly version: string
  readonly contentFingerprint: string
  readonly startedAt: string
}

export interface KnowledgeRegistry {
  readonly format: typeof KNOWLEDGE_REGISTRY_FORMAT
  readonly revision: number
  readonly skills: readonly KnowledgeSkillEntry[]
  readonly removing: readonly KnowledgeRemovingEntry[]
}

export type KnowledgeReferenceKind = 'project' | 'session'

export interface KnowledgeReferencePin {
  readonly skillId: string
  readonly version: string
  readonly contentFingerprint: string
}

export interface KnowledgeReference {
  readonly opId: string
  readonly status: 'pending' | 'confirmed'
  readonly kind: KnowledgeReferenceKind
  readonly target: string
  readonly pins: readonly KnowledgeReferencePin[]
  readonly updatedAt: string
}

export interface KnowledgeReferenceInput {
  readonly opId?: string
  readonly status: 'pending' | 'confirmed'
  readonly kind: KnowledgeReferenceKind
  readonly target: string
  readonly pins: readonly KnowledgeReferencePin[]
}

interface KnowledgeReferenceIndex {
  readonly format: typeof KNOWLEDGE_REFERENCES_FORMAT
  readonly revision: number
  readonly entries: readonly KnowledgeReference[]
}

export interface KnowledgeSkillStoreOptions {
  readonly root: string
  readonly now?: () => Date
  readonly lock?: {
    readonly waitMs?: number
    readonly staleMs?: number
  }
  /** Fault injection for recovery tests; never set by production callers. */
  readonly testHooks?: {
    readonly beforeRegistryWrite?: () => void
  }
}

export interface KnowledgeSkillInspection {
  readonly directory: string
  readonly manifest: KnowledgeSkillManifest
  readonly contentFingerprint: string
  readonly manifestSha256: string
  readonly querySha256?: string
  readonly generatorSha256?: string
  readonly coverage?: ProjectSkillCoverage
}

export interface InstallKnowledgeSkillOptions {
  readonly expectedInspection?: Pick<KnowledgeSkillInspection, 'contentFingerprint' | 'manifestSha256'>
}

export interface InstalledKnowledgeSkill extends KnowledgeSkillEntry {
  readonly directory: string
  readonly reused: boolean
}

interface KnowledgeInstallTransaction {
  readonly format: 'mcu-knowledge-install/0.1'
  readonly entry: KnowledgeSkillEntry
  readonly target: string
}

export class KnowledgeSkillStoreError extends Error {
  constructor(readonly code: string, message: string) {
    super(message)
  }
}

export class KnowledgeSkillReferencedError extends KnowledgeSkillStoreError {
  constructor(
    blocking: readonly string[],
    readonly running: boolean,
  ) {
    super('refused/referenced_skill', `skill is still referenced: ${blocking.join(', ')}`)
  }
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value)

function referencePinAt(value: unknown, path: string): KnowledgeReferencePin {
  if (!isRecord(value) || typeof value['skillId'] !== 'string' || !KNOWLEDGE_SKILL_ID.test(value['skillId'])
    || typeof value['version'] !== 'string' || !KNOWLEDGE_VERSION.test(value['version'])
    || typeof value['contentFingerprint'] !== 'string' || !SHA.test(value['contentFingerprint'])) {
    fail('reference_invalid', `invalid reference pin: ${path}`)
  }
  return {
    skillId: value['skillId'],
    version: value['version'],
    contentFingerprint: value['contentFingerprint'],
  }
}

function fail(code: string, message: string): never {
  throw new KnowledgeSkillStoreError(code, message)
}

function timestamp(now: () => Date): string {
  return now().toISOString()
}

function sleepSync(milliseconds: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, milliseconds)
}

function processAlive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return (error as NodeJS.ErrnoException).code !== 'ESRCH'
  }
}

function isText(value: unknown): value is string {
  return typeof value === 'string' && value.trim() !== '' && value === value.trim()
}

function nonEmptyUniqueTexts(value: unknown): value is readonly string[] {
  return Array.isArray(value) && value.length > 0 && value.every(isText) && new Set(value).size === value.length
}

function sourceDigest(path: string, files: readonly ProjectSkillFile[], tree: boolean): string | undefined {
  if (!tree) {
    const file = files.find(file => file.path === path)
    return file === undefined ? undefined : `sha256:${file.sha256}`
  }
  const prefix = `${path}/`
  // files[] is sorted by package-relative path when the manifest is parsed.
  const children = files.filter(file => file.path.startsWith(prefix))
  if (children.length === 0) return undefined
  const hash = createHash('sha256')
  for (const child of children) hash.update(`${child.path.slice(prefix.length)}\t${child.bytes}\t${child.sha256}\n`, 'utf8')
  return `sha256-tree:${hash.digest('hex')}`
}

function validateSources(manifest: KnowledgeSkillManifest): void {
  const sources = manifest.sources ?? []
  if (sources.length === 0 && manifest.files.some(file => file.path.startsWith('references/sources/'))) {
    fail('sources_invalid', 'sources must describe bundled vendor materials')
  }
  const seen = new Set<string>()
  for (const source of sources) {
    const id = source['source_id']
    const path = source['path']
    const digest = source['sha256']
    const distribution = source['distribution']
    if (!isText(id) || seen.has(id) || !isText(source['kind']) || !isText(source['version']) || !isText(source['license'])
      || typeof distribution !== 'string' || !DISTRIBUTIONS.has(distribution)
      || typeof digest !== 'string' || (!SHA.test(digest) && !TREE_SHA.test(digest))
      || typeof path !== 'string' || !path.startsWith('references/sources/') || !isProjectSkillRelativePath(path)) {
      fail('sources_invalid', 'sources[] must declare unique source_id, kind, version, sha256, path, license and distribution')
    }
    seen.add(id)
    if (sourceDigest(path, manifest.files, TREE_SHA.test(digest)) !== digest) {
      fail('sources_invalid', `sources[] path or sha256 does not match files[]: ${path}`)
    }
    if (distribution === 'local_only' && manifest.distribution !== 'local_only') {
      fail('distribution_invalid', 'package distribution must be local_only when sources[] contains local_only materials')
    }
  }
}

function validateManifest(manifest: KnowledgeSkillManifest): KnowledgeSkillManifest {
  if (!KNOWLEDGE_SKILL_ID.test(manifest.skill_id)) fail('skill_id_invalid', `invalid skill_id: ${manifest.skill_id}`)
  if (!KNOWLEDGE_VERSION.test(manifest.version)) fail('version_invalid', `invalid version: ${manifest.version}`)
  if (manifest.skill_id !== `kb-${manifest.domain}-${manifest.vendor}-${manifest.subject}`) {
    fail('skill_id_invalid', 'skill_id must equal kb-<domain>-<vendor>-<subject>')
  }
  const target = manifest.target
  if (!isText(target['kind'])) fail('target_invalid', 'target.kind is required')
  if (target['vendor'] !== manifest.vendor) fail('target_invalid', 'target.vendor must match manifest.vendor')
  if (manifest.domain === 'mcu') {
    if (target['kind'] !== 'mcu-series' && target['kind'] !== 'mcu-device') fail('target_invalid', 'mcu target.kind is invalid')
    if (target['kind'] === 'mcu-series') {
      if (!isText(target['series'])) fail('target_invalid', 'target.series is required')
      if (!nonEmptyUniqueTexts(target['parts'])) fail('target_invalid', 'target.parts must contain unique part numbers')
    } else if (!isText(target['part'])) {
      fail('target_invalid', 'target.part is required')
    }
  }
  if (!nonEmptyUniqueTexts(manifest.capabilities) || manifest.capabilities.some(value => !/^[a-z][a-z0-9_-]*$/u.test(value))) {
    fail('capabilities_invalid', 'capabilities must contain unique lowercase identifiers')
  }
  if (typeof manifest.license !== 'string' || manifest.license.trim() === '') fail('license_missing', 'license is required')
  if (manifest.distribution === undefined || !DISTRIBUTIONS.has(manifest.distribution)) {
    fail('distribution_invalid', 'distribution must be local_only or distributable')
  }
  validateSources(manifest)
  if (manifest.query !== undefined) {
    if (manifest.query.runtime !== 'node' || manifest.query.entry !== 'query.cjs' || manifest.query.protocol !== 'vendor-query/1'
      || !manifest.files.some(file => file.path === 'query.cjs')) {
      fail('query_invalid', 'query must bind vendor-query/1 to the declared query.cjs file')
    }
    const binding = manifest.query.binding
    if (!isRecord(binding) || binding.format !== 'vendor-query-binding/1'
      || !nonEmptyUniqueTexts(binding.request) || !nonEmptyUniqueTexts(binding.response)
      || [...binding.request, ...binding.response].some(field => !/^[A-Za-z][A-Za-z0-9_]*$/u.test(field))) {
      fail('query_binding_missing', 'query.binding must declare request and response fields')
    }
    if (manifest.domain === 'mcu') {
      for (const field of ['packageId', 'packageVersion', 'device', 'package']) {
        if (!binding.request.includes(field) || !binding.response.includes(field)) {
          fail('query_binding_missing', `query.binding must include ${field} in request and response`)
        }
      }
    }
  }
  return manifest
}

function inspectDirectory(directory: string): KnowledgeSkillInspection {
  if (!isAbsolute(directory)) fail('source_invalid', 'source directory must be absolute')
  const root = resolve(directory)
  if (!existsSync(root) || !statSync(root).isDirectory()) fail('source_missing', `source directory is missing: ${root}`)
  if (lstatSync(root).isSymbolicLink()) fail('source_linked', 'source directory must not be a symlink')
  let inspection: ReturnType<typeof inspectProjectSkill>
  try {
    inspection = inspectProjectSkill(root)
  } catch (error) {
    fail('source_invalid', error instanceof Error ? error.message : String(error))
  }
  const checked = validateManifest(inspection.manifest)
  const queryEntry = checked.query?.entry
  const queryFile = queryEntry === undefined ? undefined : checked.files.find(file => file.path === queryEntry)
  const generatorEntry = checked.generator?.entry
  const generatorFile = generatorEntry === undefined ? undefined : checked.files.find(file => file.path === generatorEntry)
  return {
    directory: root,
    manifest: checked,
    contentFingerprint: checked.content_fingerprint,
    manifestSha256: inspection.manifestSha256,
    ...(queryFile === undefined ? {} : { querySha256: queryFile.sha256 }),
    ...(generatorFile === undefined ? {} : { generatorSha256: generatorFile.sha256 }),
    ...(inspection.coverage === undefined ? {} : { coverage: inspection.coverage }),
  }
}

function requireSameInspection(actual: KnowledgeSkillInspection, expected: NonNullable<InstallKnowledgeSkillOptions['expectedInspection']>): void {
  if (actual.contentFingerprint !== expected.contentFingerprint || actual.manifestSha256 !== expected.manifestSha256) {
    fail('skill_fingerprint_mismatch', 'knowledge Skill changed since inspection')
  }
}

function copyTree(source: string, target: string, files: readonly ProjectSkillFile[]): void {
  mkdirSync(target, { recursive: true })
  for (const file of files) {
    if (!isProjectSkillRelativePath(file.path)) fail('source_invalid', `unsafe manifest path: ${file.path}`)
    const to = join(target, ...file.path.split('/'))
    mkdirSync(dirname(to), { recursive: true })
    copyFileSync(join(source, ...file.path.split('/')), to)
  }
  copyFileSync(join(source, 'manifest.json'), join(target, 'manifest.json'))
}

function emptyRegistry(): KnowledgeRegistry {
  return { format: KNOWLEDGE_REGISTRY_FORMAT, revision: 0, skills: [], removing: [] }
}

export class KnowledgeSkillStore {
  private readonly root: string
  private readonly now: () => Date
  private readonly registryFile: string
  private readonly referencesFile: string
  private readonly lockFile: string
  private readonly skillsRoot: string
  private readonly transactionsRoot: string
  private readonly lockWaitMs: number
  private readonly lockStaleMs: number
  private readonly beforeRegistryWrite: (() => void) | undefined

  constructor(options: KnowledgeSkillStoreOptions) {
    this.root = resolve(options.root)
    this.now = options.now ?? (() => new Date())
    this.registryFile = join(this.root, 'registry.json')
    this.referencesFile = join(this.root, 'references.json')
    this.lockFile = join(this.root, '.registry.lock')
    this.skillsRoot = join(this.root, 'skills')
    this.transactionsRoot = join(this.root, '.transactions')
    this.lockWaitMs = options.lock?.waitMs ?? 5_000
    this.lockStaleMs = options.lock?.staleMs ?? 30_000
    this.beforeRegistryWrite = options.testHooks?.beforeRegistryWrite
  }

  list(): readonly KnowledgeSkillEntry[] {
    return [...this.readRegistry().skills].sort((left, right) =>
      left.skillId === right.skillId ? left.version.localeCompare(right.version) : left.skillId.localeCompare(right.skillId))
  }

  /** registry revision；安装、卸载和恢复都会递增，供在途查询复核。 */
  revision(): number {
    return this.readRegistry().revision
  }

  get(skillId: string, version: string): KnowledgeSkillEntry | undefined {
    return this.readRegistry().skills.find(entry => entry.skillId === skillId && entry.version === version)
  }

  requireAvailable(pin: KnowledgeReferencePin): KnowledgeSkillEntry {
    const entry = this.get(pin.skillId, pin.version)
    if (entry === undefined || entry.contentFingerprint !== pin.contentFingerprint) {
      fail('skill_unavailable', `knowledge Skill is unavailable: ${pin.skillId}@${pin.version}`)
    }
    return entry
  }

  directory(entry: Pick<KnowledgeSkillEntry, 'skillId' | 'version'>): string {
    return this.versionDirectory(entry.skillId, entry.version)
  }

  resolve(skillId: string, version: string, contentFingerprint: string): KnowledgeSkillEntry {
    const entry = this.get(skillId, version)
    if (entry === undefined) fail('skill_unavailable', `skill is not installed: ${skillId}@${version}`)
    if (entry.contentFingerprint !== contentFingerprint) fail('skill_fingerprint_mismatch', `fingerprint mismatch: ${skillId}@${version}`)
    this.verify(entry)
    return entry
  }

  inspect(sourceDirectory: string): KnowledgeSkillInspection {
    return inspectDirectory(sourceDirectory)
  }

  install(sourceDirectory: string, options: InstallKnowledgeSkillOptions = {}): InstalledKnowledgeSkill {
    return this.withLock(() => {
      this.recoverLocked()
      const inspection = this.inspect(sourceDirectory)
      if (options.expectedInspection !== undefined) requireSameInspection(inspection, options.expectedInspection)
      const { manifest } = inspection
      const target = this.versionDirectory(manifest.skill_id, manifest.version)
      const registry = this.readRegistry()
      const existing = registry.skills.find(entry => entry.skillId === manifest.skill_id && entry.version === manifest.version)
      if (existsSync(target)) {
        if (existing === undefined) fail('registry_invalid', `installed directory is not registered: ${target}`)
        if (existing.contentFingerprint !== inspection.contentFingerprint) {
          fail('skill_fingerprint_mismatch', `version already exists with different content: ${manifest.skill_id}@${manifest.version}`)
        }
        this.verify(existing)
        return { ...existing, directory: target, reused: true }
      }
      if (existing !== undefined) fail('registry_invalid', `registry entry has no directory: ${manifest.skill_id}@${manifest.version}`)

      const entry: KnowledgeSkillEntry = {
        skillId: manifest.skill_id,
        version: manifest.version,
        contentFingerprint: inspection.contentFingerprint,
        manifestSha256: inspection.manifestSha256,
        ...(inspection.querySha256 === undefined ? {} : { querySha256: inspection.querySha256 }),
        ...(inspection.generatorSha256 === undefined ? {} : { generatorSha256: inspection.generatorSha256 }),
        treeFingerprint: inspection.contentFingerprint,
        integrity: 'docs-only',
        installedAt: timestamp(this.now),
        source: inspection.directory,
        ...(manifest.license === undefined ? {} : { license: manifest.license }),
        ...(manifest.distribution === undefined ? {} : { distribution: manifest.distribution }),
      }
      const stagingRoot = join(this.root, '.staging')
      mkdirSync(stagingRoot, { recursive: true })
      const staging = mkdtempSync(join(stagingRoot, 'install-'))
      const staged = join(staging, manifest.skill_id)
      try {
        copyTree(inspection.directory, staged, manifest.files)
        requireSameInspection(inspectDirectory(staged), inspection)
        this.writeTransaction({ format: 'mcu-knowledge-install/0.1', entry, target })
        mkdirSync(dirname(target), { recursive: true })
        renameSync(staged, target)
      } finally {
        rmSync(staging, { recursive: true, force: true })
      }
      this.writeRegistry({ ...registry, revision: registry.revision + 1, skills: [...registry.skills, entry] })
      this.removeTransaction(entry.skillId, entry.version)
      return { ...entry, directory: target, reused: false }
    })
  }

  verify(entry: KnowledgeSkillEntry): KnowledgeSkillManifest {
    const directory = this.versionDirectory(entry.skillId, entry.version)
    if (!existsSync(directory)) fail('skill_unavailable', `installed directory is missing: ${entry.skillId}@${entry.version}`)
    let inspection: KnowledgeSkillInspection
    try {
      inspection = inspectDirectory(directory)
    } catch (error) {
      fail('skill_tampered', error instanceof Error ? error.message : String(error))
    }
    if (inspection.contentFingerprint !== entry.contentFingerprint) fail('skill_tampered', 'installed fingerprint does not match registry')
    if (inspection.manifestSha256 !== entry.manifestSha256) fail('skill_tampered', 'installed manifest changed')
    return inspection.manifest
  }

  /** 只复核 manifest 身份；查询执行器再逐个核对实际读取的 knowledge 文件。 */
  manifest(entry: KnowledgeSkillEntry): KnowledgeSkillManifest {
    const directory = this.versionDirectory(entry.skillId, entry.version)
    let manifest: KnowledgeSkillManifest
    try {
      const checked = readProjectSkillManifest(directory)
      if (checked.manifestSha256 !== entry.manifestSha256) fail('skill_tampered', 'installed manifest changed')
      manifest = validateManifest(checked.manifest)
    } catch (error) {
      fail('skill_tampered', error instanceof Error ? error.message : String(error))
    }
    if (manifest.content_fingerprint !== entry.contentFingerprint) fail('skill_tampered', 'installed fingerprint does not match registry')
    return manifest
  }

  /** 引用只用于阻止误卸载；pending 一律按引用保留，崩溃不会少引用。 */
  references(): readonly KnowledgeReference[] {
    return [...this.readReferences().entries].sort((left, right) =>
      left.kind === right.kind ? left.target.localeCompare(right.target) : left.kind.localeCompare(right.kind))
  }

  /** 写入或更新一个工程/会话引用；同一 kind+target 保持原 opId。 */
  upsertReference(input: KnowledgeReferenceInput): KnowledgeReference {
    return this.withLock(() => {
      this.recoverLocked()
      return this.upsertReferenceLocked(input)
    })
  }

  private upsertReferenceLocked(input: KnowledgeReferenceInput): KnowledgeReference {
    if (input.kind !== 'project' && input.kind !== 'session') fail('reference_invalid', 'invalid reference kind')
    if (input.status !== 'pending' && input.status !== 'confirmed') fail('reference_invalid', 'invalid reference status')
    if (!isAbsolute(input.target)) fail('reference_invalid', 'reference target must be absolute')
    const target = resolve(input.target)
    const pins = input.pins.map((pin, index) => referencePinAt(pin, `pins[${index}]`))
    if (pins.length === 0) fail('reference_invalid', 'reference must contain at least one pin')
    const ids = new Set<string>()
    for (const pin of pins) {
      const key = `${pin.skillId}@${pin.version}`
      if (ids.has(key)) fail('reference_invalid', `duplicate reference pin: ${key}`)
      ids.add(key)
    }
    const index = this.readReferences()
    const existing = index.entries.find(entry => entry.kind === input.kind && entry.target === target)
    if (existing?.status === input.status && existing.pins.length === pins.length
      && existing.pins.every((pin, i) => pin.skillId === pins[i]?.skillId && pin.version === pins[i]?.version
        && pin.contentFingerprint === pins[i]?.contentFingerprint)) return existing
    const entry: KnowledgeReference = {
      opId: existing?.opId ?? input.opId ?? randomUUID(),
      status: input.status,
      kind: input.kind,
      target,
      pins,
      updatedAt: timestamp(this.now),
    }
    this.writeReferences({
      ...index,
      revision: index.revision + 1,
      entries: [...index.entries.filter(row => row !== existing), entry],
    })
    return entry
  }

  /** Verify the durable source while serialized with project writes and uninstall. */
  reconcileReference(kind: KnowledgeReferenceKind, target: string, readPins: () => readonly KnowledgeReferencePin[] | undefined,
    pendingSessionTarget?: string): void {
    this.withLock(() => {
      this.recoverLocked()
      const pins = readPins()
      if (pins === undefined) return
      const previous = this.readReferences().entries.find(entry => entry.kind === kind && entry.target === resolve(target))
      const alreadyRegistered = pins.every(pin => previous?.pins.some(row => row.skillId === pin.skillId
        && row.version === pin.version && row.contentFingerprint === pin.contentFingerprint))
      if (!alreadyRegistered) this.prepareReferenceLocked(kind, target, [...(previous?.pins ?? []), ...pins])
      this.confirmReferenceLocked(kind, target, pins)
      // Protect the new session before another process can unpin and uninstall these versions.
      if (pendingSessionTarget !== undefined && pins.length > 0) {
        this.upsertReferenceLocked({ kind: 'session', target: pendingSessionTarget, status: 'pending', pins })
      }
    })
  }

  updateProjectReference(target: string, prepare: () => {
    previous: readonly KnowledgeReferencePin[]
    next: readonly KnowledgeReferencePin[]
    save(): void
  }): void {
    this.withLock(() => {
      this.recoverLocked()
      const { previous, next, save } = prepare()
      const registered = this.readReferences().entries.find(entry => entry.kind === 'project' && entry.target === resolve(target))
      this.prepareReferenceLocked('project', target, [...(registered?.pins ?? []), ...previous, ...next])
      save()
      this.confirmReferenceLocked('project', target, next)
    })
  }

  private prepareReferenceLocked(kind: KnowledgeReferenceKind, target: string, pins: readonly KnowledgeReferencePin[]): void {
    const unique = [...new Map(pins.map(pin => [`${pin.skillId}@${pin.version}`, pin])).values()]
    if (unique.length > 0) this.upsertReferenceLocked({ kind, target, status: 'pending', pins: unique })
  }

  private confirmReferenceLocked(kind: KnowledgeReferenceKind, target: string, pins: readonly KnowledgeReferencePin[]): void {
    if (pins.length > 0) this.upsertReferenceLocked({ kind, target, status: 'confirmed', pins })
    else this.removeReferenceLocked(target, kind)
  }

  forgetProjectReference(opId: string, verify: (entry: KnowledgeReference) => boolean): boolean {
    return this.withLock(() => {
      const entry = this.readReferences().entries.find(row => row.kind === 'project' && row.opId === opId)
      return entry !== undefined && verify(entry) && this.removeReferenceLocked(entry.target, 'project')
    })
  }

  /** 删除引用；会话删除、解除工程锁定后调用。 */
  removeReference(target: string, kind?: KnowledgeReferenceKind): boolean {
    return this.withLock(() => {
      this.recoverLocked()
      return this.removeReferenceLocked(target, kind)
    })
  }

  removeDeletedWorkspaceSessionReferences(stateRoot: string): void {
    this.withLock(() => {
      if (lstatSync(stateRoot, { throwIfNoEntry: false }) !== undefined) {
        fail('reference_invalid', 'workspace state still exists')
      }
      const sessions = join(stateRoot, 'agent', 'sessions')
      const index = this.readReferences()
      const entries = index.entries.filter(entry => entry.kind !== 'session' || relative(sessions, dirname(entry.target)) !== '')
      if (entries.length !== index.entries.length) {
        this.writeReferences({ ...index, revision: index.revision + 1, entries })
      }
    })
  }

  private removeReferenceLocked(target: string, kind?: KnowledgeReferenceKind): boolean {
    const index = this.readReferences()
    const resolved = resolve(target)
    const entries = index.entries.filter(entry => !(entry.target === resolved && (kind === undefined || entry.kind === kind)))
    if (entries.length === index.entries.length) return false
    this.writeReferences({ ...index, revision: index.revision + 1, entries })
    return true
  }

  referencesFor(skillId: string, version: string, contentFingerprint?: string): readonly KnowledgeReference[] {
    return this.readReferences().entries.filter(entry => entry.pins.some(pin => pin.skillId === skillId
      && pin.version === version
      && (contentFingerprint === undefined || pin.contentFingerprint === contentFingerprint)))
  }

  /** Uninstall and query lease acquisition use the same inter-process mutex. */
  acquireQueryReference(pin: KnowledgeReferencePin): () => void {
    const leases = join(this.root, 'query-references')
    const file = join(leases, `${process.pid}-${randomUUID()}.json`)
    this.withLock(() => {
      this.recoverLocked()
      const entry = this.get(pin.skillId, pin.version)
      if (entry === undefined) fail('skill_unavailable', `skill is not installed: ${pin.skillId}@${pin.version}`)
      if (entry.contentFingerprint !== pin.contentFingerprint) fail('skill_fingerprint_mismatch', 'query skill fingerprint changed')
      mkdirSync(leases, { recursive: true })
      writeFileSync(file, JSON.stringify(referencePinAt(pin, 'query reference')), { encoding: 'utf8', flag: 'wx', mode: 0o600 })
    })
    // Each query owns a unique lease. Cleanup can remove it during a registry write.
    return () => rmSync(file, { force: true })
  }

  private activeQueryReferencesLocked(): readonly KnowledgeReferencePin[] {
    const leases = join(this.root, 'query-references')
    if (!existsSync(leases)) return []
    return readdirSync(leases, { withFileTypes: true }).flatMap(file => {
      const pid = Number(/^(\d+)-[\da-f-]{36}\.json$/u.exec(file.name)?.[1])
      if (!file.isFile() || !Number.isSafeInteger(pid) || pid <= 0 || pid > 0x7fffffff) {
        fail('reference_invalid', 'invalid query reference file')
      }
      const path = join(leases, file.name)
      if (!processAlive(pid)) {
        rmSync(path, { force: true })
        return []
      }
      let source: string
      try { source = readFileSync(path, 'utf8') }
      catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []
        throw error
      }
      return [referencePinAt(JSON.parse(source), 'query reference')]
    })
  }

  private transactionFile(skillId: string, version: string): string {
    return join(this.transactionsRoot, `${skillId}@${version}.json`)
  }

  private writeTransaction(transaction: KnowledgeInstallTransaction): void {
    mkdirSync(this.transactionsRoot, { recursive: true })
    const file = this.transactionFile(transaction.entry.skillId, transaction.entry.version)
    const temporary = `${file}.${process.pid}.${Date.now()}.tmp`
    writeFileSync(temporary, `${JSON.stringify(transaction, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 })
    renameSync(temporary, file)
  }

  private removeTransaction(skillId: string, version: string): void {
    rmSync(this.transactionFile(skillId, version), { force: true })
  }

  remove(skillId: string, version: string, options: {
    references?: readonly string[] | (() => readonly string[])
    expectedContentFingerprint?: string
    acknowledgedProjectTargets?: readonly string[]
  } = {}): void {
    this.withLock(() => {
      this.recoverLocked()
      const references = typeof options.references === 'function' ? options.references() : options.references
      const acknowledged = new Set(options.acknowledgedProjectTargets)
      const internal = this.referencesFor(skillId, version)
        .filter(entry => entry.kind !== 'project' || !acknowledged.has(entry.target))
        .map(entry => `${entry.kind}:${entry.target}`)
      const queries = this.activeQueryReferencesLocked().some(pin => pin.skillId === skillId && pin.version === version)
      const blocking = [...new Set([...(references ?? []), ...internal, ...(queries ? ['query:running'] : [])])]
      if (blocking.length > 0) {
        throw new KnowledgeSkillReferencedError(blocking, queries)
      }
      const registry = this.readRegistry()
      const entry = registry.skills.find(row => row.skillId === skillId && row.version === version)
      if (entry === undefined) fail('skill_unavailable', `skill is not installed: ${skillId}@${version}`)
      if (options.expectedContentFingerprint !== undefined && entry.contentFingerprint !== options.expectedContentFingerprint) {
        fail('skill_fingerprint_mismatch', 'installed knowledge Skill fingerprint changed')
      }
      const removing: KnowledgeRemovingEntry = {
        skillId: entry.skillId,
        version: entry.version,
        contentFingerprint: entry.contentFingerprint,
        startedAt: timestamp(this.now),
      }
      this.writeRegistry({
        ...registry,
        revision: registry.revision + 1,
        skills: registry.skills.filter(row => row !== entry),
        removing: [...registry.removing.filter(row => row.skillId !== skillId || row.version !== version), removing],
      })
      try {
        rmSync(this.versionDirectory(skillId, version), { recursive: true, force: true })
      } catch (error) {
        fail('remove_failed', error instanceof Error ? error.message : String(error))
      }
      const current = this.readRegistry()
      this.writeRegistry({
        ...current,
        revision: current.revision + 1,
        removing: current.removing.filter(row => row.skillId !== skillId || row.version !== version),
      })
    })
  }

  recover(): void {
    this.withLock(() => {
      this.recoverLocked()
      this.activeQueryReferencesLocked()
    })
  }

  private recoverLocked(): void {
    let registry = this.readRegistry()
    let skills = [...registry.skills]
    let changed = false
    const removeAfterCommit: string[] = []
    if (existsSync(this.transactionsRoot)) {
      for (const name of readdirSync(this.transactionsRoot)) {
        if (!name.endsWith('.json')) continue
        const file = join(this.transactionsRoot, name)
        let transaction: KnowledgeInstallTransaction
        try {
          transaction = JSON.parse(readFileSync(file, 'utf8')) as KnowledgeInstallTransaction
        } catch {
          fail('recovery_required', `install transaction is unreadable: ${name}`)
        }
        if (transaction.format !== 'mcu-knowledge-install/0.1' || transaction.entry === undefined
          || typeof transaction.target !== 'string') {
          fail('recovery_required', `install transaction is invalid: ${name}`)
        }
        const target = resolve(transaction.target)
        const tail = relative(resolve(this.skillsRoot), target)
        if (tail.startsWith('..') || isAbsolute(tail)) fail('recovery_required', `install target is outside the store: ${name}`)
        const existing = skills.find(row => row.skillId === transaction.entry.skillId && row.version === transaction.entry.version)
        if (existsSync(target)) {
          let inspection: KnowledgeSkillInspection
          try {
            inspection = inspectDirectory(target)
          } catch (error) {
            fail('recovery_required', `install target cannot be verified: ${error instanceof Error ? error.message : String(error)}`)
          }
          if (inspection.contentFingerprint !== transaction.entry.contentFingerprint) {
            fail('recovery_required', `install target fingerprint changed: ${name}`)
          }
          if (inspection.manifestSha256 !== transaction.entry.manifestSha256) {
            fail('recovery_required', `install target manifest changed: ${name}`)
          }
          if (existing !== undefined && existing.contentFingerprint !== transaction.entry.contentFingerprint) {
            fail('recovery_required', `install target conflicts with the registry: ${name}`)
          }
          if (existing === undefined) {
            skills = [...skills, transaction.entry]
            changed = true
          }
          removeAfterCommit.push(file)
        } else {
          if (existing !== undefined) fail('recovery_required', `installed directory is missing: ${name}`)
          removeAfterCommit.push(file)
        }
      }
    }
    if (changed) {
      registry = { ...registry, revision: registry.revision + 1, skills }
      this.writeRegistry(registry)
    }
    // Registry committed: only now discard the install journal. A failed registry
    // write leaves every journal in place so recovery can retry.
    for (const file of removeAfterCommit) rmSync(file, { force: true })
    registry = this.readRegistry()
    if (registry.removing.length > 0) {
      for (const item of registry.removing) {
        rmSync(this.versionDirectory(item.skillId, item.version), { recursive: true, force: true })
      }
      this.writeRegistry({ ...registry, revision: registry.revision + 1, removing: [] })
    }
    rmSync(join(this.root, '.staging'), { recursive: true, force: true })
  }

  private versionDirectory(skillId: string, version: string): string {
    if (!KNOWLEDGE_SKILL_ID.test(skillId) || !KNOWLEDGE_VERSION.test(version)) fail('path_invalid', 'invalid skill identity')
    return join(this.skillsRoot, skillId, version)
  }

  private readRegistry(): KnowledgeRegistry {
    if (!existsSync(this.registryFile)) return emptyRegistry()
    let value: unknown
    try {
      value = JSON.parse(readFileSync(this.registryFile, 'utf8'))
    } catch (error) {
      fail('registry_invalid', error instanceof Error ? error.message : String(error))
    }
    if (!isRecord(value) || value['format'] !== KNOWLEDGE_REGISTRY_FORMAT
      || !Number.isSafeInteger(value['revision']) || (value['revision'] as number) < 0
      || !Array.isArray(value['skills']) || !Array.isArray(value['removing'])) {
      fail('registry_invalid', 'registry format is invalid')
    }
    const skills = (value['skills'] as unknown[]).map((row, index) => {
      if (!isRecord(row) || typeof row['skillId'] !== 'string' || typeof row['version'] !== 'string'
        || typeof row['contentFingerprint'] !== 'string' || !SHA.test(row['contentFingerprint'])
        || typeof row['manifestSha256'] !== 'string' || !HEX.test(row['manifestSha256'])
        || row['integrity'] !== 'protected' && row['integrity'] !== 'docs-only') {
        fail('registry_invalid', `invalid skill entry ${index}`)
      }
      return row as unknown as KnowledgeSkillEntry
    })
    const removing = (value['removing'] as unknown[]).map((row, index) => {
      if (!isRecord(row) || typeof row['skillId'] !== 'string' || typeof row['version'] !== 'string'
        || typeof row['contentFingerprint'] !== 'string' || typeof row['startedAt'] !== 'string') {
        fail('registry_invalid', `invalid removing entry ${index}`)
      }
      return row as unknown as KnowledgeRemovingEntry
    })
    return {
      format: KNOWLEDGE_REGISTRY_FORMAT,
      revision: value['revision'] as number,
      skills,
      removing,
    }
  }

  private readReferences(): KnowledgeReferenceIndex {
    if (!existsSync(this.referencesFile)) {
      return { format: KNOWLEDGE_REFERENCES_FORMAT, revision: 0, entries: [] }
    }
    let value: unknown
    try {
      value = JSON.parse(readFileSync(this.referencesFile, 'utf8'))
    } catch (error) {
      fail('references_invalid', error instanceof Error ? error.message : String(error))
    }
    if (!isRecord(value) || value['format'] !== KNOWLEDGE_REFERENCES_FORMAT
      || !Number.isSafeInteger(value['revision']) || (value['revision'] as number) < 0
      || !Array.isArray(value['entries'])) {
      fail('references_invalid', 'references format is invalid')
    }
    const targets = new Set<string>()
    const entries = (value['entries'] as unknown[]).map((row, index) => {
      if (!isRecord(row) || typeof row['opId'] !== 'string' || row['opId'] === ''
        || row['status'] !== 'pending' && row['status'] !== 'confirmed'
        || row['kind'] !== 'project' && row['kind'] !== 'session'
        || typeof row['target'] !== 'string' || row['target'] === ''
        || typeof row['updatedAt'] !== 'string' || row['updatedAt'] === ''
        || !Array.isArray(row['pins'])) {
        fail('references_invalid', `invalid reference entry ${index}`)
      }
      const key = `${row['kind']}\u0000${resolve(row['target'])}`
      if (targets.has(key)) fail('references_invalid', `duplicate reference target ${index}`)
      targets.add(key)
      const pins = (row['pins'] as unknown[]).map((pin, pinIndex) => referencePinAt(pin, `entries[${index}].pins[${pinIndex}]`))
      if (pins.length === 0) fail('references_invalid', `reference entry ${index} has no pins`)
      return {
        opId: row['opId'],
        status: row['status'],
        kind: row['kind'],
        target: resolve(row['target']),
        pins,
        updatedAt: row['updatedAt'],
      } as KnowledgeReference
    })
    return { format: KNOWLEDGE_REFERENCES_FORMAT, revision: value['revision'] as number, entries }
  }

  private writeReferences(index: KnowledgeReferenceIndex): void {
    this.beforeRegistryWrite?.()
    mkdirSync(this.root, { recursive: true })
    const temporary = `${this.referencesFile}.${process.pid}.${Date.now()}.tmp`
    writeFileSync(temporary, `${JSON.stringify(index, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 })
    renameSync(temporary, this.referencesFile)
  }

  private writeRegistry(registry: KnowledgeRegistry): void {
    this.beforeRegistryWrite?.()
    mkdirSync(this.root, { recursive: true })
    const temporary = `${this.registryFile}.${process.pid}.${Date.now()}.tmp`
    writeFileSync(temporary, `${JSON.stringify(registry, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 })
    renameSync(temporary, this.registryFile)
  }

  private withLock<T>(action: () => T): T {
    mkdirSync(this.root, { recursive: true })
    const deadline = Date.now() + this.lockWaitMs
    const release = this.acquireDirectoryLock(deadline)
    try {
      // Older builds still use the regular lock file. Acquire it while holding
      // the directory lock so current writers cannot race while reclaiming it.
      const releaseLegacy = this.acquireLegacyLock(deadline)
      try {
        return action()
      } finally {
        releaseLegacy()
      }
    } finally {
      release()
    }
  }

  private acquireDirectoryLock(deadline: number): () => void {
    const directory = `${this.lockFile}.d`
    const owner = `${process.pid}-${randomUUID()}`
    const staging = mkdtempSync(`${directory}-`)
    const removeEmptyLock = () => {
      try { rmdirSync(directory) }
      catch (error) {
        const code = (error as NodeJS.ErrnoException).code
        if (code !== 'ENOENT' && code !== 'ENOTEMPTY' && code !== 'EEXIST' && code !== 'EBUSY'
          && code !== 'EPERM' && code !== 'EACCES') throw error
      }
    }
    try {
      writeFileSync(join(staging, owner), '', { flag: 'wx', mode: 0o600 })
      for (;;) {
        try {
          // Publish a non-empty directory in one rename. An active owner
          // cannot be replaced by another contender.
          renameSync(staging, directory)
          return () => {
            rmSync(join(directory, owner), { force: true })
            removeEmptyLock()
          }
        } catch (error) {
          const code = (error as NodeJS.ErrnoException).code
          if (code !== 'EEXIST' && code !== 'ENOTEMPTY' && code !== 'EPERM' && code !== 'EACCES' && code !== 'EBUSY') throw error
        }
        const contents = lstatSync(directory, { throwIfNoEntry: false })
        if (contents !== undefined) {
          if (!contents.isDirectory()) fail('store_busy', 'knowledge lock is not a directory')
          let markers: string[]
          try { markers = readdirSync(directory) }
          catch (error) {
            if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
            markers = []
          }
          for (const marker of markers) {
            const pid = Number(/^(\d+)-[\da-f-]{36}$/u.exec(marker)?.[1])
            if (Number.isSafeInteger(pid) && pid > 0 && pid <= 0x7fffffff && !processAlive(pid)) {
              rmSync(join(directory, marker), { force: true })
            }
          }
          // Removing an empty directory cannot unlink a newer owner's marker.
          removeEmptyLock()
        }
        if (Date.now() >= deadline) fail('store_busy', 'another knowledge store operation is in progress')
        sleepSync(25)
      }
    } finally {
      try {
        rmSync(join(staging, owner), { force: true })
        rmdirSync(staging)
      } catch { /* A staging name is private to this attempt and never grants ownership. */ }
    }
  }

  private acquireLegacyLock(deadline: number): () => void {
    for (;;) {
      try {
        const fd = openSync(this.lockFile, 'wx')
        try {
          writeSync(fd, JSON.stringify({ pid: process.pid, at: Date.now() }))
        } finally {
          closeSync(fd)
        }
        break
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EEXIST') {
          fail('store_busy', `cannot create the knowledge registry lock: ${(error as Error).message}`)
        }
        if (this.reclaimLegacyLock()) continue
        if (Date.now() >= deadline) {
          fail('store_busy', 'another knowledge store operation is in progress')
        }
        sleepSync(25)
      }
    }
    return () => {
      try {
        const raw = readFileSync(this.lockFile, 'utf8')
        const info = JSON.parse(raw) as { pid?: number }
        if (info.pid === process.pid) unlinkSync(this.lockFile)
      } catch {
        // Already released or replaced by another writer.
      }
    }
  }

  private reclaimLegacyLock(): boolean {
    let raw: string
    try {
      raw = readFileSync(this.lockFile, 'utf8')
    } catch {
      return false
    }
    let pid: number | undefined
    try {
      const info = JSON.parse(raw) as { pid?: unknown }
      if (typeof info.pid === 'number' && Number.isSafeInteger(info.pid) && info.pid > 0) pid = info.pid
    } catch {
      // Half-written lock: use age-based reclaim below.
    }
    if (pid !== undefined) {
      if (pid === process.pid || processAlive(pid)) return false
      try {
        if (readFileSync(this.lockFile, 'utf8') === raw) unlinkSync(this.lockFile)
        return true
      } catch {
        return false
      }
    }
    try {
      if (Date.now() - statSync(this.lockFile).mtimeMs <= this.lockStaleMs) return false
      unlinkSync(this.lockFile)
      return true
    } catch {
      return false
    }
  }
}
