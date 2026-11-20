export { applyUnifiedDiff, DiffError, diffTargetPath } from './diff.js'
export { resolveExecutable } from './executable.js'
export {
  ExecutorError,
  FileExecutor,
  proposalTargetPath,
  type FileExecutionResult,
} from './file-executor.js'
export {
  CommandAbortedError,
  CommandDeniedError,
  CommandExecutor,
  BACKGROUND_COMMAND_TIMEOUT_MS,
  DEFAULT_COMMAND_TIMEOUT_MS,
  MAX_COMMAND_TIMEOUT_MS,
  validateCommandTimeout,
  type AclRunner,
  type CommandPolicy,
  type DangerApproval,
  type DangerApprovalDecision,
  type DangerApprovalRequest,
  type CommandResult,
  type EnforcementLevel,
  type SandboxEnforcement,
  type SandboxMode,
} from './command-executor.js'
export {
  AclSandbox,
  AclUnavailableError,
  Win32Error,
  detectAclCapability,
  tempWriteSid,
  workspaceWriteSid,
  type AclCapability,
  type AclEnforcement,
  type AclMode,
  type AclRunOptions,
  type AclRunResult,
  type AclSandboxOptions,
  type AclUnavailableReason,
  type IntegrityLevel,
} from './win32/index.js'
export type { CommandOutput, CommandOutputListener } from './command-output.js'
export { buildCommandLine, buildEnvironmentBlock } from './win32/process.js'
