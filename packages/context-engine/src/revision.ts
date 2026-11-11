/** AgentRevision 最小快照：配置哈希 + 不可变落盘 + revisionRef 绑定。 */

import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

export interface ModelRevision {
  id: string
  /** 生效的模型参数（温度、最大 tokens 等）；只记录可序列化值。 */
  params: Record<string, string | number | boolean>
}

export interface ToolRevision {
  name: string
  /** 工具 schema 版本；schema 变更必须递增。 */
  schemaVersion: string
}

export interface SkillRevision {
  name: string
  /** Skill 文件内容哈希；改正文即改 revision，即使未命中。 */
  contentHash: string
}

export interface McpServerRevision {
  name: string
  /** MCP 配置版本；连接参数/工具列表变化必须递增。 */
  configVersion: string
}

export interface AgentRevisionSnapshot {
  model: ModelRevision
  /** 完整提示词内容；hash 用于快速比对。 */
  systemPrompt: string
  systemPromptHash: string
  tools: readonly ToolRevision[]
  skills: readonly SkillRevision[]
  mcpServers: readonly McpServerRevision[]
  policyVersion: string
  runtimeVersion: string
}

export interface AgentRevision {
  revisionRef: string
  hash: string
  createdAt: string
  snapshot: Readonly<AgentRevisionSnapshot>
}

export interface CreateRevisionInput {
  model: string
  modelParams?: Record<string, string | number | boolean>
  systemPrompt: string
  tools: readonly ToolRevision[]
  skills: readonly SkillRevision[]
  mcpServers: readonly McpServerRevision[]
  policyVersion: string
  runtimeVersion: string
  createdAt?: string
}

export class RevisionError extends Error {
  constructor(readonly code: 'corrupt' | 'conflict', message: string) {
    super(message)
    this.name = 'RevisionError'
  }
}

function stableJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(',')}]`
  if (value !== null && typeof value === 'object') {
    const source = value as Record<string, unknown>
    return `{${Object.keys(source)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${stableJson(source[key])}`)
      .join(',')}}`
  }
  return JSON.stringify(value)
}

function sha256(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex')
}

function deepFreeze<T>(value: T): T {
  if (value !== null && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value)
    for (const key of Object.keys(value as Record<string, unknown>)) deepFreeze((value as Record<string, unknown>)[key])
  }
  return value
}

function byName<T extends { name: string }>(items: readonly T[]): T[] {
  return [...items].sort((left, right) => (left.name < right.name ? -1 : left.name > right.name ? 1 : 0))
}

export function createAgentRevision(input: CreateRevisionInput, now: () => Date = () => new Date()): AgentRevision {
  const snapshot: AgentRevisionSnapshot = {
    model: {
      id: input.model,
      params: input.modelParams === undefined ? {} : { ...input.modelParams },
    },
    systemPrompt: input.systemPrompt,
    systemPromptHash: sha256(input.systemPrompt),
    tools: byName(input.tools),
    skills: byName(input.skills),
    mcpServers: byName(input.mcpServers),
    policyVersion: input.policyVersion,
    runtimeVersion: input.runtimeVersion,
  }
  const hash = sha256(stableJson(snapshot))
  return deepFreeze({
    revisionRef: `rev-${hash.slice(0, 16)}`,
    hash,
    createdAt: input.createdAt ?? now().toISOString(),
    snapshot,
  })
}

function verify(revision: AgentRevision): void {
  const computed = sha256(stableJson(revision.snapshot))
  if (computed !== revision.hash || revision.revisionRef !== `rev-${computed.slice(0, 16)}`) {
    throw new RevisionError('corrupt', `revision ${revision.revisionRef} hash mismatch`)
  }
}

/** 快照目录：一次写入后不可覆盖；同 ref 同内容幂等。 */
export class RevisionStore {
  private constructor(readonly root: string) {}

  static open(root: string): RevisionStore {
    mkdirSync(join(root, 'revisions'), { recursive: true })
    return new RevisionStore(root)
  }

  private pathOf(ref: string): string {
    if (!/^rev-[0-9a-f]{16}$/.test(ref)) throw new RevisionError('corrupt', `invalid revisionRef: ${ref}`)
    return join(this.root, 'revisions', `${ref}.json`)
  }

  write(revision: AgentRevision): string {
    verify(revision)
    const path = this.pathOf(revision.revisionRef)
    if (existsSync(path)) {
      const existing = this.read(revision.revisionRef)
      if (existing.hash !== revision.hash) {
        throw new RevisionError('conflict', `revision ${revision.revisionRef} already exists with different content`)
      }
      return revision.revisionRef
    }
    writeFileSync(path, `${stableJson(revision)}\n`, { encoding: 'utf8', flag: 'wx' })
    return revision.revisionRef
  }

  read(ref: string): AgentRevision {
    const path = this.pathOf(ref)
    if (!existsSync(path)) throw new RevisionError('corrupt', `revision not found: ${ref}`)
    let parsed: AgentRevision
    try {
      parsed = JSON.parse(readFileSync(path, 'utf8')) as AgentRevision
    } catch {
      throw new RevisionError('corrupt', `revision is not valid JSON: ${ref}`)
    }
    verify(parsed)
    if (parsed.revisionRef !== ref) throw new RevisionError('corrupt', `revisionRef mismatch: ${ref}`)
    return deepFreeze(parsed)
  }
}
