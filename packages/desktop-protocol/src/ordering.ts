/** main 侧的快照合并规则：按 (hostInstanceId, seq) 接受或丢弃推送。 */

import type { EventFrame } from './frames.js'

export interface HostCursor {
  /** 尚未握手时为 undefined；握手后固定为当前实例。 */
  readonly hostInstanceId: string | undefined
  /** 最近一次接受的 seq；初始为 -1，因此第一帧可以是 0。 */
  readonly seq: number
}

export const INITIAL_HOST_CURSOR: HostCursor = { hostInstanceId: undefined, seq: -1 }

/** 每次 fork 都换实例并重置游标：新实例的 seq 从 0 重新开始，必须能被接受。 */
export function beginHostInstance(hostInstanceId: string): HostCursor {
  return { hostInstanceId, seq: -1 }
}

export type EventDecision =
  | { readonly accept: true; readonly gap: boolean; readonly cursor: HostCursor }
  | { readonly accept: false; readonly reason: 'stale-instance' | 'stale-seq' }

export function decideHostEvent(cursor: HostCursor, frame: EventFrame): EventDecision {
  if (cursor.hostInstanceId !== undefined && cursor.hostInstanceId !== frame.hostInstanceId) {
    return { accept: false, reason: 'stale-instance' }
  }
  if (frame.seq <= cursor.seq) {
    return { accept: false, reason: 'stale-seq' }
  }
  return {
    accept: true,
    gap: frame.seq > cursor.seq + 1,
    cursor: { hostInstanceId: frame.hostInstanceId, seq: frame.seq },
  }
}
