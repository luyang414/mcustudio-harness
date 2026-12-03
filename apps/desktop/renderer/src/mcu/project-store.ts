import { useSyncExternalStore } from 'react'
import type { ProjectInfo } from '../api'
import type { KnowledgeSkillsView } from '../../../src/knowledge-skills-contract'
import type { ProjectDetailsPatch, ProjectDetailsSaveResult } from '../../../src/project-details'

export interface ProjectData {
  readonly overview: ProjectInfo
  readonly knowledge: KnowledgeSkillsView
}

export type ProjectDataState =
  | { readonly phase: 'loading' }
  | { readonly phase: 'error'; readonly message: string }
  | { readonly phase: 'ready'; readonly data: ProjectData; readonly refreshing?: boolean }

const cache = new Map<string, ProjectData>()
const inflight = new Map<string, { readonly epoch: number; readonly promise: Promise<ProjectData> }>()
let current: ProjectDataState = { phase: 'loading' }
let generation = 0
let invalidation = 0
let abort: AbortController | undefined
const listeners = new Set<() => void>()

function emit(): void {
  for (const listener of listeners) listener()
}

function errorMessage(error: unknown, fallback: string): string {
  return error instanceof Error && error.message !== '' ? error.message : fallback
}

function projectApi() {
  const api = window.mcuDesktop?.mcu
  if (api === undefined) throw new Error('当前桌面版本未提供工程接口。')
  return api
}

function requestKey(root: string, revision: string | null | undefined): string {
  return `${root}\u0000${revision ?? ''}`
}

async function readProject(force: boolean, epoch: number): Promise<ProjectData> {
  const api = projectApi()
  const first = await api.projectInfo()
  const cached = cache.get(first.root)
  if (!force && cached !== undefined && cached.overview.detailsRevision === first.detailsRevision) return cached

  const key = requestKey(first.root, first.detailsRevision)
  const existing = inflight.get(key)
  if (existing !== undefined && existing.epoch === epoch) return existing.promise

  const promise = (async () => {
    const knowledge = await api.knowledgeSkills.list()
    const latest = await api.projectInfo()
    if (latest.root !== first.root || latest.detailsRevision !== first.detailsRevision) {
      throw new Error('工程在读取过程中已切换，请重试。')
    }
    return { overview: latest, knowledge }
  })()
  const entry = { epoch, promise }
  inflight.set(key, entry)
  void promise.finally(() => { if (inflight.get(key) === entry) inflight.delete(key) }).catch(() => undefined)
  return promise
}

/**
 * Drop in-flight reads after a project config or knowledge change. A later refresh
 * must start from the new state instead of joining a read that predates the change.
 */
export function invalidateProjectData(): void {
  invalidation += 1
  abort?.abort()
  abort = undefined
}

/** Load the active project and share one in-flight read across every panel in that project. */
export function refreshProjectData(force = true, clear = false): Promise<void> {
  abort?.abort()
  const controller = new AbortController()
  abort = controller
  const run = ++generation
  const epoch = invalidation
  if (clear || current.phase !== 'ready') {
    current = { phase: 'loading' }
  } else {
    current = { phase: 'ready', data: current.data, refreshing: true }
  }
  emit()
  return readProject(force, epoch).then(data => {
    if (controller.signal.aborted || run !== generation || epoch !== invalidation) return
    cache.set(data.overview.root, data)
    current = { phase: 'ready', data }
    emit()
  }).catch(error => {
    if (controller.signal.aborted || run !== generation || epoch !== invalidation) return
    current = { phase: 'error', message: errorMessage(error, '读取工程失败。') }
    emit()
  })
}

export function refreshProjectKnowledgeLibrary(): void {
  invalidateProjectData()
  cache.clear()
  if (listeners.size > 0) void refreshProjectData()
}

/** Test seam: clear module cache and pending loads. */
export function resetProjectDataForTests(): void {
  abort?.abort()
  abort = undefined
  cache.clear()
  inflight.clear()
  overviewRefreshToken.clear()
  generation += 1
  invalidation += 1
  current = { phase: 'loading' }
}

function globalKnowledgeDigest(view: KnowledgeSkillsView): string {
  return JSON.stringify({
    installed: view.installed
      .map(item => `${item.skillId}\u0000${item.version}\u0000${item.contentFingerprint}`)
      .sort(),
    offline: (view.offlineProjects ?? [])
      .map(project => `${project.opId}\u0000${project.projectRoot}\u0000${globalPins(project.pins)}`)
      .sort(),
    recovery: view.recoveryProblem ?? '',
  })
}

function globalPins(pins: readonly { readonly skillId: string; readonly version: string; readonly contentFingerprint: string }[]): string {
  return pins.map(pin => `${pin.skillId}@${pin.version}:${pin.contentFingerprint}`).sort().join('|')
}

const overviewRefreshToken = new Map<string, number>()
let overviewRefreshSequence = 0

async function refreshProjectOverview(root: string): Promise<void> {
  const token = ++overviewRefreshSequence
  overviewRefreshToken.set(root, token)
  try {
    const overview = await projectApi().projectInfo()
    if (overview.root !== root || overviewRefreshToken.get(root) !== token) return
    const data = cache.get(root)
    if (data === undefined) return
    if (overview.detailsRevision !== data.overview.detailsRevision) {
      // The file changed while candidates were loading. Never pair a newer
      // overview with the older lock: run the full project read instead.
      await refreshProjectData(true)
      return
    }
    const { hardwareTargets: _previous, ...currentOverview } = data.overview
    const nextOverview = {
      ...currentOverview,
      ...(overview.hardwareTargets === undefined ? {} : { hardwareTargets: overview.hardwareTargets }),
    }
    const next: ProjectData = { ...data, overview: nextOverview }
    cache.set(root, next)
    if (current.phase === 'ready' && current.data.overview.root === root) {
      current = { phase: 'ready', data: next }
      emit()
    }
  } catch {
    if (overviewRefreshToken.get(root) === token) {
      // Do not keep stale targets; the next open retries projectInfo + list.
      cache.delete(root)
    }
  }
}

export function updateProjectKnowledge(root: string, knowledge: KnowledgeSkillsView): void {
  // A read that started before this view was published must not overwrite it.
  invalidation += 1
  const data = cache.get(root)
  if (data === undefined) {
    // Without the previous view we cannot tell whether the global install list
    // changed; drop other projects so they reload their own lock and this list.
    for (const key of cache.keys()) if (key !== root) cache.delete(key)
    return
  }
  const globalChanged = globalKnowledgeDigest(data.knowledge) !== globalKnowledgeDigest(knowledge)
  const next = { ...data, knowledge }
  cache.set(root, next)
  if (globalChanged) {
    // installed/, offline registrations and recovery status are user-global while
    // project pins remain per project. Other projects can keep an unchanged config
    // revision, so their cached copy of this global state is stale.
    for (const key of cache.keys()) if (key !== root) cache.delete(key)
    // The installed packages also change the candidate hardware targets in the
    // current project's overview; refetch that without replacing the fresh locks.
    void refreshProjectOverview(root)
  }
  if (current.phase === 'ready' && current.data.overview.root === root) {
    current = { phase: 'ready', data: next }
    emit()
  }
}

export async function saveProjectDetails(input: {
  readonly projectRoot: string
  readonly patch: ProjectDetailsPatch
  readonly detailsRevision?: string | null
}): Promise<ProjectDetailsSaveResult> {
  const api = projectApi()
  const latest = await api.projectInfo()
  if (latest.root !== input.projectRoot) throw new Error('工程已切换，请重新读取工程资料。')
  const saved = await api.saveProjectDetails(input)
  // A read that started before the save must not publish the old details.
  invalidation += 1
  const data = cache.get(input.projectRoot)
  if (data !== undefined) {
    const next: ProjectData = {
      ...data,
      overview: {
        ...data.overview,
        details: saved.hardware === undefined ? {} : { hardware: saved.hardware },
        ...(saved.metadata === undefined ? {} : { metadata: { ...data.overview.metadata, ...saved.metadata } }),
        ...(saved.detailsRevision === undefined ? {} : { detailsRevision: saved.detailsRevision }),
      },
    }
    cache.set(input.projectRoot, next)
    if (current.phase === 'ready' && current.data.overview.root === input.projectRoot) {
      current = { phase: 'ready', data: next }
      emit()
    }
  }
  return saved
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

function snapshot(): ProjectDataState {
  return current
}

export function useProjectData(): ProjectDataState {
  return useSyncExternalStore(subscribe, snapshot, snapshot)
}

/** Test seam: current store snapshot without subscribing. */
export function projectDataSnapshot(): ProjectDataState {
  return current
}
