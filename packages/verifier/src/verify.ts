import {
  ContractError,
  type Budget,
  type BudgetUsage,
  type Check,
  type ItemOutcome,
  type ItemResult,
  type SuccessContract,
  type VerificationContext,
  type VerificationResult,
} from './types.js'

const CUSTOM_ID = /^[A-Za-z0-9._-]+$/

function assertPositive(value: number | undefined, label: string): void {
  if (value === undefined) return
  if (!Number.isFinite(value) || value <= 0) throw new ContractError(`${label} must be a positive finite number`)
}

/** 结构校验：非法契约必须在验证前抛错，不允许“带病判定”。 */
export function assertValidContract(contract: SuccessContract): void {
  if (!contract.id.trim()) throw new ContractError('contract.id must not be empty')
  if (!Number.isInteger(contract.version) || contract.version < 1) throw new ContractError('contract.version must be >= 1')
  if (contract.items.length === 0) throw new ContractError('contract.items must not be empty')

  const ids = new Set<string>()
  for (const item of contract.items) {
    if (!item.id.trim()) throw new ContractError('item.id must not be empty')
    if (ids.has(item.id)) throw new ContractError(`duplicate item id: ${item.id}`)
    ids.add(item.id)
    if (!item.description.trim()) throw new ContractError(`item ${item.id}: description must not be empty`)
    if (item.check.kind === 'custom' && !CUSTOM_ID.test(item.check.id)) {
      throw new ContractError(`item ${item.id}: custom check id must match ${CUSTOM_ID}`)
    }
  }
  if (!contract.items.some((item) => tierOf(item) !== 'optional')) {
    throw new ContractError('contract must have at least one gate or goal item')
  }

  const vetoIds = new Set<string>()
  for (const veto of contract.vetoes ?? []) {
    if (!veto.id.trim()) throw new ContractError('veto.id must not be empty')
    if (vetoIds.has(veto.id)) throw new ContractError(`duplicate veto id: ${veto.id}`)
    vetoIds.add(veto.id)
  }

  assertPositive(contract.budget?.maxTokens, 'budget.maxTokens')
  assertPositive(contract.budget?.maxElapsedMs, 'budget.maxElapsedMs')
  assertPositive(contract.budget?.maxCost, 'budget.maxCost')
}

/** 兼容旧契约：未显式分层时 required=true 视为 goal、false 视为 optional。 */
export function tierOf(item: { required: boolean; tier?: 'gate' | 'goal' | 'optional' }): 'gate' | 'goal' | 'optional' {
  return item.tier ?? (item.required ? 'goal' : 'optional')
}

function exhaustedAt(limit: number | undefined, used: number | undefined): boolean {
  if (limit === undefined) return false
  return (used ?? 0) >= limit
}

export function isBudgetExhausted(budget: Budget | undefined, usage: BudgetUsage): boolean {
  return (
    exhaustedAt(budget?.maxTokens, usage.tokens) ||
    exhaustedAt(budget?.maxElapsedMs, usage.elapsedMs) ||
    exhaustedAt(budget?.maxCost, usage.cost)
  )
}

function runCheck(check: Check, ctx: VerificationContext): ItemOutcome {
  switch (check.kind) {
    case 'file': {
      const content = ctx.readFile(check.path)
      const exists = content !== undefined
      if ((check.exists ?? true) && !exists) return { passed: false, detail: `missing file: ${check.path}` }
      if (check.exists === false && exists) return { passed: false, detail: `unexpected file: ${check.path}` }
      if (check.exists === false) return { passed: true }
      if (check.contains !== undefined && !(content ?? '').includes(check.contains)) {
        return { passed: false, detail: `file ${check.path} does not contain expected text` }
      }
      if (check.equals !== undefined && (content ?? '') !== check.equals) {
        return { passed: false, detail: `file ${check.path} content mismatch` }
      }
      if (check.requireChange === true && !ctx.hasChanged(check.path)) {
        return { passed: false, detail: `file ${check.path} was not changed` }
      }
      return { passed: true }
    }
    case 'command': {
      const observation = ctx.commandResult(check.commandId)
      if (!observation) return { passed: false, detail: `no observation for command ${check.commandId}` }
      if (observation.exitCode !== (check.exitCode ?? 0)) {
        return { passed: false, detail: `command ${check.commandId} exit ${observation.exitCode}` }
      }
      if (check.stdoutIncludes !== undefined && !observation.stdout.includes(check.stdoutIncludes)) {
        return { passed: false, detail: `command ${check.commandId} stdout missing expected text` }
      }
      return { passed: true }
    }
    case 'workspace-change': {
      // 只认世界证据：ctx.modelClaim 明确不参与判定（假成功防线）
      const minimum = check.minChangedFiles ?? 1
      if (ctx.changedFiles.length < minimum) {
        return { passed: false, detail: `expected >= ${minimum} changed files, got ${ctx.changedFiles.length}` }
      }
      return { passed: true }
    }
    case 'custom':
      return check.run(ctx)
  }
}

/**
 * 验证世界，不验证自我报告。
 * 判定顺序：预算 -> 否决 -> 必选项/可选项；结论只由成功契约与观测证据决定。
 */
export function verifyContract(contract: SuccessContract, ctx: VerificationContext): VerificationResult {
  assertValidContract(contract)
  const evaluatedAt = ctx.now()

  if (isBudgetExhausted(contract.budget, ctx.budgetUsage)) {
    return {
      verdict: 'failed',
      retryable: false,
      itemResults: [],
      unmetItems: [],
      unmetOptional: [],
      budgetExhausted: true,
      reason: 'budget-exhausted',
      evaluatedAt,
    }
  }

  const itemResults: ItemResult[] = contract.items.map((item) => {
    const outcome = runCheck(item.check, ctx)
    return {
      itemId: item.id,
      required: item.required,
      tier: tierOf(item),
      passed: outcome.passed,
      ...(outcome.detail === undefined ? {} : { detail: outcome.detail }),
    }
  })

  for (const veto of contract.vetoes ?? []) {
    if (runCheck(veto.check, ctx).passed) {
      return {
        verdict: 'failed',
        retryable: false,
        itemResults,
        unmetItems: itemResults.filter((item) => item.tier !== 'optional' && !item.passed).map((item) => item.itemId),
        unmetGates: [],
        unmetOptional: itemResults.filter((item) => item.tier === 'optional' && !item.passed).map((item) => item.itemId),
        vetoTriggered: veto.id,
        budgetExhausted: false,
        reason: `veto: ${veto.description}`,
        evaluatedAt,
      }
    }
  }

  const unmetGates = itemResults.filter((item) => item.tier === 'gate' && !item.passed).map((item) => item.itemId)
  const unmetGoals = itemResults.filter((item) => item.tier === 'goal' && !item.passed).map((item) => item.itemId)
  const unmetOptional = itemResults.filter((item) => item.tier === 'optional' && !item.passed).map((item) => item.itemId)
  const unmetItems = [...unmetGates, ...unmetGoals]

  if (unmetGates.length > 0) {
    // 硬门槛失败仍属于“可继续修复”，不能像否决/预算那样终止。
    return {
      verdict: 'failed',
      retryable: true,
      itemResults,
      unmetItems,
      unmetGates,
      unmetOptional,
      budgetExhausted: false,
      reason: 'hard gate unmet',
      evaluatedAt,
    }
  }

  if (unmetGoals.length > 0) {
    // 主要目标未达成 -> partial，并在预算内继续修复；一个都没达成按 failed 记。
    const anyGoalPassed = itemResults.some((item) => item.tier === 'goal' && item.passed)
    return {
      verdict: anyGoalPassed ? 'partial' : 'failed',
      retryable: true,
      itemResults,
      unmetItems,
      unmetGates: [],
      unmetOptional,
      budgetExhausted: false,
      reason: 'primary goals unmet',
      evaluatedAt,
    }
  }

  return {
    verdict: 'passed',
    retryable: false,
    itemResults,
    unmetItems: [],
    unmetGates: [],
    unmetOptional,
    budgetExhausted: false,
    evaluatedAt,
  }
}
