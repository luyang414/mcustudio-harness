/**
 * 项目级知识库 Skill 安装与授权。
 *
 * 下载的 Skill 放在 `<project>/.agent/<skill_id>/`，但项目文件不能自证可信：
 * 安装完成后由这里把 `SKILL.md` 的摘要写入工作区外的 `project-resource-grants.json`。
 * Host 后续按现有项目资源准入读取，不新增第二套信任模型。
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
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { dirname, isAbsolute, join, relative, resolve } from 'node:path'

export const PROJECT_SKILL_FORMAT = 'mcustudio-knowledge-skill/0.1'
export const PROJECT_SKILL_ID = /^kb-(?:mcu|motor|display|sensor|power|rf|board|protocol)-[a-z0-9-]+$/u
export const PROJECT_SKILL_VERSION = /^[0-9][0-9A-Za-z._+-]{0,63}$/u
const HEX = /^[a-f0-9]{64}$/u
const SHA = /^sha256:[a-f0-9]{64}$/u

export interface ProjectSkillFile {
  readonly path: string
  readonly sha256: string
  readonly bytes: number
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
  readonly query?: { readonly runtime: 'node'; readonly entry: string; readonly protocol: string }
  readonly capabilities: readonly string[]
  readonly files: readonly ProjectSkillFile[]
  readonly content_fingerprint: string
}

export interface InstallProjectSkillOptions {
  readonly workspaceRoot: string
  readonly sourceDirectory: string
  readonly preferenceDirectory: string
}

export interface InstalledProjectSkill {
  readonly skillId: string
  readonly version: string
  readonly contentFingerprint: string
  readonly directory: string
  readonly reused: boolean
}

export interface ProjectSkillCatalogEntry {
  readonly skill_id: string
  readonly version: string
  readonly domain: string
  readonly vendor: string
  readonly subject: string
  readonly source?: string
  readonly target?: Record<string, unknown>
}

export interface SyncProjectSkillsOptions {
  readonly workspaceRoot: string
  readonly preferenceDirectory: string
  readonly catalogFile: string
  readonly targets?: readonly { readonly domain: string; readonly vendor: string; readonly subject: string }[]
}

export interface SyncProjectSkillsResult {
  readonly installed: readonly InstalledProjectSkill[]
  readonly skipped: readonly string[]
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

function sha256File(path: string): string {
  return createHash('sha256').update(readFileSync(path)).digest('hex')
}

function fail(message: string): never {
  throw new Error(`project skill: ${message}`)
}

function safeRelativePath(path: string): boolean {
  if (path === '' || path.includes('\\') || path.includes(':') || path.startsWith('/')) return false
  return path.split('/').every(part => part !== '' && part !== '.' && part !== '..')
}

function readManifest(directory: string): ProjectSkillManifest {
  const file = join(directory, 'manifest.json')
  if (!existsSync(file)) fail(`missing manifest.json: ${directory}`)
  let value: unknown
  try {
    value = JSON.parse(readFileSync(file, 'utf8'))
  } catch (error) {
    fail(`manifest.json is not valid JSON: ${error instanceof Error ? error.message : String(error)}`)
  }
  if (!isRecord(value)) fail('manifest must be an object')
  if (value['format'] !== PROJECT_SKILL_FORMAT) fail(`format must be ${PROJECT_SKILL_FORMAT}`)
  const skillId = value['skill_id']
  const version = value['version']
  if (typeof skillId !== 'string' || !PROJECT_SKILL_ID.test(skillId)) fail('invalid skill_id')
  if (typeof version !== 'string' || !PROJECT_SKILL_VERSION.test(version)) fail('invalid version')
  for (const field of ['package_id', 'title', 'domain', 'vendor', 'subject'] as const) {
    if (typeof value[field] !== 'string' || value[field] === '') fail(`missing ${field}`)
  }
  if (!isRecord(value['target'])) fail('missing target')
  if (value['entry'] !== 'SKILL.md') fail('entry must be SKILL.md')
  if (!Array.isArray(value['capabilities'])) fail('capabilities must be an array')
  if (!Array.isArray(value['files']) || value['files'].length === 0) fail('files must be a non-empty array')
  const files: ProjectSkillFile[] = []
  const seen = new Set<string>()
  for (const row of value['files']) {
    if (!isRecord(row) || typeof row['path'] !== 'string' || typeof row['sha256'] !== 'string'
      || typeof row['bytes'] !== 'number' || !Number.isSafeInteger(row['bytes']) || row['bytes'] < 0) {
      fail('invalid files[] entry')
    }
    if (!safeRelativePath(row['path']) || row['path'] === 'manifest.json' || seen.has(row['path'])) fail(`invalid file path: ${row['path']}`)
    if (!HEX.test(row['sha256'])) fail(`invalid file digest: ${row['path']}`)
    seen.add(row['path'])
    files.push({ path: row['path'], sha256: row['sha256'], bytes: row['bytes'] })
  }
  if (typeof value['content_fingerprint'] !== 'string' || !SHA.test(value['content_fingerprint'])) {
    fail('invalid content_fingerprint')
  }
  const { content_fingerprint: declared, ...payload } = value
  if (projectSkillDigest(payload) !== declared) fail('content_fingerprint does not match manifest content')
  const query = isRecord(value['query']) ? value['query'] as NonNullable<ProjectSkillManifest['query']> : undefined
  return {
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
    capabilities: value['capabilities'].map(item => String(item)),
    files: files.sort((left, right) => left.path < right.path ? -1 : left.path > right.path ? 1 : 0),
    content_fingerprint: declared,
  }
}

function readSkillName(text: string): string | undefined {
  const match = /^---\r?\n([\s\S]*?)\r?\n---/u.exec(text)
  const body = match?.[1]
  if (body === undefined) return undefined
  return body.split(/\r?\n/u).find(line => line.trimStart().startsWith('name:'))
    ?.replace(/^\s*name:\s*/u, '').trim()
}

function verifyTree(directory: string, manifest: ProjectSkillManifest): void {
  const declared = new Map(manifest.files.map(file => [file.path, file]))
  const visit = (current: string): void => {
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      const full = join(current, entry.name)
      const info = lstatSync(full)
      if (info.isSymbolicLink()) fail(`linked file is not allowed: ${full}`)
      if (entry.isDirectory()) {
        visit(full)
        continue
      }
      const path = relative(directory, full).replace(/\\/g, '/')
      if (path === 'manifest.json') continue
      const expected = declared.get(path)
      if (expected === undefined) fail(`undeclared file: ${path}`)
      if (statSync(full).size !== expected.bytes) fail(`size mismatch: ${path}`)
      if (sha256File(full) !== expected.sha256) fail(`digest mismatch: ${path}`)
      declared.delete(path)
    }
  }
  visit(directory)
  if (declared.size > 0) fail(`missing declared file: ${[...declared.keys()][0]}`)
  const skillText = readFileSync(join(directory, 'SKILL.md'), 'utf8')
  if (readSkillName(skillText) !== manifest.skill_id) fail('SKILL.md name does not match skill_id')
}

function writeJsonAtomic(file: string, value: unknown): void {
  mkdirSync(join(file, '..'), { recursive: true })
  const temporary = `${file}.${process.pid}.${Date.now()}.tmp`
  writeFileSync(temporary, `${JSON.stringify(value, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 })
  renameSync(temporary, file)
}

function grantProjectSkill(workspaceRoot: string, preferenceDirectory: string, manifest: ProjectSkillManifest): void {
  const file = join(preferenceDirectory, 'project-resource-grants.json')
  let document: { version?: number; workspaces?: unknown[] } = { version: 1, workspaces: [] }
  if (existsSync(file)) {
    try {
      const parsed: unknown = JSON.parse(readFileSync(file, 'utf8'))
      if (isRecord(parsed)) document = parsed
    } catch { /* An invalid old file is replaced only by this explicit install. */ }
  }
  const root = resolve(workspaceRoot)
  const rows = Array.isArray(document.workspaces) ? document.workspaces : []
  const current = rows.find(row => isRecord(row) && row['root'] === root)
  const files = isRecord(current) && Array.isArray(current['files']) ? current['files'] : []
  const entryPath = `.agent/${manifest.skill_id}/SKILL.md`
  const nextFiles = files.filter(row => isRecord(row) && row['path'] !== entryPath)
  nextFiles.push({ path: entryPath, sha256: sha256File(join(workspaceRoot, entryPath)) })
  const nextRow = { root, files: nextFiles }
  document = {
    version: 1,
    workspaces: [...rows.filter(row => !(isRecord(row) && row['root'] === root)), nextRow],
  }
  writeJsonAtomic(file, document)
}

function recordProjectSkill(workspaceRoot: string, preferenceDirectory: string, manifest: ProjectSkillManifest, directory: string): void {
  const file = join(preferenceDirectory, 'knowledge', 'project-skills.json')
  let document: { version?: number; skills?: unknown[] } = { version: 1, skills: [] }
  if (existsSync(file)) {
    try {
      const parsed: unknown = JSON.parse(readFileSync(file, 'utf8'))
      if (isRecord(parsed)) document = parsed
    } catch { /* Explicit install replaces an invalid registry below. */ }
  }
  const root = resolve(workspaceRoot)
  const rows = Array.isArray(document.skills) ? document.skills : []
  const row = {
    workspace: root,
    skill_id: manifest.skill_id,
    version: manifest.version,
    content_fingerprint: manifest.content_fingerprint,
    manifest_sha256: sha256File(join(directory, 'manifest.json')),
    entry_sha256: sha256File(join(directory, 'SKILL.md')),
    installed_at: new Date().toISOString(),
  }
  document = {
    version: 1,
    skills: [...rows.filter(item => !(isRecord(item) && item['workspace'] === root && item['skill_id'] === manifest.skill_id)), row],
  }
  writeJsonAtomic(file, document)
}

/** 安装一个已发布的 `mcustudio-knowledge-skill/0.1` 目录到项目 `.agent/`。 */
export function installProjectSkill(options: InstallProjectSkillOptions): InstalledProjectSkill {
  const workspaceRoot = resolve(options.workspaceRoot)
  const source = resolve(options.sourceDirectory)
  const preferenceDirectory = resolve(options.preferenceDirectory)
  const manifest = readManifest(source)
  const agentRoot = join(workspaceRoot, '.agent')
  mkdirSync(agentRoot, { recursive: true })
  const target = join(agentRoot, manifest.skill_id)
  if (existsSync(target)) {
    try {
      const current = readManifest(target)
      if (current.content_fingerprint === manifest.content_fingerprint) {
        grantProjectSkill(workspaceRoot, preferenceDirectory, current)
        recordProjectSkill(workspaceRoot, preferenceDirectory, current, target)
        return { skillId: current.skill_id, version: current.version, contentFingerprint: current.content_fingerprint, directory: target, reused: true }
      }
    } catch { /* A broken directory is replaced only after the candidate verifies. */ }
    fail(`destination already exists with different content: ${target}`)
  }
  const staging = mkdtempSync(join(agentRoot, '.install-'))
  try {
    const staged = join(staging, manifest.skill_id)
    mkdirSync(staged)
    for (const file of manifest.files) {
      const from = join(source, ...file.path.split('/'))
      const to = join(staged, ...file.path.split('/'))
      mkdirSync(join(to, '..'), { recursive: true })
      copyFileSync(from, to)
    }
    copyFileSync(join(source, 'manifest.json'), join(staged, 'manifest.json'))
    verifyTree(staged, manifest)
    renameSync(staged, target)
  } finally {
    rmSync(staging, { recursive: true, force: true })
  }
  grantProjectSkill(workspaceRoot, preferenceDirectory, manifest)
  recordProjectSkill(workspaceRoot, preferenceDirectory, manifest, target)
  return { skillId: manifest.skill_id, version: manifest.version, contentFingerprint: manifest.content_fingerprint, directory: target, reused: false }
}

/** 只读校验一个已安装目录；供安装回执和诊断复用。 */
export function verifyProjectSkill(directory: string): ProjectSkillManifest {
  const manifest = readManifest(directory)
  verifyTree(directory, manifest)
  return manifest
}

interface ProjectSkillTarget {
  readonly domain: string
  readonly vendor: string
  readonly subject: string
}

function readCatalog(file: string): ProjectSkillCatalogEntry[] {
  let value: unknown
  try {
    value = JSON.parse(readFileSync(file, 'utf8'))
  } catch (error) {
    fail(`catalog is not valid JSON: ${error instanceof Error ? error.message : String(error)}`)
  }
  if (!isRecord(value) || value['format'] !== 'mcustudio-knowledge-catalog/0.1' || !Array.isArray(value['skills'])) {
    fail('catalog must declare format mcustudio-knowledge-catalog/0.1 and a skills array')
  }
  return value['skills'].flatMap((row: unknown, index: number) => {
    if (!isRecord(row) || typeof row['skill_id'] !== 'string' || typeof row['version'] !== 'string'
      || typeof row['domain'] !== 'string' || typeof row['vendor'] !== 'string' || typeof row['subject'] !== 'string') {
      fail(`invalid catalog entry ${index}`)
    }
    return [{
      skill_id: row['skill_id'],
      version: row['version'],
      domain: row['domain'],
      vendor: row['vendor'],
      subject: row['subject'],
      ...(typeof row['source'] === 'string' ? { source: row['source'] } : {}),
      ...(isRecord(row['target']) ? { target: row['target'] } : {}),
    }]
  })
}

function readProjectTargets(workspaceRoot: string): ProjectSkillTarget[] {
  const file = join(workspaceRoot, 'mcustudio.json')
  if (!existsSync(file)) return []
  try {
    const value: unknown = JSON.parse(readFileSync(file, 'utf8'))
    if (!isRecord(value)) return []
    const hardware = isRecord(value['hardware']) ? value['hardware'] : undefined
    const targets = Array.isArray(value['knowledgeTargets'])
      ? value['knowledgeTargets'].flatMap((row: unknown) => {
        if (!isRecord(row) || typeof row['domain'] !== 'string' || typeof row['vendor'] !== 'string'
          || typeof row['subject'] !== 'string') return []
        return [{ domain: row['domain'], vendor: row['vendor'], subject: row['subject'] }]
      })
      : []
    if (targets.length > 0) return targets
    const part = hardware?.['part']
    if (typeof part !== 'string') return []
    return [{ domain: 'mcu', vendor: '', subject: part }]
  } catch {
    return []
  }
}

function matchesTarget(entry: ProjectSkillCatalogEntry, target: ProjectSkillTarget): boolean {
  if (entry.domain !== target.domain) return false
  if (target.vendor !== '' && entry.vendor !== target.vendor) return false
  if (entry.subject === target.subject) return true
  if (entry.subject === target.subject.toLowerCase()) return true
  const entryTarget = entry.target
  if (entryTarget === undefined) return false
  if (target.vendor === '' && Array.isArray(entryTarget['parts']) && entryTarget['parts'].includes(target.subject)) return true
  return typeof entryTarget['series'] === 'string' && entryTarget['series'] === target.subject
}

function versionValue(version: string): string[] {
  return version.replace(/-review\./u, '.0.').split(/[.+-]/u)
}

function newer(left: string, right: string): boolean {
  const a = versionValue(left)
  const b = versionValue(right)
  for (let index = 0; index < Math.max(a.length, b.length); index++) {
    const av = a[index] ?? '0'
    const bv = b[index] ?? '0'
    if (av !== bv) {
      const an = Number(av)
      const bn = Number(bv)
      if (Number.isSafeInteger(an) && Number.isSafeInteger(bn)) return an > bn
      return av > bv
    }
  }
  return false
}

/**
 * 按工程 `knowledgeTargets[]` 从本地目录清单选择并安装知识库 Skill。
 * 当前 `source` 必须是本机目录；`archive` 网络下载留给宿主下载器。
 */
export function syncProjectSkills(options: SyncProjectSkillsOptions): SyncProjectSkillsResult {
  const workspaceRoot = resolve(options.workspaceRoot)
  const entries = readCatalog(resolve(options.catalogFile))
  const targets = options.targets ?? readProjectTargets(workspaceRoot)
  const installed: InstalledProjectSkill[] = []
  const skipped: string[] = []
  const seen = new Set<string>()
  for (const target of targets) {
    const candidates = entries.filter(entry => matchesTarget(entry, target))
      .sort((left, right) => newer(left.version, right.version) ? -1 : newer(right.version, left.version) ? 1 : 0)
    if (candidates.length === 0) {
      skipped.push(`${target.domain}:${target.vendor}/${target.subject}`)
      continue
    }
    const selected = candidates[0]!
    if (seen.has(selected.skill_id)) continue
    seen.add(selected.skill_id)
    if (selected.source === undefined) {
      skipped.push(`${selected.skill_id} (remote archive is not downloaded by this command)`)
      continue
    }
    const source = isAbsolute(selected.source) ? selected.source : resolve(dirname(options.catalogFile), selected.source)
    if (!existsSync(source)) {
      skipped.push(`${selected.skill_id} (source missing)`)
      continue
    }
    installed.push(installProjectSkill({ workspaceRoot, sourceDirectory: source, preferenceDirectory: options.preferenceDirectory }))
  }
  return { installed, skipped }
}
