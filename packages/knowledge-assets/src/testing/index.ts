/**
 * Test-support entry point for the managed knowledge asset store.
 *
 * Importing `@agent-desktop/knowledge-assets/testing` gives task 3 an already
 * installed synthetic knowledge root (hardware v1/v2, SDK bindings, rule set,
 * fixed releases and one registered evidence original) without any real
 * third-party asset or network access.
 */
export {
  SYNTHETIC_EVIDENCE_ID,
  SYNTHETIC_NOTICE,
  SYNTHETIC_SOURCE_ID,
  SYNTHETIC_SOURCE_TEXT,
  buildSyntheticHardwarePackage,
  buildSyntheticRuleset,
  buildSyntheticSdkBinding,
  installSyntheticKnowledgeAssets,
  installSyntheticPackage,
  rewriteDocument,
  rewriteManifest,
  smuggleFile,
  syntheticConfirmation,
  tamperFile,
} from './fixtures.js'
export type {
  BuiltPackage,
  InstallSyntheticKnowledgeOptions,
  InstalledSyntheticKnowledge,
  SyntheticFile,
  SyntheticHardwareOptions,
  SyntheticRulesetOptions,
  SyntheticSdkBindingOptions,
  SyntheticSingleOptions,
} from './fixtures.js'
