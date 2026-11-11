export {
  ProposalError,
  type ApplyDecision,
  type ApplyDecisionKind,
  type FileFingerprint,
  type Precondition,
  type Proposal,
} from './types.js'
export {
  fingerprintFile,
  filePrecondition,
  nonePrecondition,
  preconditionHash,
  sha256,
  verifyPrecondition,
  verifyPreconditionOnDisk,
  INLINE_LIMIT_BYTES,
} from './hash.js'
export { ProposalStore, type ApplyInput, type CreateProposalInput } from './store.js'
export { CURRENT_PROPOSAL_SCHEMA_VERSION, upgradeStoredProposal, type StoredProposal } from './schema.js'
