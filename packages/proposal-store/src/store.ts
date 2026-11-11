import { appendFileSync, existsSync, mkdirSync, readFileSync, realpathSync } from 'node:fs'
import { isAbsolute, join, relative } from 'node:path'
import { sha256, verifyPrecondition } from './hash.js'
import { CURRENT_PROPOSAL_SCHEMA_VERSION, upgradeStoredProposal, type StoredProposal } from './schema.js'
import {
  ProposalError,
  type ApplyDecision,
  type Precondition,
  type Proposal,
} from './types.js'

const SESSION_ID = /^(?!\.{1,2}$)[A-Za-z0-9._-]+$/

function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`
  if (value !== null && typeof value === 'object') {
    const source = value as Record<string, unknown>
    return `{${Object.keys(source)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${canonical(source[key])}`)
      .join(',')}}`
  }
  if (typeof value === 'number' && !Number.isFinite(value)) throw new Error('non-finite number')
  return JSON.stringify(value)
}

function deepFreeze<T>(value: T): T {
  if (value !== null && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value)
    for (const key of Object.keys(value as Record<string, unknown>)) {
      deepFreeze((value as Record<string, unknown>)[key])
    }
  }
  return value
}

function freeze<T>(value: T): T {
  return deepFreeze(JSON.parse(JSON.stringify(value)) as T)
}

export interface CreateProposalInput {
  sessionId: string
  toolName: string
  diff: string
  precondition: Precondition
  expiresAt: string
  /** 生成提案时的策略版本；缺省为 '1'（PolicyEngine 默认版本）。 */
  policyVersion?: string
}

export interface ApplyInput {
  diffHash: string
  preconditionHash: string | null
  now?: string
}

interface SessionState {
  proposals: Map<string, Proposal>
  decisions: ApplyDecision[]
}

/** 不可变 Proposal：文件只追加，任何状态变更都写独立决策记录。 */
export class ProposalStore {
  private readonly sessions = new Map<string, SessionState>()

  private constructor(readonly root: string) {}

  static open(root: string): ProposalStore {
    mkdirSync(root, { recursive: true })
    return new ProposalStore(root)
  }

  private dir(sessionId: string): string {
    if (!SESSION_ID.test(sessionId)) throw new ProposalError('invalid', `invalid sessionId: ${sessionId}`)
    const dir = join(this.root, sessionId)
    if (!existsSync(dir)) return dir
    // junction / symlink 不得把会话目录指到根外。
    const rel = relative(realpathSync.native(this.root), realpathSync.native(dir))
    if (rel.startsWith('..') || isAbsolute(rel)) {
      throw new ProposalError('path-escape', `session directory escapes store root: ${dir}`)
    }
    return dir
  }

  private proposalsPath(sessionId: string): string {
    return join(this.dir(sessionId), 'proposals.jsonl')
  }

  private decisionsPath(sessionId: string): string {
    return join(this.dir(sessionId), 'apply.jsonl')
  }

  private load(sessionId: string): SessionState {
    const cached = this.sessions.get(sessionId)
    if (cached) return cached
    const state: SessionState = { proposals: new Map(), decisions: [] }
    const proposalsFile = this.proposalsPath(sessionId)
    if (existsSync(proposalsFile)) {
      for (const line of readFileSync(proposalsFile, 'utf8').split('\n')) {
        if (!line.trim()) continue
        const stored = JSON.parse(line) as StoredProposal
        const { hash, ...body } = stored
        if (typeof hash !== 'string' || sha256(canonical(body)) !== hash) {
          throw new ProposalError('corrupt', `proposal ${String(stored.proposalId)} hash mismatch`)
        }
        const proposal = upgradeStoredProposal(stored)
        state.proposals.set(proposal.proposalId, proposal)
      }
    }
    const decisionsFile = this.decisionsPath(sessionId)
    if (existsSync(decisionsFile)) {
      for (const line of readFileSync(decisionsFile, 'utf8').split('\n')) {
        if (line.trim()) state.decisions.push(JSON.parse(line) as ApplyDecision)
      }
    }
    this.sessions.set(sessionId, state)
    return state
  }

  create(input: CreateProposalInput): Proposal {
    this.dir(input.sessionId)
    // 每次创建都重新读盘：缓存不能成为绕过版本守卫的入口，
    // 外部写入的未来版本记录必须在追加前被拒绝（文件字节不变）。
    this.sessions.delete(input.sessionId)
    const state = this.load(input.sessionId)
    if (!input.toolName.trim()) throw new ProposalError('invalid', 'toolName must not be empty')
    if (!input.diff.trim()) throw new ProposalError('invalid', 'diff must not be empty')
    const createdAt = new Date().toISOString()
    const expiresAtMs = Date.parse(input.expiresAt)
    if (Number.isNaN(expiresAtMs)) throw new ProposalError('invalid', 'expiresAt must be an ISO timestamp')
    if (expiresAtMs <= Date.parse(createdAt)) throw new ProposalError('invalid', 'expiresAt must be in the future')
    if (!verifyPrecondition(input.precondition)) throw new ProposalError('invalid', 'precondition hashes are inconsistent')

    const diffHash = sha256(input.diff)
    const preconditionHash = input.precondition.preconditionHash
    const proposalId = sha256(
      canonical({ sessionId: input.sessionId, toolName: input.toolName, diffHash, preconditionHash, expiresAt: input.expiresAt, createdAt }),
    ).slice(0, 32)
    const body = {
      proposalId,
      sessionId: input.sessionId,
      schemaVersion: CURRENT_PROPOSAL_SCHEMA_VERSION,
      toolName: input.toolName,
      diff: input.diff,
      diffHash,
      precondition: input.precondition,
      preconditionHash,
      createdAt,
      expiresAt: input.expiresAt,
      policyVersion: input.policyVersion ?? '1',
      policyVersionStale: false,
    }
    const proposal: Proposal = { ...body, hash: sha256(canonical(body)) }

    mkdirSync(this.dir(input.sessionId), { recursive: true })
    appendFileSync(this.proposalsPath(input.sessionId), `${JSON.stringify(proposal)}\n`, 'utf8')
    state.proposals.set(proposalId, proposal)
    return freeze(proposal)
  }

  get(sessionId: string, proposalId: string): Proposal | undefined {
    const proposal = this.load(sessionId).proposals.get(proposalId)
    return proposal ? freeze(proposal) : undefined
  }

  list(sessionId: string): Proposal[] {
    return [...this.load(sessionId).proposals.values()].map((proposal) => freeze(proposal))
  }

  isApplied(sessionId: string, proposalId: string): boolean {
    return this.load(sessionId).decisions.some(
      (decision) => decision.proposalId === proposalId && decision.decision === 'applied',
    )
  }

  decisions(sessionId: string, proposalId?: string): ApplyDecision[] {
    return this.load(sessionId)
      .decisions.filter((decision) => proposalId === undefined || decision.proposalId === proposalId)
      .map((decision) => freeze(decision))
  }

  /** 只校验不记账：执行前预检，失败时 Proposal 仍可重试。 */
  prepare(sessionId: string, proposalId: string, input: ApplyInput): void {
    const state = this.load(sessionId)
    const proposal = state.proposals.get(proposalId)
    if (!proposal) throw new ProposalError('not-found', `proposal not found: ${proposalId}`)
    if (this.isApplied(sessionId, proposalId)) throw new ProposalError('already-applied', `proposal already applied: ${proposalId}`)
    const at = input.now ?? new Date().toISOString()
    if (Date.parse(at) >= Date.parse(proposal.expiresAt)) throw new ProposalError('expired', 'proposal expired')
    if (input.diffHash !== proposal.diffHash) throw new ProposalError('diff-mismatch', 'diffHash does not match the approved diff')
    if (input.preconditionHash !== proposal.preconditionHash) {
      throw new ProposalError('precondition-mismatch', 'preconditionHash does not match the approved precondition')
    }
  }

  /** 记录一次拒绝（不改变 Proposal 本身）。 */
  reject(sessionId: string, proposalId: string, input: ApplyInput, reason: string): void {
    const state = this.load(sessionId)
    if (!state.proposals.has(proposalId)) throw new ProposalError('not-found', `proposal not found: ${proposalId}`)
    const decision: ApplyDecision = {
      proposalId,
      decision: 'rejected',
      reason,
      at: input.now ?? new Date().toISOString(),
      diffHash: input.diffHash,
      preconditionHash: input.preconditionHash,
    }
    appendFileSync(this.decisionsPath(sessionId), `${JSON.stringify(decision)}\n`, 'utf8')
    state.decisions.push(decision)
  }

  /** 执行成功后的唯一记账入口：顺序固定为 存在 -> 未执行 -> 未过期 -> diffHash -> preconditionHash。 */
  apply(sessionId: string, proposalId: string, input: ApplyInput): ApplyDecision {
    const state = this.load(sessionId)
    const proposal = state.proposals.get(proposalId)
    if (!proposal) throw new ProposalError('not-found', `proposal not found: ${proposalId}`)
    if (this.isApplied(sessionId, proposalId)) throw new ProposalError('already-applied', `proposal already applied: ${proposalId}`)

    const at = input.now ?? new Date().toISOString()
    const reject = (code: 'expired' | 'diff-mismatch' | 'precondition-mismatch', reason: string): never => {
      const decision: ApplyDecision = {
        proposalId,
        decision: 'rejected',
        reason,
        at,
        diffHash: input.diffHash,
        preconditionHash: input.preconditionHash,
      }
      appendFileSync(this.decisionsPath(sessionId), `${JSON.stringify(decision)}\n`, 'utf8')
      state.decisions.push(decision)
      throw new ProposalError(code, reason)
    }

    if (Date.parse(at) >= Date.parse(proposal.expiresAt)) reject('expired', 'proposal expired')
    if (input.diffHash !== proposal.diffHash) reject('diff-mismatch', 'diffHash does not match the approved diff')
    if (input.preconditionHash !== proposal.preconditionHash) {
      reject('precondition-mismatch', 'preconditionHash does not match the approved precondition')
    }

    const decision: ApplyDecision = {
      proposalId,
      decision: 'applied',
      at,
      diffHash: proposal.diffHash,
      preconditionHash: proposal.preconditionHash,
    }
    appendFileSync(this.decisionsPath(sessionId), `${JSON.stringify(decision)}\n`, 'utf8')
    state.decisions.push(decision)
    return freeze(decision)
  }
}
