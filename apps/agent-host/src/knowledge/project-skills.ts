/**
 * 项目知识库 Skill 的 manifest 解析与只读全树校验。
 *
 * 安装、工程锁和授权由 `skill-store.ts`、`project-lock.ts` 与桌面主进程负责；
 * 本模块只提供可复用的清单类型、内容指纹和 `verifyProjectSkill`。
 */
import { createHash } from 'node:crypto'
import {
  existsSync,
  lstatSync,
  readFileSync,
  readdirSync,
} from 'node:fs'
import { isAbsolute, join, relative } from 'node:path'

export const PROJECT_SKILL_FORMAT = 'mcustudio-knowledge-skill/0.1'
export const PROJECT_SKILL_ID = /^kb-(?:mcu|motor|display|sensor|power|rf|board|protocol)-[a-z0-9-]+$/u
export const PROJECT_SKILL_VERSION = /^[0-9][0-9A-Za-z._+-]{0,63}$/u
const HEX = /^[a-f0-9]{64}$/u
const SHA = /^sha256:[a-f0-9]{64}$/u
const MAX_ENTRIES = 10_000
const MAX_FILE_BYTES = 256 * 1024 * 1024
const MAX_TOTAL_BYTES = 512 * 1024 * 1024
const COVERAGE_PATH = 'references/knowledge/coverage.json'

export interface ProjectSkillFile {
  readonly path: string
  readonly sha256: string
  readonly bytes: number
}

export interface ProjectSkillQueryBinding {
  readonly format: 'vendor-query-binding/1'
  readonly request: readonly string[]
  readonly response: readonly string[]
}

export interface ProjectSkillGenerator {
  readonly runtime: 'node'
  readonly entry: string
  readonly protocol: 'project-generate/1'
  readonly engineVersion: string
  readonly entrySha256: string
  readonly profiles: readonly string[]
  readonly data: string
  readonly dataSource?: 'knowledge'
}

export interface ProjectSkillManifest {
  readonly format: typeof PROJECT_SKILL_FORMAT
  readonly skill_id: string
  readonly package_id: string
  readonly version: string
  readonly title: string
  readonly domain: string
  readonly vendor: string
  readonly subject: string
  readonly target: Record<string, unknown>
  readonly entry: 'SKILL.md'
  readonly query?: {
    readonly runtime: 'node'
    readonly entry: string
    readonly protocol: string
    readonly binding?: ProjectSkillQueryBinding
  }
  readonly generator?: ProjectSkillGenerator
  readonly capabilities: readonly string[]
  readonly license?: string
  readonly distribution?: 'local_only' | 'distributable'
  readonly sources?: readonly Record<string, unknown>[]
  readonly files: readonly ProjectSkillFile[]
  readonly content_fingerprint: string
}

export interface ProjectSkillCoverage {
  readonly items: readonly {
    readonly ipType: string
    readonly status: string
    readonly parts: readonly string[]
    readonly scope: string
    readonly gaps: readonly string[]
  }[]
  readonly gaps: readonly string[]
}

interface ReadProjectSkillManifest {
  readonly manifest: ProjectSkillManifest
  readonly manifestSha256: string
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`
  if (isRecord(value)) {
    return `{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${canonical(value[key])}`).join(',')}}`
  }
  return JSON.stringify(value)
}

/** 与打包脚本一致的规范化摘要：排序键、紧凑 JSON、UTF-8。 */
export function projectSkillDigest(value: unknown): string {
  return `sha256:${createHash('sha256').update(canonical(value), 'utf8').digest('hex')}`
}

function sha256(bytes: Buffer): string {
  return createHash('sha256').update(bytes).digest('hex')
}

function fail(message: string): never {
  throw new Error(`project skill: ${message}`)
}

export function isProjectSkillRelativePath(path: string): boolean {
  if (path === '' || path.length > 1024 || /[<>:"|?*\\]/u.test(path) || path.startsWith('/')) return false
  // oxlint-disable-next-line no-control-regex -- File paths must not contain terminal control characters.
  if (/[\u0000-\u001f\u007f]/u.test(path)) return false
  return path.split('/').every(part => part !== '' && !/[ .]$/u.test(part)
    && !/^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/iu.test(part))
}

function readJson(bytes: Buffer, label: string): unknown {
  try {
    return JSON.parse(bytes.toString('utf8'))
  } catch (error) {
    fail(`${label} is not valid JSON: ${error instanceof Error ? error.message : String(error)}`)
  }
}

function isText(value: unknown): value is string {
  return typeof value === 'string' && value.trim() !== ''
}

function isTextList(value: unknown): value is string[] {
  return Array.isArray(value) && value.every(isText)
}

export function readProjectSkillManifest(directory: string): ReadProjectSkillManifest {
  if (!isAbsolute(directory)) fail('source directory must be absolute')
  const root = lstatSync(directory)
  if (!root.isDirectory() || root.isSymbolicLink()) fail('source directory must be a regular directory')
  const file = join(directory, 'manifest.json')
  if (!existsSync(file)) fail(`missing manifest.json: ${directory}`)
  const info = lstatSync(file)
  if (!info.isFile() || info.isSymbolicLink() || info.size > MAX_FILE_BYTES) fail('invalid manifest.json file')
  const bytes = readFileSync(file)
  const value = readJson(bytes, 'manifest.json')
  if (!isRecord(value)) fail('manifest must be an object')
  if (value['format'] !== PROJECT_SKILL_FORMAT) fail(`format must be ${PROJECT_SKILL_FORMAT}`)
  const skillId = value['skill_id']
  const version = value['version']
  if (typeof skillId !== 'string' || !PROJECT_SKILL_ID.test(skillId)) fail('invalid skill_id')
  if (typeof version !== 'string' || !PROJECT_SKILL_VERSION.test(version)) fail('invalid version')
  for (const field of ['package_id', 'title', 'domain', 'vendor', 'subject'] as const) {
    if (!isText(value[field])) fail(`missing ${field}`)
  }
  if (!isRecord(value['target'])) fail('missing target')
  if (value['entry'] !== 'SKILL.md') fail('entry must be SKILL.md')
  const capabilities = value['capabilities']
  if (!isTextList(capabilities)) fail('capabilities must be a string array')
  if (!Array.isArray(value['files']) || value['files'].length === 0 || value['files'].length >= MAX_ENTRIES) {
    fail('files entry count is out of bounds')
  }
  const files: ProjectSkillFile[] = []
  const seen = new Set<string>()
  let totalBytes = bytes.length
  for (const row of value['files']) {
    if (!isRecord(row) || typeof row['path'] !== 'string' || typeof row['sha256'] !== 'string'
      || typeof row['bytes'] !== 'number' || !Number.isSafeInteger(row['bytes']) || row['bytes'] < 0 || row['bytes'] > MAX_FILE_BYTES) {
      fail('invalid files[] entry')
    }
    const key = row['path'].toLowerCase()
    if (!isProjectSkillRelativePath(row['path']) || key === 'manifest.json' || seen.has(key)) fail('invalid or duplicate file path')
    if (!HEX.test(row['sha256'])) fail(`invalid file digest: ${row['path']}`)
    seen.add(key)
    totalBytes += row['bytes']
    if (totalBytes > MAX_TOTAL_BYTES) fail('total file size exceeds limit')
    files.push({ path: row['path'], sha256: row['sha256'], bytes: row['bytes'] })
  }
  if (!files.some(file => file.path === 'SKILL.md')) fail('SKILL.md must be declared in files[]')
  if (value['query'] !== undefined && !isRecord(value['query'])) fail('query must be an object')
  let generator: ProjectSkillGenerator | undefined
  if (value['generator'] !== undefined) {
    const row = value['generator']
    if (!isRecord(row)) fail('generator must be an object')
    if (row['runtime'] !== 'node') fail('generator.runtime must be node')
    if (!isText(row['entry']) || !isProjectSkillRelativePath(row['entry'])) fail('generator.entry is invalid')
    if (row['protocol'] !== 'project-generate/1') fail('generator.protocol is invalid')
    if (!isText(row['engineVersion'])) fail('generator.engineVersion is missing')
    if (typeof row['entrySha256'] !== 'string' || !SHA.test(row['entrySha256'])) fail('generator.entrySha256 is invalid')
    if (!isTextList(row['profiles']) || row['profiles'].length === 0) fail('generator.profiles is invalid')
    if (!isText(row['data']) || !isProjectSkillRelativePath(row['data'])) fail('generator.data is invalid')
    if (!files.some(file => file.path === row['entry'])) fail('generator.entry must be declared in files[]')
    generator = {
      runtime: 'node',
      entry: row['entry'],
      protocol: 'project-generate/1',
      engineVersion: row['engineVersion'],
      entrySha256: row['entrySha256'],
      profiles: [...row['profiles']],
      data: row['data'],
    }
  }
  const sources = value['sources']
  if (sources !== undefined && (!Array.isArray(sources) || !sources.every(isRecord))) fail('sources must be an object array')
  if (typeof value['content_fingerprint'] !== 'string' || !SHA.test(value['content_fingerprint'])) {
    fail('invalid content_fingerprint')
  }
  const { content_fingerprint: declared, ...payload } = value
  if (projectSkillDigest(payload) !== declared) fail('content_fingerprint does not match manifest content')
  const query = isRecord(value['query']) ? value['query'] as NonNullable<ProjectSkillManifest['query']> : undefined
  const manifest: ProjectSkillManifest = {
    format: PROJECT_SKILL_FORMAT,
    skill_id: skillId,
    package_id: value['package_id'] as string,
    version,
    title: value['title'] as string,
    domain: value['domain'] as string,
    vendor: value['vendor'] as string,
    subject: value['subject'] as string,
    target: value['target'],
    entry: 'SKILL.md',
    ...(query === undefined ? {} : { query }),
    ...(generator === undefined ? {} : { generator }),
    capabilities,
    ...(typeof value['license'] === 'string' ? { license: value['license'] } : {}),
    ...(value['distribution'] === 'local_only' || value['distribution'] === 'distributable'
      ? { distribution: value['distribution'] } : {}),
    ...(sources === undefined ? {} : { sources }),
    files: files.sort((left, right) => left.path < right.path ? -1 : left.path > right.path ? 1 : 0),
    content_fingerprint: declared,
  }
  return { manifest, manifestSha256: sha256(bytes) }
}

function readSkillName(text: string): string | undefined {
  const match = /^---\r?\n([\s\S]*?)\r?\n---/u.exec(text)
  const body = match?.[1]
  if (body === undefined) return undefined
  return body.split(/\r?\n/u).find(line => line.trimStart().startsWith('name:'))
    ?.replace(/^\s*name:\s*/u, '').trim()
}

function readCoverage(bytes: Buffer): ProjectSkillCoverage {
  const value = readJson(bytes, COVERAGE_PATH)
  if (!isRecord(value) || value['format'] !== 'mcu-coverage-sample/1' || !Array.isArray(value['items']) || !isTextList(value['gaps'])) {
    fail('coverage.json must declare the coverage format, items and gaps')
  }
  const items = value['items'].map(item => {
    if (!isRecord(item) || !isText(item['ipType']) || !isText(item['status']) || !isTextList(item['parts'])
      || !isText(item['scope']) || !isTextList(item['gaps'])) fail('coverage.json contains an invalid item')
    return { ipType: item['ipType'], status: item['status'], parts: item['parts'], scope: item['scope'], gaps: item['gaps'] }
  })
  return { items, gaps: value['gaps'] }
}

function verifyTree(directory: string, manifest: ProjectSkillManifest): ProjectSkillCoverage | undefined {
  const declared = new Map(manifest.files.map(file => [file.path, file]))
  let count = 0
  let coverage: ProjectSkillCoverage | undefined
  const visit = (current: string): void => {
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      count += 1
      if (count > MAX_ENTRIES) fail('directory entry count exceeds limit')
      const full = join(current, entry.name)
      const info = lstatSync(full)
      if (info.isSymbolicLink()) fail(`linked file is not allowed: ${full}`)
      if (info.isDirectory()) {
        visit(full)
        continue
      }
      if (!info.isFile()) fail(`regular file required: ${full}`)
      const path = relative(directory, full).replace(/\\/g, '/')
      if (path === 'manifest.json') continue
      const expected = declared.get(path)
      if (expected === undefined) fail(`undeclared file: ${path}`)
      if (info.size !== expected.bytes) fail(`size mismatch: ${path}`)
      const bytes = readFileSync(full)
      if (bytes.length !== expected.bytes || sha256(bytes) !== expected.sha256) fail(`digest mismatch: ${path}`)
      if (path === 'SKILL.md' && readSkillName(bytes.toString('utf8')) !== manifest.skill_id) fail('SKILL.md name does not match skill_id')
      if (path === COVERAGE_PATH) coverage = readCoverage(bytes)
      declared.delete(path)
    }
  }
  visit(directory)
  if (declared.size > 0) fail(`missing declared file: ${[...declared.keys()][0]}`)
  return coverage
}

export function inspectProjectSkill(directory: string): ReadProjectSkillManifest & { readonly coverage?: ProjectSkillCoverage } {
  const checked = readProjectSkillManifest(directory)
  const coverage = verifyTree(directory, checked.manifest)
  return coverage === undefined ? checked : { ...checked, coverage }
}

/** 只读校验一个已安装目录；供安装回执和诊断复用。 */
export function verifyProjectSkill(directory: string): ProjectSkillManifest {
  return inspectProjectSkill(directory).manifest
}
