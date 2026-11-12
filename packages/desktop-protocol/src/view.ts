/** renderer 读取的只读视图：只按 `viewRevision` 合并，`seq` 留在 main ↔ Host。 */

import {
  child,
  enumAt,
  fail,
  guard,
  idAt,
  intAt,
  optionalAt,
  presentAt,
  recordAt,
  unwrap,
  type Result,
} from './validation.js'
import { parseSnapshot, type SnapshotV1 } from './snapshot.js'

export const CONNECTION_STATES = ['starting', 'connected', 'disconnected'] as const

export type ConnectionState = (typeof CONNECTION_STATES)[number]

export interface HostRef {
  readonly pid: number
}

export interface DesktopView {
  readonly viewRevision: number
  readonly connection: ConnectionState
  readonly hostInstanceId?: string
  readonly host?: HostRef
  /** 只有 `connected` 时才带可操作快照；断开后由 renderer 自行保留上次展示。 */
  readonly snapshot?: SnapshotV1
}

export function parseDesktopView(value: unknown, path = 'view'): Result<DesktopView> {
  return guard(() => {
    const record = recordAt(value, path)
    const connection = enumAt(
      presentAt(record, 'connection', path),
      child(path, 'connection'),
      CONNECTION_STATES,
    )
    const hostInstanceId = optionalAt(record['hostInstanceId'], child(path, 'hostInstanceId'), idAt)
    const host = optionalAt(record['host'], child(path, 'host'), (entry, entryPath) => {
      const view = recordAt(entry, entryPath)
      return { pid: intAt(presentAt(view, 'pid', entryPath), child(entryPath, 'pid'), { min: 1 }) }
    })
    const snapshot = optionalAt(record['snapshot'], child(path, 'snapshot'), (entry, entryPath) =>
      unwrap(parseSnapshot(entry, entryPath)),
    )
    if (connection !== 'connected' && snapshot !== undefined) {
      fail(child(path, 'snapshot'), 'only allowed when connected')
    }
    return {
      viewRevision: intAt(presentAt(record, 'viewRevision', path), child(path, 'viewRevision'), {
        min: 0,
      }),
      connection,
      ...(hostInstanceId === undefined ? {} : { hostInstanceId }),
      ...(host === undefined ? {} : { host }),
      ...(snapshot === undefined ? {} : { snapshot }),
    }
  })
}

export type ViewDecision =
  | { readonly accept: true }
  | { readonly accept: false; readonly reason: 'stale-revision' }

/** 只比较 `viewRevision`；相等或更小的视图一律丢弃，避免旧读取覆盖断开通知。 */
export function decideView(previous: DesktopView | undefined, next: DesktopView): ViewDecision {
  if (previous === undefined) return { accept: true }
  return next.viewRevision > previous.viewRevision
    ? { accept: true }
    : { accept: false, reason: 'stale-revision' }
}
