/** 只读视图 store：renderer 只按 viewRevision 合并，不比较 Host 的 seq。 */

import { useSyncExternalStore } from 'react'
import { decideView, type DesktopView, type SnapshotV1 } from '@agent-desktop/desktop-protocol'
import type { McuDesktopApi } from '../api'
import { bindDesktopView } from '../adapters/desktop-client/binding'

interface ViewState {
  readonly view?: DesktopView
  readonly offlineTaskSnapshot?: SnapshotV1
}

let current: ViewState = {}
const listeners = new Set<() => void>()

function notify(): void {
  for (const listener of Array.from(listeners)) listener()
}

/** 初次读取与推送共用同一条规则：旧 revision 一律丢弃。 */
export function publish(next: DesktopView): void {
  const previous = current.view
  if (!decideView(previous, next).accept) return
  const last = previous?.snapshot ?? current.offlineTaskSnapshot
  const offline = next.connection === 'disconnected' && next.hostInstanceId === previous?.hostInstanceId
    && last?.session.mode !== 'coding' ? last : undefined
  current = { view: next, ...(offline === undefined ? {} : { offlineTaskSnapshot: offline }) }
  notify()
}

export function bindView(api: McuDesktopApi): () => void {
  return bindDesktopView(api, {
    accept: publish,
    reportError: () => publish({ viewRevision: 0, connection: 'disconnected' }),
  }).dispose
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export function useView(): ViewState {
  return useSyncExternalStore(subscribe, () => current)
}
