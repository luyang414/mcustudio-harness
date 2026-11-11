/** 事件 schema 版本链：单调整数 + 相邻升级器；未知类型显式拒绝。 */

import { EventStoreError, SEMANTIC_EVENT_TYPES, type SemanticEvent } from './types.js'

/** 当前写入版本。v1 为引入 schemaVersion 之前的历史日志。 */
export const CURRENT_EVENT_SCHEMA_VERSION = 2

/** 线上存储形态：v1 没有 schemaVersion，其余字段与当前一致。 */
export type StoredEvent = Record<string, unknown> & {
  schemaVersion?: unknown
  type?: unknown
  ignorable?: unknown
}

const EVENT_TYPES = new Set<string>(SEMANTIC_EVENT_TYPES)

/**
 * 相邻升级器：键 n 表示把版本 n 升到 n+1。
 * 只允许登记真正发生语义变化的步骤；缺任何一步都显式失败，不允许"跳版本"。
 */
const UPGRADERS: Readonly<Record<number, (event: StoredEvent) => StoredEvent>> = {
  1: (event) => ({ ...event, schemaVersion: 2 }),
}

function readVersion(event: StoredEvent): number {
  if (event.schemaVersion === undefined) return 1
  const version = event.schemaVersion
  if (typeof version !== 'number' || !Number.isInteger(version) || version < 1) {
    throw new EventStoreError('schema-invalid', `invalid schemaVersion: ${String(version)}`)
  }
  return version
}

function assertIgnorable(value: unknown): asserts value is string[] | undefined {
  if (value === undefined) return
  if (!Array.isArray(value) || value.some((item) => typeof item !== 'string' || item.trim() === '')) {
    throw new EventStoreError('schema-invalid', 'ignorable must be a non-empty string array')
  }
  if (new Set(value).size !== value.length) {
    throw new EventStoreError('schema-invalid', 'ignorable must not contain duplicates')
  }
}

/**
 * 把任意版本的存储事件升到当前版本，并校验类型与忽略字段。
 * 升级只发生在内存中；磁盘上的旧行永不改写（旧日志逐字节不变）。
 */
export function upgradeStoredEvent(raw: StoredEvent): SemanticEvent {
  const version = readVersion(raw)
  if (version > CURRENT_EVENT_SCHEMA_VERSION) {
    throw new EventStoreError(
      'unsupported-version',
      `event schemaVersion ${version} is newer than supported ${CURRENT_EVENT_SCHEMA_VERSION}`,
    )
  }
  let current = raw
  for (let step = version; step < CURRENT_EVENT_SCHEMA_VERSION; step += 1) {
    const upgrader = UPGRADERS[step]
    if (upgrader === undefined) {
      throw new EventStoreError('missing-upgrader', `no upgrader registered for event schema v${step}`)
    }
    current = upgrader(current)
  }
  if (typeof current.type !== 'string' || !EVENT_TYPES.has(current.type)) {
    throw new EventStoreError('unknown-event-type', `unknown event type: ${String(current.type)}`)
  }
  assertIgnorable(current.ignorable)
  return current as unknown as SemanticEvent
}
