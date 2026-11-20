export { OPERATION_DATABASE_SCHEMA_VERSION, OPERATION_HOST_PROTOCOL_VERSION } from './protocol.js'
export { runOperationHost, type OperationHostHandle, type OperationHostPort } from './service.js'
export {
  OperationStore,
  StoreError,
  type OccupancyView,
  type OperationAttemptView,
  type OperationInput,
  type OperationLog,
  type OperationReadModel,
  type OperationRecord,
  type StoreErrorCode,
} from './store.js'
export type { BuildConfigSnapshot } from './config-snapshot.js'
export type {
  ApprovalRecord,
  FailureCode,
  ImpactAssessment,
  OperationLifecycle,
  OperationOutcome,
  OperationResult,
  RecoveryProjection,
  RecoveryVerification,
  ResolvedPlan,
} from './contract/types.js'
export { canonicalJson, digestOf } from './contract/canonical.js'
