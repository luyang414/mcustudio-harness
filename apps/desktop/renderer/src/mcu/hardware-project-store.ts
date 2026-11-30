import type { HardwareViews } from '../../../src/hardware-views-contract.js'
import type { HardwarePageTab } from './model/hardware-page-model'

export interface HardwareProjectFilters {
  readonly query: string
  readonly signal: string
}

export interface HardwareProjectUiState extends HardwareProjectFilters {
  readonly tab: HardwarePageTab
}

const EMPTY_FILTERS: HardwareProjectFilters = { query: '', signal: '' }
const EMPTY_UI: HardwareProjectUiState = { ...EMPTY_FILTERS, tab: 'pins' }

const views = new Map<string, HardwareViews>()
const ui = new Map<string, HardwareProjectUiState>()
const inflight = new Map<string, { readonly id: number; readonly generation: number; readonly promise: Promise<HardwareViews> }>()
const latestRevision = new Map<string, string>()
const requestGeneration = new Map<string, number>()
let sequence = 0

function viewKey(root: string, revision: string | null | undefined): string {
  return `${root}\u0000${revision ?? ''}`
}

function revisionText(revision: string | null | undefined): string {
  return revision ?? ''
}

/** Cached hardware view for the exact project config revision; a lock change uses a new key. */
export function cachedHardwareView(root: string, revision: string | null | undefined): HardwareViews | undefined {
  return views.get(viewKey(root, revision))
}

export function hardwareProjectUi(root: string): HardwareProjectUiState {
  return ui.get(root) ?? EMPTY_UI
}

export function updateHardwareProjectFilters(root: string, patch: Partial<HardwareProjectFilters>): HardwareProjectUiState {
  const current = hardwareProjectUi(root)
  const next = { ...current, ...patch }
  ui.set(root, next)
  return next
}

export function updateHardwareProjectTab(root: string, tab: HardwarePageTab): HardwareProjectUiState {
  const current = hardwareProjectUi(root)
  const next = { ...current, tab }
  ui.set(root, next)
  return next
}

/**
 * Read one project's hardware view. Normal mounts share an in-flight read; a manual
 * reload (`force`) starts a new one and makes the older response unable to cache.
 */
export function loadHardwareProjectView(root: string, revision: string | null | undefined, force = false): Promise<HardwareViews> {
  const cached = cachedHardwareView(root, revision)
  if (!force && cached !== undefined) return Promise.resolve(cached)
  const key = viewKey(root, revision)
  const existing = inflight.get(key)
  const generation = requestGeneration.get(root) ?? 0
  if (!force && existing !== undefined && existing.generation === generation) return existing.promise
  const api = window.mcuDesktop?.mcu?.hardware
  if (api === undefined) return Promise.reject(new Error('当前桌面版本未提供硬件视图接口。'))
  const id = ++sequence
  const nextGeneration = generation + 1
  requestGeneration.set(root, nextGeneration)
  latestRevision.set(root, revisionText(revision))
  const promise = api.projectViews(root).then(view => {
    if (view.source !== 'project' || view.projectRoot !== root) {
      if (inflight.get(key)?.id === id) inflight.delete(key)
      throw new Error('硬件视图回执不属于当前工程，已丢弃。')
    }
    if (latestRevision.get(root) !== revisionText(revision) || inflight.get(key)?.id !== id) {
      if (inflight.get(key)?.id === id) inflight.delete(key)
      throw new Error('硬件视图已过期，请重试。')
    }
    inflight.delete(key)
    // Only keep the newest revision for a project; older revisions are unreachable
    // after the config watcher reports the change.
    for (const oldKey of views.keys()) {
      if (oldKey.startsWith(`${root}\u0000`)) views.delete(oldKey)
    }
    views.set(key, view)
    return view
  }, error => {
    if (inflight.get(key)?.id === id) inflight.delete(key)
    throw error
  })
  inflight.set(key, { id, generation: nextGeneration, promise })
  return promise
}

/** Test seam: clear cached views, pending reads and per-project UI state. */
export function resetHardwareProjectStoreForTests(): void {
  views.clear()
  ui.clear()
  inflight.clear()
  latestRevision.clear()
  requestGeneration.clear()
  sequence += 1
}
