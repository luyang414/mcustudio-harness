/** Proposal schema 版本链：单调整数 + 相邻升级器。 */

import { ProposalError, type Proposal } from './types.js'

/** 当前写入版本。v1 为引入 schemaVersion 之前的历史记录。 */
export const CURRENT_PROPOSAL_SCHEMA_VERSION = 2

export type StoredProposal = Record<string, unknown> & { schemaVersion?: unknown }

const UPGRADERS: Readonly<Record<number, (proposal: StoredProposal) => StoredProposal>> = {
  // v1 没有 policyVersion：单独标记 stale，不依赖 '0' 能与所有真实版本不冲突。
  1: (proposal) => ({ ...proposal, schemaVersion: 2, policyVersion: '0', policyVersionStale: true }),
}

function readVersion(proposal: StoredProposal): number {
  if (proposal.schemaVersion === undefined) return 1
  const version = proposal.schemaVersion
  if (typeof version !== 'number' || !Number.isInteger(version) || version < 1) {
    throw new ProposalError('schema-invalid', `invalid schemaVersion: ${String(version)}`)
  }
  return version
}

export function upgradeStoredProposal(raw: StoredProposal): Proposal {
  const version = readVersion(raw)
  if (version > CURRENT_PROPOSAL_SCHEMA_VERSION) {
    throw new ProposalError(
      'unsupported-version',
      `proposal schemaVersion ${version} is newer than supported ${CURRENT_PROPOSAL_SCHEMA_VERSION}`,
    )
  }
  let current = raw
  for (let step = version; step < CURRENT_PROPOSAL_SCHEMA_VERSION; step += 1) {
    const upgrader = UPGRADERS[step]
    if (upgrader === undefined) {
      throw new ProposalError('missing-upgrader', `no upgrader registered for proposal schema v${step}`)
    }
    current = upgrader(current)
  }
  if (typeof current.proposalId !== 'string' || current.proposalId === '') {
    throw new ProposalError('corrupt', 'proposal is missing proposalId')
  }
  if (typeof current.policyVersion !== 'string' || current.policyVersion === '') {
    throw new ProposalError('corrupt', `proposal ${current.proposalId} is missing policyVersion`)
  }
  if (typeof current.policyVersionStale !== 'boolean') {
    throw new ProposalError('corrupt', `proposal ${current.proposalId} is missing policyVersionStale`)
  }
  return current as unknown as Proposal
}
