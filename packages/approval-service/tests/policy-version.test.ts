import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { SemanticEventStore } from '@agent-desktop/event-store'
import { PolicyEngine, type PolicyDecision, type PolicyRequest } from '@agent-desktop/policy-engine'
import { nonePrecondition, ProposalStore, sha256 } from '@agent-desktop/proposal-store'
import { defaultToolRegistry } from '@agent-desktop/tool-registry'
import { ApprovalService, type ApprovalChannel, type PolicyGate } from '../src/index.ts'

const roots: string[] = []

function temp(prefix: string): string {
  const root = mkdtempSync(join(tmpdir(), prefix))
  roots.push(root)
  return root
}

afterEach(() => {
  for (const root of roots.splice(0)) {
    try {
      rmSync(root, { recursive: true, force: true })
    } catch {
      // 宿主删除保护可能拦截
    }
  }
})

interface Harness {
  service: ApprovalService
  events: SemanticEventStore
  proposals: ProposalStore
  setVersion: (version: string) => void
  applied: string[]
}

function harness(channel: ApprovalChannel, onApplied?: () => void): Harness {
  const workspace = temp('mcu-ws-')
  const proposals = ProposalStore.open(temp('mcu-prop-'))
  const events = SemanticEventStore.open(temp('mcu-evt-'))
  const base = new PolicyEngine(defaultToolRegistry(), { workspaceRoot: workspace, policyVersion: 'v1' })
  let version = 'v1'
  const gate: PolicyGate = {
    get policyVersion() {
      return version
    },
    decide(request: PolicyRequest): PolicyDecision {
      return base.decide(request)
    },
  }
  const applied: string[] = []
  const service = new ApprovalService({
    sessionId: 's1',
    runId: 'run-1',
    proposals,
    policy: gate,
    events,
    channel,
    registry: defaultToolRegistry(),
    timeoutMs: 5000,
    onApply: (proposal) => {
      applied.push(proposal.proposalId)
      onApplied?.()
    },
  })
  return { service, events, proposals, setVersion: (next) => { version = next }, applied }
}

function propose(service: ApprovalService) {
  return service.propose({
    toolName: 'apply_edit',
    diff: '--- a/src.c\n+++ b/src.c\n@@ -1 +1 @@\n-old\n+new\n',
    precondition: nonePrecondition(),
    expiresAt: new Date(Date.now() + 60_000).toISOString(),
  })
}

function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`
  if (value !== null && typeof value === 'object') {
    const source = value as Record<string, unknown>
    return `{${Object.keys(source).sort().map((key) => `${JSON.stringify(key)}:${canonical(source[key])}`).join(',')}}`
  }
  return JSON.stringify(value)
}

/** 写一条 v1 旧提案（无 schemaVersion / policyVersion）。 */
function writeLegacyProposal(root: string): string {
  const diff = '+old\n'
  const body = {
    proposalId: 'legacy-proposal-0000000000000000',
    sessionId: 's1',
    toolName: 'apply_edit',
    diff,
    diffHash: sha256(diff),
    precondition: { kind: 'none', preconditionHash: null },
    preconditionHash: null,
    createdAt: '2026-11-10T00:00:00.000Z',
    expiresAt: '2026-11-11T00:00:00.000Z',
  }
  const dir = join(root, 's1')
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'proposals.jsonl'), `${JSON.stringify({ ...body, hash: sha256(canonical(body)) })}\n`, 'utf8')
  return body.proposalId
}

describe('policyVersion 校验', () => {
  it('propose 固化当前策略版本', () => {
    const { service } = harness({ ask: async () => 'approved' })
    const proposal = propose(service)
    expect(proposal.policyVersion).toBe('v1')
  })

  it('审批前版本漂移：拒绝且不执行副作用', async () => {
    const marker = join(temp('mcu-marker-'), 'applied.txt')
    const { service, events, setVersion, applied } = harness({ ask: async () => 'approved' }, () => writeFileSync(marker, 'x'))
    const proposal = propose(service)
    setVersion('v2')
    const outcome = await service.apply(proposal.proposalId, {
      diffHash: proposal.diffHash,
      preconditionHash: proposal.preconditionHash,
    })
    expect(outcome).toMatchObject({ status: 'rejected', code: 'policy-version-mismatch' })
    expect(applied).toHaveLength(0)
    expect(existsSync(marker)).toBe(false)
    expect(events.read('s1').some((event) => event.type === 'tool.dispatched')).toBe(false)
  })

  it('审批期间版本漂移：批准后重校验拒绝且不写盘', async () => {
    const marker = join(temp('mcu-marker-'), 'applied.txt')
    let drift: (() => void) | undefined
    const channel: ApprovalChannel = {
      ask: async () => {
        drift?.()
        return 'approved'
      },
    }
    const { service, events, proposals, setVersion, applied } = harness(channel, () => writeFileSync(marker, 'x'))
    const proposal = propose(service)
    drift = () => setVersion('v2')
    const outcome = await service.apply(proposal.proposalId, {
      diffHash: proposal.diffHash,
      preconditionHash: proposal.preconditionHash,
    })
    expect(outcome).toMatchObject({ status: 'rejected', code: 'policy-version-mismatch' })
    expect(applied).toHaveLength(0)
    expect(existsSync(marker)).toBe(false)
    expect(events.read('s1').some((event) => event.type === 'tool.completed')).toBe(false)
    const decisions = proposals.decisions('s1', proposal.proposalId)
    expect(decisions.at(-1)).toMatchObject({ decision: 'rejected' })
  })

  it('旧 v1 提案即使策略版本为 0 也因 stale 被拒绝', async () => {
    const { service, proposals, setVersion } = harness({ ask: async () => 'approved' })
    const proposalId = writeLegacyProposal(proposals.root)
    setVersion('0')
    const outcome = await service.apply(proposalId, { diffHash: sha256('+old\n'), preconditionHash: null })
    expect(outcome).toMatchObject({ status: 'rejected', code: 'policy-version-mismatch' })
    expect(outcome.status === 'rejected' ? outcome.reason : '').toContain('legacy proposal')
    expect(proposals.decisions('s1', proposalId).at(-1)).toMatchObject({ decision: 'rejected' })
  })

  it('真实策略规则变化后，旧 Proposal 在新引擎下被拒', async () => {
    const workspace = temp('mcu-ws-')
    const proposals = ProposalStore.open(temp('mcu-prop-'))
    const events = SemanticEventStore.open(temp('mcu-evt-'))
    const first = new ApprovalService({
      sessionId: 's1',
      runId: 'run-1',
      proposals,
      policy: new PolicyEngine(defaultToolRegistry(), { workspaceRoot: workspace }),
      events,
      channel: { ask: async () => 'approved' },
      registry: defaultToolRegistry(),
    })
    const proposal = propose(first)
    const changed = new ApprovalService({
      sessionId: 's1',
      runId: 'run-1',
      proposals,
      policy: new PolicyEngine(defaultToolRegistry(), {
        workspaceRoot: workspace,
        deniedPathSegments: ['.git', '.secret'],
      }),
      events,
      channel: { ask: async () => 'approved' },
      registry: defaultToolRegistry(),
    })
    const outcome = await changed.apply(proposal.proposalId, {
      diffHash: proposal.diffHash,
      preconditionHash: proposal.preconditionHash,
    })
    expect(outcome).toMatchObject({ status: 'rejected', code: 'policy-version-mismatch' })
  })

  it('版本一致时正常执行', async () => {
    const { service, applied } = harness({ ask: async () => 'approved' })
    const proposal = propose(service)
    const outcome = await service.apply(proposal.proposalId, {
      diffHash: proposal.diffHash,
      preconditionHash: proposal.preconditionHash,
    })
    expect(outcome.status).toBe('applied')
    expect(applied).toEqual([proposal.proposalId])
  })
})
