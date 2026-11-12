/**
 * 工作区契约加载：先做真实路径边界检查，再验证结构与语义，最后才交给组合根。
 * 桌面默认契约必须位于工作区内；词法路径就在工作区外的显式配置（本地开发）允许，
 * 但任何"看起来在内、realpath 却在外"的链接一律拒绝，避免目录选择被符号链接带偏。
 */

import { lstatSync, readFileSync, realpathSync } from 'node:fs'
import { isAbsolute, relative, resolve } from 'node:path'
import { assertValidContract, type SuccessContract } from '@agent-desktop/verifier'

export class ContractLoadError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'ContractLoadError'
  }
}

/** 与 `WorkspaceObservation.recordCommand` 的完整命令键完全一致的规范化函数。 */
export function commandKey(command: string, args: readonly string[]): string {
  return [command, ...args].join(' ').trim()
}

function escapes(root: string, target: string): boolean {
  const rel = relative(root, target)
  return rel === '' || rel.startsWith('..') || isAbsolute(rel)
}

function isCommandKey(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value === value.trim() &&
    value.length > 0 &&
    value.length <= 512 &&
    !/[\r\n\0]/.test(value)
  )
}

function isSafeRelativePath(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    !isAbsolute(value) &&
    !value.split(/[\\/]/).includes('..')
  )
}

/** 结构与语义校验：JSON 不能表达 custom check，command 项最多一条。 */
export function assertContractSemantics(contract: SuccessContract): void {
  const commands: string[] = []
  for (const item of contract.items) {
    const check: unknown = item.check
    if (typeof check !== 'object' || check === null || Array.isArray(check)) {
      throw new ContractLoadError(`item ${item.id}: check must be an object`)
    }
    const kind = (check as { kind?: unknown }).kind
    switch (kind) {
      case 'command': {
        const commandId = (check as { commandId?: unknown }).commandId
        if (!isCommandKey(commandId)) {
          throw new ContractLoadError(`item ${item.id}: commandId must be a normalized full command key`)
        }
        commands.push(commandId)
        break
      }
      case 'file': {
        if (!isSafeRelativePath((check as { path?: unknown }).path)) {
          throw new ContractLoadError(`item ${item.id}: file path must be relative and must not contain ..`)
        }
        break
      }
      case 'workspace-change':
        break
      case 'custom':
        throw new ContractLoadError(`item ${item.id}: custom checks cannot be loaded from JSON`)
      default:
        throw new ContractLoadError(`item ${item.id}: unsupported check kind ${String(kind)}`)
    }
  }
  if (commands.length > 1) {
    throw new ContractLoadError('contract has more than one command check; build projection would be ambiguous')
  }
}

/**
 * 词法路径位于工作区内时，realpath 不得逃逸（拒绝越界链接）；
 * 词法路径本身就在工作区外的显式配置（本地开发）由宿主环境变量负责，不在此约束内。
 */
export function contractPathEscapes(
  lexicalRoot: string,
  contractPath: string,
  realRoot: string,
  realPath: string,
): boolean {
  return !escapes(lexicalRoot, resolve(contractPath)) && escapes(realRoot, realPath)
}

/** 缺失、非法、越界或语义不合格的契约都抛可读错误，由 start() 收敛为 session.status='failed'。 */
export function loadWorkspaceContract(workspaceRoot: string, contractPath: string): SuccessContract {
  if (contractPath === '') throw new ContractLoadError('contract path is empty')

  let realRoot: string
  let realPath: string
  try {
    realRoot = realpathSync(workspaceRoot)
  } catch {
    throw new ContractLoadError(`workspace root is not readable: ${workspaceRoot}`)
  }
  try {
    realPath = realpathSync(contractPath)
  } catch {
    throw new ContractLoadError(`contract file is missing or unreadable: ${contractPath}`)
  }

  if (contractPathEscapes(resolve(workspaceRoot), contractPath, realRoot, realPath)) {
    throw new ContractLoadError('contract symlink escapes the workspace root')
  }
  if (!lstatSync(realPath).isFile()) throw new ContractLoadError('contract path is not a regular file')

  let parsed: unknown
  try {
    parsed = JSON.parse(readFileSync(realPath, 'utf8'))
  } catch (error) {
    throw new ContractLoadError(`contract is not valid JSON: ${error instanceof Error ? error.message : String(error)}`)
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new ContractLoadError('contract must be a JSON object')
  }

  const candidate = parsed as Record<string, unknown>
  if (
    typeof candidate['id'] !== 'string' ||
    typeof candidate['version'] !== 'number' ||
    !Array.isArray(candidate['items'])
  ) {
    throw new ContractLoadError('contract requires string id, numeric version and an items array')
  }
  for (const rawItem of candidate['items']) {
    if (typeof rawItem !== 'object' || rawItem === null || Array.isArray(rawItem)) {
      throw new ContractLoadError('each contract item must be an object')
    }
    const item = rawItem as Record<string, unknown>
    if (typeof item['id'] !== 'string' || typeof item['description'] !== 'string') {
      throw new ContractLoadError('each contract item requires string id and description')
    }
  }

  const contract = parsed as SuccessContract
  // 先做语义与 check 形状检查，避免 assertValidContract 在脏 JSON 上抛 TypeError。
  assertContractSemantics(contract)
  assertValidContract(contract)
  return contract
}
