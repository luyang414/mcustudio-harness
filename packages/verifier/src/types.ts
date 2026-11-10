/** L0 契约层类型：SuccessContract / Verifier / RegressionSet。 */

export type Verdict = 'passed' | 'partial' | 'failed'

export interface Budget {
  maxTokens?: number
  maxElapsedMs?: number
  maxCost?: number
}

export interface BudgetUsage {
  tokens?: number
  elapsedMs?: number
  cost?: number
}

export interface FileCheck {
  kind: 'file'
  path: string
  /** 期望存在（默认 true）。 */
  exists?: boolean
  contains?: string
  equals?: string
  /** true 时要求该文件相对基线发生变更。 */
  requireChange?: boolean
}

export interface CommandCheck {
  kind: 'command'
  commandId: string
  exitCode?: number
  stdoutIncludes?: string
}

/** 世界证据：要求工作区确有改动，模型自述不参与判定。 */
export interface WorkspaceChangeCheck {
  kind: 'workspace-change'
  minChangedFiles?: number
}

export interface CustomCheck {
  kind: 'custom'
  id: string
  run: (ctx: VerificationContext) => ItemOutcome
}

export type Check = FileCheck | CommandCheck | WorkspaceChangeCheck | CustomCheck

export interface SuccessItem {
  id: string
  description: string
  /** 必选项任一未达成即非 passed；可选项只记录，不影响结论。 */
  required: boolean
  check: Check
}

/** 条件成立即一票否决：直接 failed，不重试。 */
export interface VetoRule {
  id: string
  description: string
  check: Check
}

export interface SuccessContract {
  id: string
  version: number
  items: readonly SuccessItem[]
  vetoes?: readonly VetoRule[]
  budget?: Budget
  humanGate?: boolean
}

export interface CommandObservation {
  exitCode: number
  stdout: string
  stderr: string
}

/** Host 提供的只读验证世界；实现方负责落盘/进程观测，Verifier 不执行副作用。 */
export interface VerificationContext {
  readFile(path: string): string | undefined
  hasChanged(path: string): boolean
  readonly changedFiles: readonly string[]
  commandResult(commandId: string): CommandObservation | undefined
  readonly budgetUsage: BudgetUsage
  /** 模型自述，仅用于审计留痕；任何判定都不得读取该字段。 */
  readonly modelClaim?: { completionReported: boolean; text?: string }
  now(): number
}

export interface ItemOutcome {
  passed: boolean
  detail?: string
}

export interface ItemResult {
  itemId: string
  required: boolean
  passed: boolean
  detail?: string
}

export type FailureCode = 'veto' | 'item' | 'budget' | 'invalid-contract'

export interface VerificationFailure {
  code: FailureCode
  message: string
  itemIds?: readonly string[]
}

export interface VerificationResult {
  verdict: Verdict
  /** 仅 failed 且无否决、预算未耗尽时为 true。 */
  retryable: boolean
  itemResults: readonly ItemResult[]
  unmetItems: readonly string[]
  unmetOptional: readonly string[]
  vetoTriggered?: string
  budgetExhausted: boolean
  reason?: string
  evaluatedAt: number
}

export class ContractError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'ContractError'
  }
}
