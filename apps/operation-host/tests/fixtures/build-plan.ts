/**
 * 来自设计仓库 `scripts/contract/end-to-end-build.json` 的冻结样例。
 *
 * 摘要常量由该样例中的参考实现算出。这里作为黄金值使用：只要本仓的规范化或
 * 评估摘要算法偏离 `digestSpecVersion=1`，这组断言就会失败。
 */
import type { ResolvedPlan } from '../../src/contract/types.ts'

export const GOLDEN_PLAN_DIGEST = '4b7351c8897b4ff35e698531028f1bb368dd8307cec4354cc5de6c2ed250c10e'
export const GOLDEN_ASSESSMENT_DIGEST = '9482f30ea61250f433a41b7668d8c2c0627f5e78de7771ceb1cbf4e62b5a55f5'

export const GOLDEN_BUILD_PLAN: ResolvedPlan = {
  schemaVersion: '0.1',
  planId: 'p-301',
  operationId: 'op-301',
  operation: 'build',
  projectId: 'd04',
  sessionId: 's1',
  hostPlatform: 'windows',
  projectConfigRevision: 3,
  profileRevision: 5,
  connectionGeneration: 0,
  contextRecordId: 'ctx-d04',
  buildConfigRef: { id: 'gcc-make', revision: 2 },
  executable: {
    path: 'D:\\tools\\arm\\bin\\arm-none-eabi-gcc.exe',
    version: '12.2.1',
    size: 123456,
    sha256: 'a'.repeat(64),
  },
  argv: ['-j8', 'all'],
  cwd: 'D:\\work\\EXTI_ToggleLed_IT\\EIDE',
  envWhitelist: [{ name: 'GCC_PATH', valueRef: 'binding:gcc' }],
  stdinMode: 'closed',
  resources: {
    projectRoot: 'D:\\work\\EXTI_ToggleLed_IT',
    writeScopes: ['D:\\work\\EXTI_ToggleLed_IT'],
    outputScope: 'D:\\work\\EXTI_ToggleLed_IT\\.mcu-desktop\\mcu\\builds\\op-301\\output',
  },
  inputSnapshot: {
    roots: ['D:\\work\\EXTI_ToggleLed_IT', 'D:\\tools\\arm'],
    coverage: { scope: 'registered-inputs', fileCount: 463, gaps: [] },
    digest: 'b'.repeat(64),
    monitor: { kind: 'watch', health: 'ok' },
    macros: ['USE_HAL_DRIVER', 'STM32F072xB'],
    toolIdentity: { path: 'D:\\tools\\arm\\bin\\arm-none-eabi-gcc.exe', version: '12.2.1' },
    linker: { script: 'STM32F072.ld', digest: 'c'.repeat(64) },
  },
  expectedArtifacts: [{ dir: 'builds/op-301/output', pattern: '*.hex', role: 'hex' }],
  artifactCommit: { dir: 'builds/op-301/output', verify: 'hash' },
  steps: [
    { stepId: 'b1', order: 1, required: true, kind: 'spawn', inputDigest: 'd'.repeat(64) },
    { stepId: 'b2', order: 2, required: true, kind: 'verify', inputDigest: 'e'.repeat(64) },
  ],
  idempotencyKey: 'idem-301',
  toolVersion: 'build-tool/0.1',
  policyVersion: 'policy/1',
  contractVersion: '1.0',
  digestSpecVersion: '1',
  createdAt: '2026-11-19T07:00:00Z',
}

/** 样例里评估对象的 `assessedAt`；摘要覆盖除 `assessmentDigest` 外的全部字段。 */
export const GOLDEN_ASSESSED_AT = '2026-11-19T07:00:05Z'
