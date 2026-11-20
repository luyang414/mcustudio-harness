/**
 * 知识调用历史：保存原回执与发起会话归属，并支持在核对资产/快照/执行环境后重放。
 *
 * 历史只追加（JSONL），读取按会话过滤；`record` 里的 `release`、`assets`、`binding`
 * 与 `receipt` 都是当时的事实，不随后续安装或切换改写。重放不覆盖原记录：对不上原
 * 执行环境时返回 `execution_profile_unavailable`，对不上资产或快照时返回对应缺口。
 */
import { createHash } from 'node:crypto'
import { appendFileSync, closeSync, existsSync, mkdirSync, openSync, readdirSync, readSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { StringDecoder } from 'node:string_decoder'
import { contentDigest } from '@agent-desktop/knowledge-assets'
import type { ManagedAssets, ProtocolRelease } from './binding.js'
import type { AdapterReceipt, RequestArguments } from './protocol.js'
import { LOCAL_QUERY_CONTRACT } from './protocol.js'

export const KNOWLEDGE_RECORD_FORMAT = 'mcu-desktop-knowledge-record/0.1'
const MAX_HISTORY_BYTES = 4 * 1024 * 1024
const MAX_HISTORY_RECORDS = 500

export interface RecordedAsset {
  readonly kind: string
  readonly ref: { readonly id: string; readonly version: string; readonly content_fingerprint: string }
  readonly location: string
}

export interface KnowledgeHistoryRecord {
  readonly format: typeof KNOWLEDGE_RECORD_FORMAT
  readonly record_id: string
  readonly request_id: string
  readonly session_id: string
  readonly turn_id: string | null
  readonly operation: string
  readonly source: 'project' | 'catalog'
  readonly context_ref: string
  readonly project_revision: string | null
  readonly release: ProtocolRelease
  readonly assets: readonly RecordedAsset[]
  readonly managed: ManagedAssets | null
  readonly arguments: RequestArguments
  /** 当时交给固定入口的 `host.context`（不可变记录）。 */
  readonly binding: Record<string, unknown>
  /** 当时的宿主游标、原件映射与证据导航；重放按原样复用。 */
  readonly host: {
    readonly cursors: Record<string, unknown>
    readonly originals: Record<string, string>
    readonly evidence_catalog?: readonly unknown[]
    /** The proposal snapshot issued for an `assess` call; reused verbatim on replay. */
    readonly proposal_snapshot_id?: string
  }
  readonly execution_profile: Record<string, unknown> | null
  readonly receipt: AdapterReceipt | null
  readonly outcome: 'published' | 'suppressed'
  readonly reason: string | null
  readonly recorded_at: string
}

export type ReplayResult =
  | { readonly status: 'matched'; readonly receipt: AdapterReceipt }
  | { readonly status: 'mismatch'; readonly detail: string; readonly receipt: AdapterReceipt }
  | { readonly status: 'asset_unavailable'; readonly detail: string }
  | { readonly status: 'execution_profile_unavailable'; readonly detail: string }
  | { readonly status: 'error'; readonly code: string; readonly detail: string }

/** 会话 ID 只用于定位文件：用摘要避免路径穿越与大小写差异。 */
export function historyFile(hostRoot: string, workspaceId: string, sessionId: string): string {
  const digest = createHash('sha256').update(sessionId).digest('hex').slice(0, 24)
  return join(hostRoot, 'history', workspaceId, `${digest}.jsonl`)
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function decodeRecord(value: unknown): KnowledgeHistoryRecord | undefined {
  if (!isRecord(value) || value['format'] !== KNOWLEDGE_RECORD_FORMAT) return undefined
  const strings = ['record_id', 'request_id', 'session_id', 'operation', 'context_ref', 'recorded_at'] as const
  for (const key of strings) if (typeof value[key] !== 'string') return undefined
  if (value['source'] !== 'project' && value['source'] !== 'catalog') return undefined
  if (value['outcome'] !== 'published' && value['outcome'] !== 'suppressed') return undefined
  if (!isRecord(value['release']) || !isRecord(value['arguments']) || !isRecord(value['binding']) || !isRecord(value['host'])) return undefined
  if (!Array.isArray(value['assets'])) return undefined
  const proposal = value['host']['proposal_snapshot_id']
  if (proposal !== undefined && typeof proposal !== 'string') return undefined
  return value as unknown as KnowledgeHistoryRecord
}

/** 追加一条调用记录；历史写入失败不回滚已发布回执，但也不伪造记录。 */
export function appendRecord(hostRoot: string, workspaceId: string, record: KnowledgeHistoryRecord): void {
  const file = historyFile(hostRoot, workspaceId, record.session_id)
  mkdirSync(join(hostRoot, 'history', workspaceId), { recursive: true })
  appendFileSync(file, `${JSON.stringify(record)}\n`, { encoding: 'utf8', mode: 0o600 })
}

/**
 * 读取一个历史文件的尾部（最多 `MAX_HISTORY_BYTES`），由旧到新。
 *
 * 历史是只追加的 JSONL，单条回执可能很大；超过上限时不再整体拒绝，而是从文件
 * 尾部取一个完整行窗口。窗口首行可能被截断，直接丢弃；损坏行逐条跳过。
 */
function readHistoryTail(file: string): readonly KnowledgeHistoryRecord[] {
  try {
    const size = statSync(file).size
    const start = Math.max(0, size - MAX_HISTORY_BYTES)
    const length = size - start
    if (length <= 0) return []
    const buffer = Buffer.alloc(length)
    const fd = openSync(file, 'r')
    try {
      let total = 0
      while (total < length) {
        const read = readSync(fd, buffer, total, length - total, start + total)
        if (read <= 0) break
        total += read
      }
      let text = buffer.subarray(0, total).toString('utf8')
      if (start > 0) {
        const boundary = text.indexOf('\n')
        if (boundary < 0) return []
        text = text.slice(boundary + 1)
      }
      const records: KnowledgeHistoryRecord[] = []
      for (const line of text.split('\n')) {
        if (line.trim() === '') continue
        try {
          const decoded = decodeRecord(JSON.parse(line) as unknown)
          if (decoded !== undefined) records.push(decoded)
        } catch { /* 单行损坏不影响其它记录 */ }
      }
      return records.slice(-MAX_HISTORY_RECORDS)
    } finally {
      closeSync(fd)
    }
  } catch {
    return []
  }
}

/** 读取某会话的历史（由旧到新）；损坏行跳过，历史不是授权来源。 */
export function readRecords(hostRoot: string, workspaceId: string, sessionId: string): readonly KnowledgeHistoryRecord[] {
  const file = historyFile(hostRoot, workspaceId, sessionId)
  if (!existsSync(file)) return []
  return readHistoryTail(file)
}

/**
 * 逐行扫描一个历史文件，内存只保留当前行。
 *
 * 卸载保护必须看到完整历史，不能像展示读取那样只取尾部窗口；这里按固定大小
 * 分块解码并逐行解析，单条记录再大也只占用一行内存。
 */
function scanHistoryLines(file: string, onRecord: (record: KnowledgeHistoryRecord) => void): void {
  const decoder = new StringDecoder('utf8')
  const buffer = Buffer.allocUnsafe(1024 * 1024)
  const fd = openSync(file, 'r')
  let carry = ''
  const consume = (text: string): void => {
    carry += text
    let boundary = carry.indexOf('\n')
    while (boundary >= 0) {
      const line = carry.slice(0, boundary)
      carry = carry.slice(boundary + 1)
      if (line.trim() !== '') {
        try {
          const decoded = decodeRecord(JSON.parse(line) as unknown)
          if (decoded !== undefined) onRecord(decoded)
        } catch { /* 单行损坏不影响其它记录 */ }
      }
      boundary = carry.indexOf('\n')
    }
  }
  try {
    for (;;) {
      const read = readSync(fd, buffer, 0, buffer.length, null)
      if (read <= 0) break
      consume(decoder.write(buffer.subarray(0, read)))
    }
    consume(decoder.end())
    if (carry.trim() !== '') {
      try {
        const decoded = decodeRecord(JSON.parse(carry) as unknown)
        if (decoded !== undefined) onRecord(decoded)
      } catch { /* 最后一行可能正在写入 */ }
    }
  } finally {
    closeSync(fd)
  }
}

/** 读取一个工作区全部历史里出现过的资产三元组；卸载保护用它取得持久引用。 */
export function readWorkspaceReferences(hostRoot: string, workspaceId: string): readonly KnowledgeHistoryRecord['assets'][number]['ref'][] {
  const directory = join(hostRoot, 'history', workspaceId)
  if (!existsSync(directory)) return []
  const found = new Map<string, KnowledgeHistoryRecord['assets'][number]['ref']>()
  try {
    for (const name of readdirSync(directory)) {
      if (!name.endsWith('.jsonl')) continue
      scanHistoryLines(join(directory, name), (record) => {
        const add = (ref: KnowledgeHistoryRecord['assets'][number]['ref']): void => {
          const key = `${ref.id}\u0000${ref.version}\u0000${ref.content_fingerprint}`
          if (!found.has(key)) found.set(key, ref)
        }
        if (record.managed !== null) {
          add(record.managed.hardware)
          if (record.managed.ruleset !== null) add(record.managed.ruleset)
          if (record.managed.sdk_binding !== null) add(record.managed.sdk_binding)
        }
        for (const asset of record.assets) add(asset.ref)
      })
    }
    return [...found.values()]
  } catch {
    return [...found.values()]
  }
}

/** 原资产记录与当前解析结果的一致项；缺失按 `asset_unavailable`。 */
export function missingAssets(record: KnowledgeHistoryRecord, current: readonly RecordedAsset[]): string | undefined {
  for (const asset of record.assets) {
    const match = current.find(entry => entry.kind === asset.kind
      && entry.ref.id === asset.ref.id
      && entry.ref.version === asset.ref.version
      && entry.ref.content_fingerprint === asset.ref.content_fingerprint)
    if (match === undefined) return `${asset.kind} ${asset.ref.id}@${asset.ref.version} is no longer resolvable`
  }
  return undefined
}

export { LOCAL_QUERY_CONTRACT, contentDigest }
