/** Skills 发现与正文读取：把 Pi 的 loadSkills 收敛成本项目可用面，供 context-engine 渐进披露。 */

import { readFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { loadSkills, type ResourceLoader } from '@earendil-works/pi-coding-agent'

export interface SkillSummary {
  name: string
  description: string
  filePath: string
  /** 只允许显式调用的 Skill 不进模型可见索引。 */
  disableModelInvocation: boolean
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

/** Project DTO derived directly from the session's already-loaded Pi resource catalog. */
export function catalogFromResourceLoader(loader: ResourceLoader): SkillCatalog {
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
  const text = readFileSync(filePath, 'utf8').replaceAll('\r\n', '\n')
  if (!text.startsWith('---')) return text.trim()
  const end = text.indexOf('\n---', 3)
  if (end === -1) return text.trim()
  const bodyStart = text.indexOf('\n', end + 1)
  return bodyStart === -1 ? '' : text.slice(bodyStart + 1).trim()
}

/** 第一层索引文本：与 Pi/Agent Skills 的 XML 形状一致，不内联正文。 */
export function formatSkillIndex(skills: readonly SkillSummary[]): string {
  const visible = skills.filter((skill) => !skill.disableModelInvocation)
  if (visible.length === 0) return ''
  const escape = (text: string): string => text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
  const entries = visible.map((skill) => [
    '  <skill>',
    `    <name>${escape(skill.name)}</name>`,
    `    <description>${escape(skill.description)}</description>`,
    `    <location>${escape(skill.filePath)}</location>`,
    '  </skill>',
  ].join('\n'))
  return ['<available_skills>', ...entries, '</available_skills>'].join('\n')
}
