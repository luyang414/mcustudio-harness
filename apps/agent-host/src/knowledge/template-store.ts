/**
 * 用户级工程模板库。
 *
 * 模板与知识包分开存放：模板包含生成器、profile、骨架和 Skill，知识包提供 SDK
 * 与器件资料。模板安装前逐文件核对清单、内容指纹和生成器入口；模板只在审查
 * 记录匹配后执行。
 */
import { createHash } from 'node:crypto'
import {
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
} from 'node:fs'
import { dirname, isAbsolute, join, relative, resolve } from 'node:path'
import {
  isProjectSkillRelativePath,
  projectSkillDigest,
  type ProjectSkillGenerator,
  type ProjectSkillManifest,
} from './project-skills.js'
import { generatorEntry, type ProjectGeneratorManifest } from './project-generator.js'

export const TEMPLATE_FORMAT = 'template-manifest/1'
export const TEMPLATE_ID = /^[a-z0-9][a-z0-9._-]{0,63}$/iu
export const TEMPLATE_VERSION = /^[0-9][0-9A-Za-z._+-]{0,63}$/u
const SHA = /^sha256:[a-f0-9]{64}$/u
const HEX = /^[a-f0-9]{64}$/u
const MANIFEST_FILES = ['template.json', 'manifest.json'] as const
const TOOLCHAINS = new Set(['MDK-ARM', 'IAR', 'EIDE', 'Makefile', 'CMake'])
const LIBRARIES = new Set(['HAL', 'LL', 'STD'])
const TEMPLATE_KINDS = new Set(['starter', 'reference'])
const MAX_ENTRIES = 10_000
const MAX_FILE_BYTES = 256 * 1024 * 1024
const MAX_TOTAL_BYTES = 512 * 1024 * 1024

export interface TemplateFile {
  readonly path: string
  readonly sha256: string
  readonly bytes: number
}

export interface TemplateSupport {
  readonly series: string
  readonly part: string
  readonly packageName: string
  readonly library: 'HAL' | 'LL' | 'STD'
  readonly toolchain: 'MDK-ARM' | 'IAR' | 'EIDE' | 'Makefile' | 'CMake'
  readonly sdkVersion: string
  readonly devicePack?: string
}

export interface TemplateSkillEntry {
  readonly entry: 'SKILL.md'
  readonly references: readonly string[]
  readonly name?: string
}

export interface TemplateManifest {
  readonly format: typeof TEMPLATE_FORMAT
  readonly templateId: string
  readonly version: string
  readonly vendor: string
  readonly title?: string
  readonly templateKind: 'starter' | 'reference'
  readonly supports: readonly TemplateSupport[]
  readonly skill: TemplateSkillEntry
  readonly generator: ProjectSkillGenerator
  readonly files: readonly TemplateFile[]
  readonly contentFingerprint: string
  readonly license?: string
  readonly distribution?: 'local_only' | 'distributable'
}

export interface InstalledTemplate {
  readonly templateId: string
  readonly version: string
  readonly contentFingerprint: string
  readonly directory: string
  readonly manifest: TemplateManifest
  readonly manifestFile: string
  readonly manifestSha256: string
  readonly generatorManifest: ProjectGeneratorManifest
  readonly entry: { readonly path: string; readonly sha256: string }
  readonly skillName: string
  readonly reused?: boolean
}

export class TemplateStoreError extends Error {
  constructor(readonly code: string, message: string) {
    super(message)
    this.name = 'TemplateStoreError'
  }
}

function fail(code: string, message: string): never {
  throw new TemplateStoreError(code, message)
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function text(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() !== '' ? value : undefined
}

function sha256(bytes: Buffer): string {
  return createHash('sha256').update(bytes).digest('hex')
}

function readJson(file: string): unknown {
  try {
    return JSON.parse(readFileSync(file, 'utf8')) as unknown
  } catch (error) {
    fail('template_invalid', `${file} is not valid JSON: ${error instanceof Error ? error.message : String(error)}`)
  }
}

function manifestFile(directory: string): string {
  for (const name of MANIFEST_FILES) {
    const file = join(directory, name)
    if (!existsSync(file)) continue
    const info = lstatSync(file)
    if (!info.isFile() || info.isSymbolicLink()) fail('template_invalid', `template manifest must be a regular file: ${name}`)
    return name
  }
  fail('template_invalid', `template manifest is missing: ${directory}`)
}

function skillNameOf(textValue: string): string | undefined {
  const match = /^---\r?\n([\s\S]*?)\r?\n---/u.exec(textValue)
  if (match === null) return undefined
  for (const line of match[1]!.split(/\r?\n/u)) {
    const found = /^name:\s*(.+?)\s*$/u.exec(line)
    if (found !== null) return found[1]!.replace(/^(['"])(.*)\1$/u, '$2').trim()
  }
  return undefined
}

function supportAt(value: unknown, index: number): TemplateSupport {
  if (!isRecord(value)) fail('template_invalid', `supports[${index}] is invalid`)
  const series = text(value['series'])
  const part = text(value['part'])
  const packageName = text(value['packageName'])
  const library = value['library']
  const toolchain = value['toolchain']
  const sdkVersion = text(value['sdkVersion'])
  const devicePack = value['devicePack'] === undefined ? undefined : text(value['devicePack'])
  if (series === undefined || part === undefined || packageName === undefined || sdkVersion === undefined
    || typeof library !== 'string' || !LIBRARIES.has(library) || typeof toolchain !== 'string' || !TOOLCHAINS.has(toolchain)
    || (value['devicePack'] !== undefined && devicePack === undefined)) {
    fail('template_invalid', `supports[${index}] is invalid`)
  }
  return {
    series,
    part,
    packageName,
    library: library as TemplateSupport['library'],
    toolchain: toolchain as TemplateSupport['toolchain'],
    sdkVersion,
    ...(devicePack === undefined ? {} : { devicePack }),
  }
}

function fileAt(value: unknown, index: number): TemplateFile {
  if (!isRecord(value)) fail('template_invalid', `files[${index}] is invalid`)
  const path = text(value['path'])
  const digest = value['sha256']
  const bytes = value['bytes']
  if (path === undefined || !isProjectSkillRelativePath(path) || typeof digest !== 'string' || !HEX.test(digest)
    || typeof bytes !== 'number' || !Number.isSafeInteger(bytes) || bytes < 0 || bytes > MAX_FILE_BYTES) {
    fail('template_invalid', `files[${index}] is invalid`)
  }
  return { path, sha256: digest, bytes }
}

function generatorAt(value: unknown): ProjectSkillGenerator {
  if (!isRecord(value)) fail('template_invalid', 'generator is invalid')
  if (value['runtime'] !== 'node' || value['protocol'] !== 'project-generate/1') {
    fail('template_invalid', 'generator must use node and project-generate/1')
  }
  const entry = text(value['entry'])
  const engineVersion = text(value['engineVersion'])
  const entrySha256 = value['entrySha256']
  const profiles = value['profiles']
  const data = text(value['data'])
  const dataSource = value['dataSource']
  if (entry === undefined || !isProjectSkillRelativePath(entry) || engineVersion === undefined
    || typeof entrySha256 !== 'string' || !SHA.test(entrySha256) || !Array.isArray(profiles) || profiles.length === 0
    || !profiles.every(profile => typeof profile === 'string' && /^[A-Za-z0-9_-]+$/u.test(profile))
    || data === undefined || !isProjectSkillRelativePath(data)
    || (dataSource !== undefined && dataSource !== 'knowledge')) {
    fail('template_invalid', 'generator is invalid')
  }
  return {
    runtime: 'node',
    entry,
    protocol: 'project-generate/1',
    engineVersion,
    entrySha256,
    profiles: [...profiles],
    data,
    ...(dataSource === undefined ? {} : { dataSource }),
  }
}

function rawTemplateManifest(directory: string): { readonly name: string; readonly value: Record<string, unknown> } {
  const name = manifestFile(directory)
  const value = readJson(join(directory, name))
  if (!isRecord(value)) fail('template_invalid', 'template manifest must be an object')
  if (value['format'] !== TEMPLATE_FORMAT) fail('template_invalid', `template manifest format must be ${TEMPLATE_FORMAT}`)
  return { name, value }
}

function parseTemplateManifest(directory: string): { readonly name: string; readonly manifest: TemplateManifest } {
  const { name, value } = rawTemplateManifest(directory)
  const templateId = text(value['templateId'])
  const version = text(value['version'])
  const vendor = text(value['vendor'])
  const title = value['title'] === undefined ? undefined : text(value['title'])
  const templateKind = value['templateKind']
  const license = value['license'] === undefined ? undefined : text(value['license'])
  const distribution = value['distribution']
  if (templateId === undefined || !TEMPLATE_ID.test(templateId) || version === undefined || !TEMPLATE_VERSION.test(version)
    || vendor === undefined || typeof templateKind !== 'string' || !TEMPLATE_KINDS.has(templateKind)
    || (value['title'] !== undefined && title === undefined)
    || (value['license'] !== undefined && license === undefined)
    || (distribution !== undefined && distribution !== 'local_only' && distribution !== 'distributable')) {
    fail('template_invalid', 'template identity or classification is invalid')
  }
  if (!Array.isArray(value['supports']) || value['supports'].length === 0) fail('template_invalid', 'supports is empty')
  const supports = value['supports'].map(supportAt).filter((support, index, rows) =>
    rows.findIndex(row => row.series === support.series && row.part === support.part && row.packageName === support.packageName
      && row.library === support.library && row.toolchain === support.toolchain && row.sdkVersion === support.sdkVersion) === index)
  const skill = value['skill']
  if (!isRecord(skill) || skill['entry'] !== 'SKILL.md' || !Array.isArray(skill['references'])
    || !skill['references'].every(reference => typeof reference === 'string' && isProjectSkillRelativePath(reference))
    || new Set(skill['references']).size !== skill['references'].length
    || (skill['name'] !== undefined && text(skill['name']) === undefined)) {
    fail('template_invalid', 'skill entry is invalid')
  }
  const skillName = skill['name'] === undefined ? undefined : text(skill['name'])
  const skillReferences = [...skill['references']] as string[]
  const generator = generatorAt(value['generator'])
  if (!Array.isArray(value['files']) || value['files'].length === 0) fail('template_invalid', 'files is empty')
  const files = value['files'].map(fileAt)
  const paths = new Set<string>()
  let total = 0
  for (const file of files) {
    const key = file.path.toLowerCase()
    if (paths.has(key)) fail('template_invalid', `duplicate file path: ${file.path}`)
    paths.add(key)
    total += file.bytes
    if (total > MAX_TOTAL_BYTES) fail('template_invalid', 'template file total exceeds limit')
  }
  if (!paths.has('skill.md')) fail('template_invalid', 'SKILL.md must be declared in files')
  if (!paths.has(generator.entry.toLowerCase())) fail('template_invalid', 'generator entry must be declared in files')
  for (const reference of skill['references']) {
    if (!paths.has(reference.toLowerCase())) fail('template_invalid', `skill reference is not declared: ${reference}`)
  }
  if (value['files'].length > MAX_ENTRIES) fail('template_invalid', 'template file count exceeds limit')
  const contentFingerprint = value['contentFingerprint']
  if (typeof contentFingerprint !== 'string' || !SHA.test(contentFingerprint)) fail('template_invalid', 'contentFingerprint is invalid')
  const { contentFingerprint: _declared, ...payload } = value
  if (projectSkillDigest(payload) !== contentFingerprint) fail('template_invalid', 'contentFingerprint does not match manifest content')
  return {
    name,
    manifest: {
      format: TEMPLATE_FORMAT,
      templateId,
      version,
      vendor,
      ...(title === undefined ? {} : { title }),
      templateKind: templateKind as TemplateManifest['templateKind'],
      supports,
      skill: {
        entry: 'SKILL.md',
        references: skillReferences,
        ...(skillName === undefined ? {} : { name: skillName }),
      },
      generator,
      files,
      contentFingerprint,
      ...(license === undefined ? {} : { license }),
      ...(distribution === undefined ? {} : { distribution }),
    },
  }
}

function verifyTemplateTree(directory: string, manifest: TemplateManifest, manifestName: string): string {
  const declared = new Map(manifest.files.map(file => [file.path, file]))
  let count = 0
  let skillName: string | undefined
  const visit = (current: string): void => {
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      count += 1
      if (count > MAX_ENTRIES) fail('template_invalid', 'template entry count exceeds limit')
      const full = join(current, entry.name)
      const info = lstatSync(full)
      if (info.isSymbolicLink()) fail('template_invalid', `linked file is not allowed: ${relative(directory, full)}`)
      if (info.isDirectory()) {
        visit(full)
        continue
      }
      if (!info.isFile()) fail('template_invalid', `regular file required: ${relative(directory, full)}`)
      const path = relative(directory, full).replace(/\\/g, '/')
      if (path === manifestName) continue
      const expected = declared.get(path)
      if (expected === undefined) fail('template_invalid', `undeclared file: ${path}`)
      if (info.size !== expected.bytes) fail('template_invalid', `size mismatch: ${path}`)
      const bytes = readFileSync(full)
      if (sha256(bytes) !== expected.sha256) fail('template_invalid', `digest mismatch: ${path}`)
      if (path === 'SKILL.md') skillName = skillNameOf(bytes.toString('utf8'))
      declared.delete(path)
    }
  }
  visit(directory)
  if (declared.size > 0) fail('template_invalid', `missing declared file: ${[...declared.keys()][0]}`)
  if (skillName === undefined) fail('template_invalid', 'SKILL.md has no name')
  if (manifest.skill.name !== undefined && manifest.skill.name !== skillName) {
    fail('template_invalid', 'SKILL.md name does not match manifest skill.name')
  }
  return skillName
}

export function toGeneratorManifest(manifest: TemplateManifest): ProjectGeneratorManifest {
  return { generator: manifest.generator, content_fingerprint: manifest.contentFingerprint }
}

export function inspectTemplate(directory: string): InstalledTemplate {
  if (!isAbsolute(directory)) fail('template_invalid', 'template directory must be absolute')
  const root = resolve(directory)
  const info = lstatSync(root)
  if (!info.isDirectory() || info.isSymbolicLink()) fail('template_invalid', 'template directory must be a regular directory')
  const { name, manifest } = parseTemplateManifest(root)
  const skillName = verifyTemplateTree(root, manifest, name)
  const generatorManifest = toGeneratorManifest(manifest)
  const entry = generatorEntry(root, generatorManifest)
  const manifestBytes = readFileSync(join(root, name))
  return {
    templateId: manifest.templateId,
    version: manifest.version,
    contentFingerprint: manifest.contentFingerprint,
    directory: root,
    manifest,
    manifestFile: name,
    manifestSha256: sha256(manifestBytes),
    generatorManifest,
    entry,
    skillName,
  }
}

export function readTemplateSkillText(
  directory: string,
  manifest: TemplateManifest,
  path: string,
): { readonly text: string; readonly version: string } {
  if (path !== 'SKILL.md' && !manifest.skill.references.includes(path)) {
    fail('template_path_denied', `Skill path is not declared: ${path}`)
  }
  const file = manifest.files.find(item => item.path === path)
  if (file === undefined) fail('template_path_denied', `Skill path is not declared: ${path}`)
  const full = resolve(directory, ...path.split('/'))
  const rel = relative(resolve(directory), full)
  if (rel.startsWith('..') || isAbsolute(rel)) fail('template_path_denied', `Skill path escapes template: ${path}`)
  const info = lstatSync(full)
  if (!info.isFile() || info.isSymbolicLink() || info.size !== file.bytes) fail('template_tampered', `Skill file changed: ${path}`)
  const root = realpathSync(directory)
  const canonical = realpathSync(full)
  if (relative(directory, root) !== '' || relative(root, canonical) !== rel) {
    fail('template_path_denied', `Skill path escapes template or aliases another file: ${path}`)
  }
  const bytes = readFileSync(canonical)
  if (sha256(bytes) !== file.sha256) fail('template_tampered', `Skill file changed: ${path}`)
  return { text: bytes.toString('utf8'), version: manifest.contentFingerprint }
}

export function readInstalledTemplateSkill(template: InstalledTemplate, path: string) {
  const entry = template.manifest.skill.entry
  if (path !== entry) readTemplateSkillText(template.directory, template.manifest, entry)
  return {
    ...readTemplateSkillText(template.directory, template.manifest, path),
    filePath: join(template.directory, entry),
    hostSelected: true as const,
  }
}

export class TemplateStore {
  private readonly root: string

  constructor(options: { readonly root: string }) {
    this.root = resolve(options.root)
  }

  directory(templateId: string, version: string): string {
    if (!TEMPLATE_ID.test(templateId) || !TEMPLATE_VERSION.test(version)) {
      fail('template_invalid', 'invalid template id or version')
    }
    return join(this.root, templateId, version)
  }

  private canonicalStorePath(path: string): string {
    const expected = join(realpathSync(this.root), relative(this.root, path))
    if (relative(expected, realpathSync(path)) !== '' || lstatSync(path).isSymbolicLink()) {
      fail('template_invalid', 'template store entry aliases another path')
    }
    return expected
  }

  list(): readonly InstalledTemplate[] {
    if (!existsSync(this.root)) return []
    const rows: InstalledTemplate[] = []
    for (const templateEntry of readdirSync(this.root, { withFileTypes: true })) {
      if (!templateEntry.isDirectory() || templateEntry.isSymbolicLink() || !TEMPLATE_ID.test(templateEntry.name)) continue
      const templateRoot = join(this.root, templateEntry.name)
      for (const versionEntry of readdirSync(templateRoot, { withFileTypes: true })) {
        if (!versionEntry.isDirectory() || versionEntry.isSymbolicLink() || !TEMPLATE_VERSION.test(versionEntry.name)) continue
        try {
          rows.push(inspectTemplate(this.canonicalStorePath(join(templateRoot, versionEntry.name))))
        } catch { /* An invalid installed template is not offered. */ }
      }
    }
    return rows.sort((left, right) => left.templateId === right.templateId
      ? left.version.localeCompare(right.version, undefined, { numeric: true })
      : left.templateId.localeCompare(right.templateId))
  }

  get(templateId: string, version?: string): InstalledTemplate | undefined {
    if (version !== undefined) {
      const directory = this.directory(templateId, version)
      return existsSync(directory) ? inspectTemplate(this.canonicalStorePath(directory)) : undefined
    }
    const rows = this.list().filter(row => row.templateId === templateId)
    return rows.at(-1)
  }

  resolve(templateId: string, version: string, contentFingerprint: string): InstalledTemplate {
    const row = this.get(templateId, version)
    if (row === undefined) fail('template_unavailable', `template is not installed: ${templateId}@${version}`)
    if (row.contentFingerprint !== contentFingerprint) fail('template_fingerprint_mismatch', `template fingerprint mismatch: ${templateId}@${version}`)
    return inspectTemplate(row.directory)
  }

  install(sourceDirectory: string): InstalledTemplate {
    const inspected = inspectTemplate(sourceDirectory)
    const target = this.directory(inspected.templateId, inspected.version)
    if (existsSync(target)) {
      const existing = inspectTemplate(this.canonicalStorePath(target))
      if (existing.contentFingerprint !== inspected.contentFingerprint) {
        fail('template_conflict', `template version already exists with different content: ${inspected.templateId}@${inspected.version}`)
      }
      return { ...existing, reused: true }
    }
    mkdirSync(dirname(target), { recursive: true })
    const targetDirectory = join(this.canonicalStorePath(dirname(target)), inspected.version)
    const stagingRoot = join(this.root, '.staging')
    mkdirSync(stagingRoot, { recursive: true })
    const staging = mkdtempSync(join(this.canonicalStorePath(stagingRoot), 'install-'))
    try {
      for (const file of inspected.manifest.files) {
        const from = join(inspected.directory, ...file.path.split('/'))
        const to = join(staging, ...file.path.split('/'))
        mkdirSync(dirname(to), { recursive: true })
        copyFileSync(from, to)
      }
      copyFileSync(join(inspected.directory, inspected.manifestFile), join(staging, inspected.manifestFile))
      const staged = inspectTemplate(staging)
      if (staged.contentFingerprint !== inspected.contentFingerprint) fail('template_conflict', 'staged template changed')
      renameSync(staging, targetDirectory)
      return installResult(targetDirectory, staged)
    } catch (error) {
      rmSync(staging, { recursive: true, force: true })
      throw error
    }
  }

  remove(templateId: string, version: string, expectedContentFingerprint?: string): void {
    const directory = this.directory(templateId, version)
    if (!existsSync(directory)) return
    const target = realpathSync(directory)
    if (lstatSync(this.root).isSymbolicLink() || !lstatSync(directory).isDirectory()
      || target !== join(realpathSync(this.root), templateId, version)) {
      fail('template_invalid', 'template removal target is outside the template store or linked')
    }
    if (expectedContentFingerprint !== undefined && inspectTemplate(target).contentFingerprint !== expectedContentFingerprint) {
      fail('template_fingerprint_mismatch', '模板内容已变化，请刷新列表后重新确认卸载')
    }
    rmSync(target, { recursive: true, force: true })
  }

  readSkill(templateId: string, version: string, contentFingerprint: string, path: string): {
    readonly text: string
    readonly version: string
    readonly filePath: string
    readonly skillName: string
    readonly directory: string
  } {
    const installed = this.resolve(templateId, version, contentFingerprint)
    return {
      ...readTemplateSkillText(installed.directory, installed.manifest, path),
      filePath: join(installed.directory, ...path.split('/')),
      skillName: installed.skillName,
      directory: installed.directory,
    }
  }
}

function installResult(target: string, installed: InstalledTemplate): InstalledTemplate {
  return {
    ...installed,
    directory: target,
    entry: { ...installed.entry, path: join(target, installed.manifest.generator.entry) },
    reused: false,
  }
}

export type { ProjectSkillManifest }
