/**
 * Host 知识模块的公开入口：用户级 Skill、工程锁、会话快照、查询、取证与硬件视图。
 *
 * 旧 `.agent` 安装、Python 查询运行时和受管资产绑定已退出交付；本文件只导出当前链路。
 */
export {
  projectSkillDigest,
  verifyProjectSkill,
  PROJECT_SKILL_FORMAT,
  type ProjectSkillFile,
  type ProjectSkillGenerator,
  type ProjectSkillManifest,
  type ProjectSkillQueryBinding,
} from './project-skills.js'
export {
  KnowledgeSkillStore,
  KnowledgeSkillStoreError,
  KnowledgeSkillReferencedError,
  KNOWLEDGE_REFERENCES_FORMAT,
  KNOWLEDGE_REGISTRY_FORMAT,
  KNOWLEDGE_SKILL_ID,
  KNOWLEDGE_VERSION,
  type InstallKnowledgeSkillOptions,
  type InstalledKnowledgeSkill,
  type KnowledgeReference,
  type KnowledgeReferenceInput,
  type KnowledgeReferenceKind,
  type KnowledgeReferencePin,
  type KnowledgeRegistry,
  type KnowledgeRemovingEntry,
  type KnowledgeSkillEntry,
  type KnowledgeSkillInspection,
  type KnowledgeSkillManifest,
  type KnowledgeSkillStoreOptions,
} from './skill-store.js'
export {
  captureKnowledgeSnapshot,
  knowledgeSnapshotFromLock,
  parseKnowledgeSnapshot,
  readKnowledgeSnapshotFromSessionFile,
  readProjectClockInputs,
  readProjectClockSnapshot,
  readProjectKnowledgeLock,
  resolveKnowledgeSnapshot,
  KNOWLEDGE_SNAPSHOT_FORMAT,
  KNOWLEDGE_SNAPSHOT_METADATA,
  KNOWLEDGE_SNAPSHOT_PROBLEM_METADATA,
  type KnowledgeProjectLock,
  type KnowledgeSkillPin,
  type KnowledgeSnapshot,
  type KnowledgeTarget,
  type ResolvedKnowledgeSnapshot,
} from './project-lock.js'
export {
  syncProjectKnowledgeReference,
  registeredProjectKnowledgeReferences,
  offlineProjectKnowledgeReferences,
  forgetOfflineProjectKnowledgeReference,
  type OfflineProjectKnowledgeReference,
} from './project-references.js'
export { reconcileSessionKnowledgeReferences } from './session-binding.js'
export {
  buildKnowledgeQueryBundle,
  runKnowledgeQuery,
  type KnowledgeQueryBundle,
  type KnowledgeQueryReceipt,
  type KnowledgeQueryRunOptions,
  type KnowledgeQueryRunResult,
} from './query-executor.js'
export {
  readKnowledgeReviews,
  reviewedForQuery,
  reviewedForGenerator,
  reviewKey,
  defaultKnowledgeReviewFile,
  generatorReviewFile,
  KNOWLEDGE_REVIEW_FORMAT,
  type KnowledgeReview,
  type KnowledgeReviewIndex,
  type KnowledgeReviewScope,
} from './review.js'
export {
  KnowledgeSourceError,
  readKnowledgeEvidence,
  readKnowledgeSource,
  searchKnowledgeSources,
  type KnowledgeSourceReadOptions,
  type KnowledgeSourceReadResult,
  type KnowledgeSourceSearchHit,
  type KnowledgeSourceSearchOptions,
  type KnowledgeSourceSearchResult,
} from './source-tools.js'
export {
  KnowledgeViewError,
  readDevicePackage,
  readInstalledKnowledgePins,
  readInstalledKnowledgeViews,
  readKnowledgeViewsFromSource,
  type ClockInputs,
  type ClockNodeView,
  type ClockSelectionView,
  type ClockViewData,
  type KnowledgePackCheck,
  type KnowledgePackHealth,
  type KnowledgeViewOptions,
  type KnowledgeViewSource,
  type KnowledgeViews,
  type ParameterType,
  type PeripheralInstanceView,
  type PeripheralModuleView,
  type PeripheralParameterView,
  type PeripheralViewData,
  type PinFunctionView,
  type PinKind,
  type PinViewData,
  type PinViewItem,
} from './view-reader.js'
export { createProjectGenerator, generatorEntry, type ProjectGeneratorManifest } from './project-generator.js'
export { publishNewProjectConfig } from './project-config-write.js'
export { grantGeneratedProjectInstructions, plannedProjectInstructionsSha256 } from '../preferences.js'
export {
  TEMPLATE_FORMAT,
  TEMPLATE_ID,
  TEMPLATE_VERSION,
  TemplateStore,
  TemplateStoreError,
  inspectTemplate,
  readTemplateSkillText,
  toGeneratorManifest,
  type InstalledTemplate,
  type TemplateFile,
  type TemplateManifest,
  type TemplateSkillEntry,
  type TemplateSupport,
} from './template-store.js'
export {
  KNOWLEDGE_CONTENTS_FILE,
  KnowledgeContentsError,
  readKnowledgeContents,
  type KnowledgeContents,
  type KnowledgeDevicePack,
  type KnowledgeDocument,
  type KnowledgeSdk,
} from './knowledge-contents.js'

export { collectProjectFiles, inspectProjectBuildTargets, normalizePart, readSmallFile, sameBuildTarget } from '../board/build-targets.js'
export type { ProjectBuildEntry, ProjectBuildTarget } from '../board/build-targets.js'
export { collectBoardPinConnections, parseAltiumProtel2 } from '../board/altium-protel2.js'
export type { Protel2Component, Protel2Endpoint, Protel2Netlist } from '../board/altium-protel2.js'
export { loadBoardNetlist, loadBoardReport, type BoardNetlistSource, type BoardReportSource } from '../board/import-source.js'
export {
  BOARD_DIRECTORY, BOARD_FACTS_LIMIT, BOARD_REPORT_LIMIT, BOARD_SNAPSHOT_FORMAT, BOARD_SOURCE_LIMIT,
  boardDigest, boardSnapshotDirectory, readBoardBinding, readBoardBuildTarget, readProjectBoard, readStoredBoard,
  type BoardBinding, type BoardSnapshot, type BoardSnapshotMetadata,
} from '../board/snapshot.js'
