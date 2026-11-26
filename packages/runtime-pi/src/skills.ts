/** Skills 发现与正文读取：把 Pi 的 loadSkills 收敛成本项目可用面，供 context-engine 渐进披露。 */

import { readFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { parse } from 'yaml'
import { loadSkills, type ResourceLoader } from '@earendil-works/pi-coding-agent'

export interface SkillSummary {
  name: string
  description: string
  filePath: string
  /** 只允许显式调用的 Skill 不进模型可见索引。 */
  disableModelInvocation: boolean
  /** 检索用的附加触发词（多语言），不进入模型可见索引。 */
  keywords?: readonly string[]
}

export interface SkillDiagnostic {
  type: 'warning' | 'error' | 'collision'
  message: string
  path?: string
}

export interface SkillIndex {
  skills: SkillSummary[]
  diagnostics: SkillDiagnostic[]
}

export interface SkillCatalog extends SkillIndex {
  version: string
  skills: Array<SkillSummary & { command: string; source: 'project' | 'global' | 'path' }>
}

export function skillCatalogVersion(result: ReturnType<ResourceLoader['getSkills']>): string {
  return createHash('sha256').update(JSON.stringify(result.skills.map(skill => [skill.name, skill.description, skill.filePath, skill.disableModelInvocation])))
    .update(JSON.stringify(result.diagnostics)).digest('hex')
}

function keywordList(value: string): string[] {
  const trimmed = value.trim()
  const inner = trimmed.startsWith('[') && trimmed.endsWith(']') ? trimmed.slice(1, -1) : trimmed
  return inner.split(/[,，]/u).map(item => item.trim().replace(/^["']|["']$/gu, '')).filter(Boolean)
}

/**
 * Read retrieval keywords from a Skill's YAML frontmatter.
 *
 * `metadata.keywords` is the portable location; top-level `keywords` remains a
 * fallback for existing Skills. Keywords are deliberately not rendered into the
 * model-visible catalog: they let a localized Skill keep recall for non-English
 * queries while its `description` stays in the single technical language of the
 * system prompt.
 */
export function readSkillKeywords(filePath: string): string[] {
  let text: string
  try {
    text = readFileSync(filePath, 'utf8').replaceAll('\r\n', '\n')
  } catch {
    return []
  }
  if (!text.startsWith('---')) return []
  const end = text.indexOf('\n---', 3)
  if (end === -1) return []
  let frontmatter: unknown
  try {
    frontmatter = parse(text.slice(3, end))
  } catch {
    return []
  }
  if (frontmatter === null || typeof frontmatter !== 'object' || Array.isArray(frontmatter)) return []
  const data = frontmatter as Record<string, unknown>
  const metadata = data['metadata']
  const metadataKeywords = metadata !== null && typeof metadata === 'object' && !Array.isArray(metadata)
    ? keywordValues((metadata as Record<string, unknown>)['keywords'])
    : []
  return metadataKeywords.length > 0 ? metadataKeywords : keywordValues(data['keywords'])
}

function keywordValues(value: unknown): string[] {
  if (typeof value === 'string') return keywordList(value)
  if (Array.isArray(value)) return value.flatMap(item => typeof item === 'string' ? keywordList(item) : [])
  return []
}

/** Project DTO derived directly from the session's already-loaded Pi resource catalog. */
export function catalogFromResourceLoader(loader: Pick<ResourceLoader, 'getSkills'>): SkillCatalog {
  const result = loader.getSkills()
  return {
    version: skillCatalogVersion(result),
    skills: result.skills.map(skill => ({
      name: skill.name, description: skill.description, filePath: skill.filePath,
      disableModelInvocation: skill.disableModelInvocation, command: `/skill:${skill.name}`,
      source: skill.sourceInfo.scope === 'user' ? 'global' : skill.sourceInfo.scope === 'project' ? 'project' : 'path',
    })),
    diagnostics: result.diagnostics.map(diagnostic => ({ type: diagnostic.type, message: diagnostic.message,
      ...(diagnostic.path === undefined ? {} : { path: diagnostic.path }) })),
  }
}

export interface SkillIndexOptions {
  cwd: string
  agentDir: string
  /** 显式 Skill 目录（如项目 `.agents/skills`）。 */
  skillPaths?: readonly string[]
  includeDefaults?: boolean
}

/** 第一层：只读 name/description/location，不读正文。 */
export function loadSkillIndex(options: SkillIndexOptions): SkillIndex {
  const result = loadSkills({
    cwd: options.cwd,
    agentDir: options.agentDir,
    skillPaths: [...(options.skillPaths ?? [])],
    includeDefaults: options.includeDefaults ?? false,
  })
  return {
    skills: result.skills.map((skill) => ({
      name: skill.name,
      description: skill.description,
      filePath: skill.filePath,
      disableModelInvocation: skill.disableModelInvocation,
      keywords: readSkillKeywords(skill.filePath),
    })),
    diagnostics: result.diagnostics.map((diagnostic) => ({
      type: diagnostic.type,
      message: diagnostic.message,
      ...(diagnostic.path === undefined ? {} : { path: diagnostic.path }),
    })),
  }
}

/** 第二层：按需读取正文，去掉 YAML frontmatter；相对路径仍由调用方按 baseDir 解析。 */
export function readSkillBody(filePath: string): string {
  return skillBodyOf(readFileSync(filePath, 'utf8'))
}

export function skillBodyOf(content: string): string {
  const text = content.replaceAll('\r\n', '\n')
  if (!text.startsWith('---')) return text.trim()
  const end = text.indexOf('\n---', 3)
  if (end === -1) return text.trim()
  const bodyStart = text.indexOf('\n', end + 1)
  return bodyStart === -1 ? '' : text.slice(bodyStart + 1).trim()
}

/** 第一层索引文本：紧凑一行式，保留完整触发条件，不内联正文和绝对路径。 */
export function formatSkillIndex(skills: readonly SkillSummary[]): string {
  const visible = skills.filter((skill) => !skill.disableModelInvocation)
  if (visible.length === 0) return ''
  const escape = (text: string): string => text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('\r', ' ')
    .replaceAll('\n', ' ')
  const entries = visible.map((skill) => `- ${escape(skill.name)}: ${escape(skill.description)}`)
  return ['<available_skills>', ...entries, '</available_skills>'].join('\n')
}
