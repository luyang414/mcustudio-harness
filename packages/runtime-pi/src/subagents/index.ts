export { createSubagentService } from './service.js'
export { createReadOnlySubagentsExtension, type ReadOnlySubagentsOptions } from './agent-tool.js'
export { ensureSubagentDirectory, removeSubagentDirectory, subagentDirectory, subagentDirectoryName } from './paths.js'
export { childSystemPrompt, READ_ONLY_SUBAGENT_ROLES, subagentRole, type ReadOnlySubagentRole } from './roles.js'
export type {
  SubagentChild,
  SubagentChildSpec,
  SubagentRunDetails,
  SubagentRunOptions,
  SubagentRunOutcome,
  SubagentService,
  SubagentStatus,
  SubagentUsage,
} from './types.js'
