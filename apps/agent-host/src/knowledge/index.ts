/**
 * Host 知识模块的公开入口（任务 3）。
 *
 * 受控启用：默认关闭，`MCU_KNOWLEDGE=1` 才由 Coding 组合根装配。关闭时这里不提供
 * 工具、Skill 路径或绑定，调用方保持既有 Coding 工具集与启动路径。
 */
export { readKnowledgeSettings, insideRoot, type KnowledgeDistribution, type KnowledgeSettings } from './settings.js'
export {
  assertBindingConsistent,
  baseSnapshotOfInput,
  matchCatalogEntries,
  parseProtocolRelease,
  parseTarget,
  readCatalog,
  readProjectBinding,
  writeProjectBinding,
  PROJECT_BINDING_FORMAT,
  CATALOG_FORMAT,
  type BaseSnapshotInput,
  type CatalogEntry,
  type EvidenceCatalogEntry,
  type ManagedAssets,
  type ProjectKnowledgeBinding,
  type ProtocolRelease,
} from './binding.js'
export { resolveCatalogAssets, resolveManagedAssets, type HostAsset, type ResolvedHostAssets } from './assets.js'
export { KnowledgeContexts, MAX_CONTEXTS, MAX_CONTEXTS_PER_SESSION, type KnowledgeContext } from './contexts.js'
export { runLocalQuery, type ExecutorOutcome, type ExecutorRequest, type ExecutorResult, type ExecutorFailure } from './executor.js'
export {
  adapterErrorCode,
  CONTEXT_REF_PATTERN,
  CURSOR_PATTERN,
  DEFAULT_PAGE_LIMIT,
  KNOWLEDGE_OPERATIONS,
  KNOWLEDGE_PROFILES,
  KNOWLEDGE_SECTIONS,
  KNOWLEDGE_TOOL_PARAMETERS,
  LOCAL_QUERY_CONTRACT,
  KnowledgeError,
  MAX_RECEIPT_BYTES,
  MAX_REQUEST_BYTES,
  parseRequestArguments,
  verifyAdapterReceipt,
  type AdapterReceipt,
  type KnowledgeErrorCode,
  type KnowledgeOperation,
  type KnowledgeProfile,
  type KnowledgeSection,
  type QueryTarget,
  type QueryTargetInput,
  type RequestArguments,
} from './protocol.js'
export {
  appendRecord,
  historyFile,
  missingAssets,
  readRecords,
  readWorkspaceReferences,
  KNOWLEDGE_RECORD_FORMAT,
  type KnowledgeHistoryRecord,
  type RecordedAsset,
  type ReplayResult,
} from './history.js'
export { anchoredExecutionProfile, KnowledgeRuntime, type BindProjectInput, type KnowledgeRuntimeDeps, type KnowledgeRuntimeOptions } from './runtime.js'
export {
  installProjectSkill,
  projectSkillDigest,
  syncProjectSkills,
  verifyProjectSkill,
  PROJECT_SKILL_FORMAT,
  PROJECT_SKILL_ID,
  type InstalledProjectSkill,
  type InstallProjectSkillOptions,
  type ProjectSkillCatalogEntry,
  type ProjectSkillFile,
  type ProjectSkillManifest,
  type SyncProjectSkillsOptions,
  type SyncProjectSkillsResult,
} from './project-skills.js'
