/**
 * 工程入口：读取并校验工程根的 `mcustudio.json`。
 *
 * 共享声明只描述“这个工程怎么构建”，不授予任何权限，也不包含本机工具路径。
 * 本机路径、工具身份与环境值属于本机绑定，由 `local-binding.ts` 解析并登记到
 * 操作 Host；两者都不来自页面。
 */
import { createHash } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

export interface ProjectBuildConfig {
  id: string
  revision: number
  displayName: string
  entryType: 'makefile'
  entryPath: string
  workdir: string
  target: string
  toolchain: 'gcc'
}

export interface ProjectConfig {
  schemaVersion: 1
  displayName: string
  defaultBuildConfigId: string
  buildConfigs: ProjectBuildConfig[]
  /** 配置文件内容的 SHA-256；配置修订变化时它必然变化。 */
  fileDigest: string
}

export type ProjectConfigErrorCode = 'missing' | 'invalid' | 'unsupported'

export type ProjectConfigResult =
  | { ok: true; config: ProjectConfig }
  | { ok: false; code: ProjectConfigErrorCode; error: string }

const ID = /^[A-Za-z0-9._-]{1,64}$/u
const TARGET = /^[A-Za-z0-9._-]{1,64}$/u

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function text(value: unknown, limit = 256): string | undefined {
  if (typeof value !== 'string') return undefined
  const trimmed = value.trim()
  return trimmed === '' || trimmed.length > limit ? undefined : trimmed
}

function relativePath(value: unknown): string | undefined {
  const candidate = text(value, 512)
  if (candidate === undefined) return undefined
  if (candidate.startsWith('/') || candidate.startsWith('\\') || /^[A-Za-z]:[\\/]/u.test(candidate)) return undefined
  const segments = candidate.split(/[\\/]/u)
  if (segments.some(segment => segment === '..' || segment === '')) return undefined
  return segments.join('\\')
}

/** 纯解析：测试与正式读取共用同一套字段校验。 */
export function parseProjectConfig(source: string): ProjectConfigResult {
  let parsed: unknown
  try {
    parsed = JSON.parse(source) as unknown
  } catch {
    return { ok: false, code: 'invalid', error: 'mcustudio.json is not valid JSON' }
  }
  if (!isRecord(parsed)) return { ok: false, code: 'invalid', error: 'mcustudio.json must be an object' }
  const schemaVersion = parsed['schemaVersion']
  if (schemaVersion !== 1) {
    return { ok: false, code: 'unsupported', error: `unsupported mcustudio.json schemaVersion: ${String(schemaVersion)}` }
  }
  const displayName = text(parsed['displayName'], 128) ?? '未命名工程'
  const defaultBuildConfigId = text(parsed['defaultBuildConfigId'], 64)
  if (defaultBuildConfigId === undefined || !ID.test(defaultBuildConfigId)) {
    return { ok: false, code: 'invalid', error: 'defaultBuildConfigId is required' }
  }
  if (!Array.isArray(parsed['buildConfigs']) || parsed['buildConfigs'].length === 0) {
    return { ok: false, code: 'invalid', error: 'buildConfigs must be a non-empty array' }
  }
  const buildConfigs: ProjectBuildConfig[] = []
  for (const entry of parsed['buildConfigs']) {
    if (!isRecord(entry)) return { ok: false, code: 'invalid', error: 'buildConfigs entries must be objects' }
    const id = text(entry['id'], 64)
    if (id === undefined || !ID.test(id)) return { ok: false, code: 'invalid', error: 'buildConfigs[].id is invalid' }
    if (buildConfigs.some(config => config.id === id)) return { ok: false, code: 'invalid', error: `duplicate build config id: ${id}` }
    const revision = entry['revision']
    if (!Number.isSafeInteger(revision) || (revision as number) < 1) {
      return { ok: false, code: 'invalid', error: `build config ${id} has an invalid revision` }
    }
    const entryType = entry['entryType']
    if (entryType !== 'makefile') {
      return { ok: false, code: 'unsupported', error: `build config ${id} uses an unsupported entryType` }
    }
    const entryPath = relativePath(entry['entryPath'])
    if (entryPath === undefined) return { ok: false, code: 'invalid', error: `build config ${id} has an invalid entryPath` }
    const workdir = relativePath(entry['workdir'])
    if (workdir === undefined) return { ok: false, code: 'invalid', error: `build config ${id} has an invalid workdir` }
    const target = text(entry['target'], 64)
    if (target === undefined || !TARGET.test(target)) return { ok: false, code: 'invalid', error: `build config ${id} has an invalid target` }
    const toolchain = entry['toolchain']
    if (toolchain !== 'gcc') return { ok: false, code: 'unsupported', error: `build config ${id} uses an unsupported toolchain` }
    buildConfigs.push({
      id,
      revision: revision as number,
      displayName: text(entry['displayName'], 128) ?? id,
      entryType: 'makefile',
      entryPath,
      workdir,
      target,
      toolchain: 'gcc',
    })
  }
  if (!buildConfigs.some(config => config.id === defaultBuildConfigId)) {
    return { ok: false, code: 'invalid', error: 'defaultBuildConfigId must reference a declared build config' }
  }
  return {
    ok: true,
    config: {
      schemaVersion: 1,
      displayName,
      defaultBuildConfigId,
      buildConfigs,
      fileDigest: createHash('sha256').update(source, 'utf8').digest('hex'),
    },
  }
}

export function projectConfigPath(projectRoot: string): string {
  return join(projectRoot, 'mcustudio.json')
}

/** 读工程配置；缺失与不可读分开报告，页面据此给出具体缺项。 */
export function readProjectConfig(projectRoot: string): ProjectConfigResult {
  const path = projectConfigPath(projectRoot)
  if (!existsSync(path)) return { ok: false, code: 'missing', error: 'mcustudio.json is missing from the project root' }
  try {
    return parseProjectConfig(readFileSync(path, 'utf8'))
  } catch (error) {
    return { ok: false, code: 'invalid', error: error instanceof Error ? error.message : 'mcustudio.json is unreadable' }
  }
}

/**
 * 工程配置修订：内容摘要变化时递增，避免把“文件改过”说成“配置修订未变”。
 * 状态保存在应用 `userData`，不写入共享的 `mcustudio.json`。
 */
export class ProjectConfigRevisions {
  private readonly revisions = new Map<string, { digest: string; revision: number }>()

  constructor(private readonly load: () => unknown = () => undefined, private readonly save: (value: unknown) => void = () => undefined) {
    const stored = load()
    if (!isRecord(stored)) return
    for (const [projectId, entry] of Object.entries(stored)) {
      if (!isRecord(entry)) continue
      const digest = entry['digest']
      const revision = entry['revision']
      if (typeof digest === 'string' && Number.isSafeInteger(revision) && (revision as number) >= 1) {
        this.revisions.set(projectId, { digest, revision: revision as number })
      }
    }
  }

  /** 返回该工程当前的配置修订；摘要变化时递增一次。 */
  revisionFor(projectId: string, digest: string): number {
    const existing = this.revisions.get(projectId)
    if (existing === undefined) {
      this.revisions.set(projectId, { digest, revision: 1 })
      this.persist()
      return 1
    }
    if (existing.digest === digest) return existing.revision
    const next = existing.revision + 1
    this.revisions.set(projectId, { digest, revision: next })
    this.persist()
    return next
  }

  private persist(): void {
    this.save(Object.fromEntries(this.revisions))
  }
}
