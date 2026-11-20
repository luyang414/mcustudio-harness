/**
 * 知识调用历史：保存原回执与发起会话归属，并支持在核对资产/快照/执行环境后重放。
 *
 * 历史只追加（JSONL），读取按会话过滤；`record` 里的 `release`、`assets`、`binding`
 * 与 `receipt` 都是当时的事实，不随后续安装或切换改写。重放不覆盖原记录：对不上原
 * 执行环境时返回 `execution_profile_unavailable`，对不上资产或快照时返回对应缺口。
 */
import { createHash } from 'node:crypto'
import { appendFileSync, existsSync, mkdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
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
  return value as unknown as KnowledgeHistoryRecord
}

/** 追加一条调用记录；历史写入失败不回滚已发布回执，但也不伪造记录。 */
export function appendRecord(hostRoot: string, workspaceId: string, record: KnowledgeHistoryRecord): void {
  const file = historyFile(hostRoot, workspaceId, record.session_id)
  mkdirSync(join(hostRoot, 'history', workspaceId), { recursive: true })
  appendFileSync(file, `${JSON.stringify(record)}\n`, { encoding: 'utf8', mode: 0o600 })
}

/** 读取某会话的历史（由旧到新）；损坏行跳过，历史不是授权来源。 */
export function readRecords(hostRoot: string, workspaceId: string, sessionId: string): readonly KnowledgeHistoryRecord[] {
  const file = historyFile(hostRoot, workspaceId, sessionId)
  if (!existsSync(file)) return []
  try {
    if (statSync(file).size > MAX_HISTORY_BYTES) return []
    const lines = readFileSync(file, 'utf8').split('\n')
    const records: KnowledgeHistoryRecord[] = []
    for (const line of lines) {
      if (line.trim() === '') continue
      try {
        const decoded = decodeRecord(JSON.parse(line) as unknown)
        if (decoded !== undefined) records.push(decoded)
      } catch { /* 单行损坏不影响其它记录 */ }
    }
    return records.slice(-MAX_HISTORY_RECORDS)
  } catch {
    return []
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
