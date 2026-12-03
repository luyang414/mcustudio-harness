import { createHash, createHmac, randomBytes } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { canonicalJson } from '@agent-desktop/event-store'
import type { ContextWithSystemEvent } from '@earendil-works/pi-coding-agent'

function record(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : undefined
}

function label(value: unknown): string | undefined {
  return typeof value === 'string' && /^[a-z0-9_.:/-]{1,160}$/iu.test(value) ? value : undefined
}

export function requestRoute(provider: unknown, api: unknown, model: unknown, effort?: unknown) {
  const p = label(provider)
  const a = label(api)
  const m = label(model)
  const e = label(effort)
  if (p === undefined || a === undefined || m === undefined) return undefined
  return { provider: p, api: a, model: m, ...(e === undefined ? {} : { effort: e }) }
}

const roles = new Set(['system', 'user', 'assistant', 'toolResult', 'custom', 'compactionSummary', 'branchSummary', 'bashExecution'])
const blocks = new Set(['text', 'image', 'thinking', 'toolCall'])

const KEY_FILE = '.request-evidence-key'

/**
 * 本地持久的随机密钥：不由公开会话 ID 派生，避免离线枚举。
 * keyDir 应为工作区外的私有目录，由 Host 按 MCU_EVIDENCE_KEY_DIR 或 MCU_PREFERENCE_DIR 解析；密钥不进快照、日志、导出或模型上下文。
 * 读取/生成失败时退回进程内随机密钥，并显式标记 keyEpoch='process-local'。
 */
function loadKey(keyDir: string | undefined): { key: Buffer; keyEpoch: string } | undefined {
  if (keyDir === undefined || keyDir.trim() === '') return undefined
  try {
    const file = join(keyDir, KEY_FILE)
    let bytes: Buffer
    if (existsSync(file)) {
      // 密钥固定 32 字节；异常大的文件视为不可用，避免一次读入任意大小内容。
      if (!statSync(file).isFile() || statSync(file).size > 64) return undefined
      bytes = readFileSync(file)
    } else {
      bytes = randomBytes(32)
      mkdirSync(keyDir, { recursive: true })
      try {
        writeFileSync(file, bytes, { mode: 0o600, flag: 'wx' })
      } catch {
        // 另一个进程先写入：重读同一份，避免两个进程持有不同密钥。
        bytes = readFileSync(file)
      }
    }
    if (bytes.length < 32) return undefined
    return {
      key: bytes.subarray(0, 32),
      keyEpoch: createHash('sha256').update(bytes).digest('hex').slice(0, 16),
    }
  } catch {
    return undefined
  }
}

/** 从 provider 请求对象里取真正发送的 system 内容；取不到返回 undefined，不猜。 */
function wireSystemOf(payload: unknown): unknown {
  const obj = record(payload)
  if (obj === undefined) return undefined
  // Anthropic 形态：system 在顶层，messages 里没有 system 角色。
  if (obj['system'] !== undefined) return obj['system']
  const messages = obj['messages']
  if (!Array.isArray(messages)) return undefined
  const system = messages.find(message => record(message)?.['role'] === 'system')
  return system === undefined ? undefined : record(system)?.['content']
}

export interface RequestEvidenceOptions {
  /** 持久密钥目录（工作区外）；缺省或不可用时退回进程内随机密钥。 */
  keyDir?: string
  /** false 完全回到 v1：进程内随机 HMAC、version:1、无新字段。 */
  enabled?: boolean
}

/**
 * 只保留计数与带密钥的标识；不落 HTTP 正文、凭据、原始正文、图片或工具参数。
 *
 * v2 中 systemVersion 是 context_with_system 的**投影视角**，wireSystemVersion 是
 * before_provider_request 的**发射视角**。两者格式本就不同，不得凭其不等判定发生了重写；
 * 重写只由 noteRewrite() 在改写点显式登记（reason + section 名，不含正文）。
 */
export function createRequestEvidence(options: RequestEvidenceOptions = {}) {
  const useV2 = options.enabled !== false
  const persisted = useV2 ? loadKey(options.keyDir) : undefined
  const key = persisted?.key ?? randomBytes(32)
  const keyEpoch = persisted?.keyEpoch ?? 'process-local'
  const versionOf = (value: unknown): string | undefined => {
    try { return createHmac('sha256', key).update(canonicalJson(value)).digest('hex').slice(0, 32) }
    catch { return undefined }
  }
  type Shape = ReturnType<typeof describe>
  function describe(messages: ContextWithSystemEvent['messages']) {
    const roleCounts: Record<string, number> = {}
    const blockCounts: Record<string, number> = {}
    const systems: unknown[] = []
    const systemSections: Record<string, string> = {}
    for (const message of messages) {
      const role = roles.has(message.role) ? message.role : 'other'
      roleCounts[role] = (roleCounts[role] ?? 0) + 1
      if (message.role === 'system') {
        systems.push({ content: message.content, sections: message.sections ?? {} })
        const sections = (message.sections ?? {}) as Record<string, unknown>
        for (const name of Object.keys(sections).sort()) {
          if (typeof sections[name] === 'string') systemSections[name] = versionOf(sections[name]) ?? ''
        }
      }
      if (!('content' in message) || !Array.isArray(message.content)) continue
      for (const value of message.content) {
        const type = record(value)?.['type']
        const block = typeof type === 'string' && blocks.has(type) ? type : 'other'
        blockCounts[block] = (blockCounts[block] ?? 0) + 1
      }
    }
    return {
      roles: roleCounts,
      blocks: blockCounts,
      systemVersion: versionOf(systems)!,
      ...(useV2 ? { systemSections } : {}),
    }
  }
  let shape: Shape | undefined
  let rewrite: { reason: string; sections: readonly string[] } | undefined
  return {
    prepare(messages: ContextWithSystemEvent['messages']) {
      shape = describe(messages)
      // rewrite 只描述紧随其后的那次请求；上一次登记若未到达 provider，必须在此清除。
      rewrite = undefined
    },
    /** 显式登记本次请求前的上下文改写；只登记原因与 section 名，不登记正文。 */
    noteRewrite(reason: string, sections: readonly string[]) {
      if (useV2) rewrite = { reason, sections }
    },
    clear() { shape = undefined; rewrite = undefined },
    request(payload: unknown, configuredRoute: ReturnType<typeof requestRoute>, historyLeaf?: string | null, compactionEntry?: string) {
      const tools = record(payload)?.['tools']
      const toolSchemaVersion = Array.isArray(tools) ? versionOf(tools) : undefined
      const wireSystem = useV2 ? wireSystemOf(payload) : undefined
      const wireSystemVersion = wireSystem === undefined ? undefined : versionOf(wireSystem)
      const result = {
        version: useV2 ? 2 : 1,
        ...(configuredRoute === undefined ? {} : { configuredRoute }),
        ...shape,
        ...(typeof historyLeaf !== 'string' ? {} : { historyLeaf }),
        ...(compactionEntry === undefined ? {} : { compactionEntry }),
        ...(!Array.isArray(tools) ? {} : { toolCount: tools.length }),
        ...(toolSchemaVersion === undefined ? {} : { toolSchemaVersion }),
        ...(useV2 ? { keyEpoch } : {}),
        ...(rewrite === undefined ? {} : { rewrite }),
        ...(wireSystemVersion === undefined ? {} : { wireSystemVersion }),
      }
      // rewrite 只描述本次请求；下一次 prepare/request 前必须重新登记。
      rewrite = undefined
      return result
    },
  }
}
