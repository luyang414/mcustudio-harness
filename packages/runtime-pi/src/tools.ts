import { canonicalJson, sha256 } from '@agent-desktop/event-store'
import type { ToolDefinition } from '@earendil-works/pi-coding-agent'
import type { HostToolHandlers, HostToolResult, ToolCallContext } from './contracts.js'

/** 基线 §4.13 / M0-04：Pi 内置只读工具，必须随 hostTools 一起进白名单。 */
export const READ_ONLY_HOST_TOOLS = ['read', 'grep', 'find', 'ls'] as const

export const HOST_TOOL_NAMES = [
  'propose_edit',
  'apply_edit',
  'exec_command',
  'report_completion',
] as const

export type HostToolName = (typeof HOST_TOOL_NAMES)[number]

/** 只有写操作与命令执行需要审批；propose 零副作用、report_completion 只触发验证。 */
const GUARDED: ReadonlySet<string> = new Set<HostToolName>(['apply_edit', 'exec_command'])

export class ToolInputError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'ToolInputError'
  }
}

export class ToolAbortedError extends Error {
  constructor(readonly phase: 'ABORTED' | 'ABORTED_BEFORE_DISPATCH') {
    super(phase)
    this.name = 'ToolAbortedError'
  }
}

export class ApprovalRequiredError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'ApprovalRequiredError'
  }
}

/** 审批时记录输入哈希；执行时重算，拒绝「审 A 执行 B」与审批后 payload 篡改。 */
export class ApprovalLedger {
  private readonly approved = new Map<string, string>()

  static hash(params: unknown): string {
    return sha256(canonicalJson(params))
  }

  approve(toolCallId: string, inputHash: string): void {
    if (!toolCallId) throw new ToolInputError('toolCallId is required')
    this.approved.set(toolCallId, inputHash)
  }

  matches(toolCallId: string, params: unknown): boolean {
    const expected = this.approved.get(toolCallId)
    return expected !== undefined && expected === ApprovalLedger.hash(params)
  }

  get size(): number {
    return this.approved.size
  }
}

export interface SpillLocator {
  locator: string
  byteLength: number
  retrievalHint: string
}

export interface SpillStore {
  write(text: string): SpillLocator
  read(locator: string): string | undefined
}

/** 大输出外置：默认内存实现，Host 可替换为文件/对象存储。 */
export function createMemorySpill(): SpillStore {
  const entries = new Map<string, string>()
  return {
    write(text: string): SpillLocator {
      const locator = `spill:${sha256(text)}`
      entries.set(locator, text)
      return {
        locator,
        byteLength: Buffer.byteLength(text, 'utf8'),
        retrievalHint: `read_output("${locator}")`,
      }
    },
    read(locator: string): string | undefined {
      return entries.get(locator)
    },
  }
}

export interface HostToolsOptions {
  handlers: HostToolHandlers
  ledger: ApprovalLedger
  outputCapBytes?: number
  spill?: SpillStore
  /** 宿主侧外部工具（MCP 等）：与内置工具共用同一审批账本与序列化/abort 语义。 */
  externalTools?: readonly ExternalToolBinding[]
}

/**
 * 外部工具绑定：schema 由外部服务器提供，执行交给宿主组合根。
 * 这里只负责「审批账本必须匹配」与结果序列化——审批、事件、幂等由调用方保证。
 */
export interface ExternalToolBinding {
  name: string
  label?: string
  description: string
  /** 纯 JSON Schema，原样交给 Pi。 */
  parameters: Record<string, unknown>
  execute(params: Record<string, unknown>, ctx: ToolCallContext): Promise<HostToolResult> | HostToolResult
}

interface ToolParams {
  [key: string]: unknown
}

function object(value: unknown, name: string): ToolParams {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new ToolInputError(`${name}: params must be an object`)
  }
  return value as ToolParams
}

function str(params: ToolParams, key: string): string {
  const value = params[key]
  if (typeof value !== 'string' || value.length === 0) throw new ToolInputError(`${key}: non-empty string required`)
  return value
}

function optionalNullableString(params: ToolParams, key: string): string | null {
  const value = params[key]
  if (value === null || value === undefined) return null
  if (typeof value !== 'string') throw new ToolInputError(`${key}: string or null required`)
  return value
}

function stringArray(params: ToolParams, key: string): readonly string[] {
  const value = params[key]
  if (value === undefined) return []
  if (!Array.isArray(value) || value.some((item) => typeof item !== 'string')) {
    throw new ToolInputError(`${key}: string[] required`)
  }
  return value as string[]
}

/** Pi 运行时接受纯 JSON Schema（M0-04 实测）；TSchema 来自 Pi 内部 typebox，此处做边界 cast。 */
function schema(value: Record<string, unknown>): never {
  return value as never
}

function textResult(text: string, details: HostToolResult) {
  return { content: [{ type: 'text' as const, text }], details }
}

function serialize(result: HostToolResult, capBytes: number, spill: SpillStore) {
  const full = canonicalJson(result)
  if (Buffer.byteLength(full, 'utf8') <= capBytes) return { text: full, spill: undefined }
  const locator = spill.write(full)
  return {
    text: canonicalJson({ truncated: true, spillLocator: locator, preview: full.slice(0, capBytes) }),
    spill: locator,
  }
}

export function createHostTools(options: HostToolsOptions): ToolDefinition[] {
  const capBytes = options.outputCapBytes ?? 64 * 1024
  const spill = options.spill ?? createMemorySpill()
  const { handlers, ledger } = options
  const ctxOf = (toolCallId: string, signal: AbortSignal | undefined): ToolCallContext => ({ toolCallId, signal })

  const guarded = async (toolCallId: string, params: unknown, signal: AbortSignal | undefined): Promise<void> => {
    if (signal?.aborted) throw new ToolAbortedError('ABORTED_BEFORE_DISPATCH')
    if (!ledger.matches(toolCallId, params)) {
      throw new ApprovalRequiredError('no matching approved payload for this tool call')
    }
  }

  const finish = async <T extends HostToolResult>(value: T | Promise<T>, signal: AbortSignal | undefined) => {
    const result = await value
    if (signal?.aborted) throw new ToolAbortedError('ABORTED')
    return serialize(result, capBytes, spill)
  }

  const definitions: ToolDefinition[] = [
    {
      name: 'propose_edit',
      label: 'Propose Edit',
      description: [
        '何时用：需要先生成不可变修改提案、尚未获得批准时。',
        '边界：零副作用，不写盘、不执行命令；返回 proposalId/diffHash/preconditionHash 供 apply_edit 使用。',
        '例子：propose_edit({ path: "src/main.c", diff: "--- a/...", expiresAt: "2026-11-10T00:00:00Z" })。',
      ].join(' '),
      promptSnippet: 'propose_edit(path, diff, expiresAt) - create an immutable proposal (no side effects)',
      parameters: schema({
        type: 'object',
        properties: { path: { type: 'string' }, diff: { type: 'string' }, expiresAt: { type: 'string' } },
        required: ['path', 'diff', 'expiresAt'],
        additionalProperties: false,
      }),
      async execute(toolCallId: string, params: unknown, signal: AbortSignal | undefined) {
        if (signal?.aborted) throw new ToolAbortedError('ABORTED_BEFORE_DISPATCH')
        const p = object(params, 'propose_edit')
        const out = await finish(
          handlers.propose(
            { path: str(p, 'path'), diff: str(p, 'diff'), expiresAt: str(p, 'expiresAt') },
            ctxOf(toolCallId, signal),
          ),
          signal,
        )
        return textResult(out.text, { spillLocator: out.spill ?? null })
      },
    },
    {
      name: 'apply_edit',
      label: 'Apply Edit',
      description: [
        '何时用：用户已批准某个 Proposal，且需要把提案落到工作区文件时。',
        '边界：执行前必须审批并校验 payload 哈希、preconditionHash、有效期；越权路径与未批准调用一律拒绝。',
        '例子：apply_edit({ proposalId: "p-1", diffHash: "sha256...", preconditionHash: null })。',
      ].join(' '),
      promptSnippet: 'apply_edit(proposalId, diffHash, preconditionHash) - apply an approved proposal',
      parameters: schema({
        type: 'object',
        properties: {
          proposalId: { type: 'string' },
          diffHash: { type: 'string' },
          preconditionHash: { type: ['string', 'null'] },
        },
        required: ['proposalId', 'diffHash'],
        additionalProperties: false,
      }),
      async execute(toolCallId: string, params: unknown, signal: AbortSignal | undefined) {
        await guarded(toolCallId, params, signal)
        const p = object(params, 'apply_edit')
        const out = await finish(
          handlers.apply(
            {
              proposalId: str(p, 'proposalId'),
              diffHash: str(p, 'diffHash'),
              preconditionHash: optionalNullableString(p, 'preconditionHash'),
            },
            ctxOf(toolCallId, signal),
          ),
          signal,
        )
        return textResult(out.text, { spillLocator: out.spill ?? null })
      },
    },
    {
      name: 'exec_command',
      label: 'Exec Command',
      description: [
        '何时用：需要跑 allowlist 内的编译/测试命令验证改动时。',
        '边界：执行前必须审批；命令与参数受策略层 allowlist/路径约束，不开放任意 Shell，输出超上限转 SpillLocator。',
        '例子：exec_command({ command: "pnpm", args: ["test"] })。',
      ].join(' '),
      promptSnippet: 'exec_command(command, args) - run an allowlisted build/test command',
      parameters: schema({
        type: 'object',
        properties: { command: { type: 'string' }, args: { type: 'array', items: { type: 'string' } } },
        required: ['command'],
        additionalProperties: false,
      }),
      async execute(toolCallId: string, params: unknown, signal: AbortSignal | undefined) {
        await guarded(toolCallId, params, signal)
        const p = object(params, 'exec_command')
        const out = await finish(
          handlers.exec({ command: str(p, 'command'), args: stringArray(p, 'args') }, ctxOf(toolCallId, signal)),
          signal,
        )
        return textResult(out.text, { spillLocator: out.spill ?? null })
      },
    },
    {
      name: 'report_completion',
      label: 'Report Completion',
      description: [
        '何时用：任务完成、请求确定性验证时；只能把 Run 置为待验证。',
        '边界：不直接置 done；最终结论由 Verifier 给出，人工门禁只能确认已通过的结论。',
        '例子：report_completion({ contractId: "c-1", summary: "编译与测试通过" })。',
      ].join(' '),
      promptSnippet: 'report_completion(contractId, summary) - request deterministic verification',
      parameters: schema({
        type: 'object',
        properties: {
          contractId: { type: 'string' },
          summary: { type: 'string' },
          evidenceRefs: { type: 'array', items: { type: 'string' } },
        },
        required: ['contractId', 'summary'],
        additionalProperties: false,
      }),
      async execute(toolCallId: string, params: unknown, signal: AbortSignal | undefined) {
        if (signal?.aborted) throw new ToolAbortedError('ABORTED_BEFORE_DISPATCH')
        const p = object(params, 'report_completion')
        const out = await finish(
          handlers.reportCompletion(
            {
              contractId: str(p, 'contractId'),
              summary: str(p, 'summary'),
              evidenceRefs: stringArray(p, 'evidenceRefs'),
            },
            ctxOf(toolCallId, signal),
          ),
          signal,
        )
        return textResult(out.text, { spillLocator: out.spill ?? null })
      },
    },
  ]

  // 外部工具（MCP）与内置工具走同一入口：先校验审批账本，再执行、序列化、检查取消。
  for (const binding of options.externalTools ?? []) {
    definitions.push({
      name: binding.name,
      label: binding.label ?? binding.name,
      description: binding.description,
      promptSnippet: `${binding.name}(...) - external tool provided by a configured integration`,
      parameters: schema(binding.parameters),
      async execute(toolCallId: string, params: unknown, signal: AbortSignal | undefined) {
        await guarded(toolCallId, params, signal)
        const p = params === undefined || params === null ? {} : object(params, binding.name)
        const out = await finish(binding.execute(p, ctxOf(toolCallId, signal)), signal)
        return textResult(out.text, { spillLocator: out.spill ?? null })
      },
    })
  }

  return definitions
}

export function requiresApproval(toolName: string): boolean {
  return GUARDED.has(toolName)
}
