import type { KnowledgeSkillsView } from '../../src/knowledge-skills-contract.js'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  invalidateProjectData, projectDataSnapshot, refreshProjectData, resetProjectDataForTests, saveProjectDetails, updateProjectKnowledge,
} from '../src/mcu/project-store'

const root = 'C:\\work\\demo'
const knowledge: KnowledgeSkillsView = { installed: [], project: [], targets: [] }

function projectInfo() {
  return {
    root,
    projectId: 'demo',
    details: { hardware: { part: 'DEMO-1', packageName: 'LQFP48' } },
    detailsRevision: null,
  }
}

describe('project data store', () => {
  beforeEach(() => {
    resetProjectDataForTests()
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('shares one knowledge read across concurrent project refreshes', async () => {
    const list = vi.fn(async () => knowledge)
    const read = vi.fn(async () => projectInfo())
    vi.stubGlobal('window', { mcuDesktop: { mcu: { projectInfo: read, knowledgeSkills: { list } } } })

    await Promise.all([refreshProjectData(true, true), refreshProjectData(true, true)])

    expect(list).toHaveBeenCalledTimes(1)
    expect(projectDataSnapshot()).toMatchObject({
      phase: 'ready',
      data: { overview: { root }, knowledge },
    })
  })

  it('updates the shared knowledge view without another fetch', async () => {
    const list = vi.fn(async () => knowledge)
    vi.stubGlobal('window', { mcuDesktop: { mcu: { projectInfo: async () => projectInfo(), knowledgeSkills: { list } } } })
    await refreshProjectData(true, true)
    const next = { ...knowledge, targets: [{ domain: 'mcu', vendor: 'demo', subject: 'demo' }] }

    updateProjectKnowledge(root, next)

    expect(projectDataSnapshot()).toMatchObject({ phase: 'ready', data: { knowledge: next } })
    expect(list).toHaveBeenCalledTimes(1)
  })

  it('does not reuse an in-flight read after project invalidation', async () => {
    let resolveOld!: (value: KnowledgeSkillsView) => void
    const fresh: KnowledgeSkillsView = { ...knowledge, targets: [{ domain: 'mcu', vendor: 'demo', subject: 'fresh' }] }
    const list = vi.fn()
      .mockImplementationOnce(() => new Promise<KnowledgeSkillsView>(resolve => { resolveOld = resolve }))
      .mockResolvedValueOnce(fresh)
    vi.stubGlobal('window', {
      mcuDesktop: { mcu: { projectInfo: async () => projectInfo(), knowledgeSkills: { list } } },
    })

    const oldRefresh = refreshProjectData(true, true)
    await vi.waitFor(() => expect(list).toHaveBeenCalledTimes(1))
    invalidateProjectData()
    await refreshProjectData(true)
    resolveOld(knowledge)
    await oldRefresh

    expect(projectDataSnapshot()).toMatchObject({ phase: 'ready', data: { knowledge: fresh } })
  })

  it('does not let a read started before a shared knowledge update overwrite it', async () => {
    let resolveOld!: (value: KnowledgeSkillsView) => void
    const list = vi.fn()
      .mockResolvedValueOnce(knowledge)
      .mockImplementationOnce(() => new Promise<KnowledgeSkillsView>(resolve => { resolveOld = resolve }))
    vi.stubGlobal('window', {
      mcuDesktop: { mcu: { projectInfo: async () => projectInfo(), knowledgeSkills: { list } } },
    })
    await refreshProjectData(true, true)
    const pending = refreshProjectData(true)
    await vi.waitFor(() => expect(list).toHaveBeenCalledTimes(2))
    const next: KnowledgeSkillsView = { ...knowledge, targets: [{ domain: 'mcu', vendor: 'demo', subject: 'updated' }] }

    updateProjectKnowledge(root, next)
    resolveOld(knowledge)
    await pending

    expect(projectDataSnapshot()).toMatchObject({ phase: 'ready', data: { knowledge: next } })
  })

  it('does not let a read started before a project save overwrite the saved details', async () => {
    let resolveOld!: (value: KnowledgeSkillsView) => void
    const list = vi.fn()
      .mockResolvedValueOnce(knowledge)
      .mockImplementationOnce(() => new Promise<KnowledgeSkillsView>(resolve => { resolveOld = resolve }))
    const saved = { hardware: { part: 'DEMO-2', packageName: 'QFN48' }, detailsRevision: `sha256:${'b'.repeat(64)}` }
    vi.stubGlobal('window', {
      mcuDesktop: {
        mcu: {
          projectInfo: async () => projectInfo(),
          knowledgeSkills: { list },
          saveProjectDetails: async () => saved,
        },
      },
    })
    await refreshProjectData(true, true)
    const pending = refreshProjectData(true)
    await vi.waitFor(() => expect(list).toHaveBeenCalledTimes(2))
    await saveProjectDetails({
      projectRoot: root,
      patch: { hardware: { part: 'DEMO-2', packageName: 'QFN48' } },
    })
    resolveOld(knowledge)
    await pending

    expect(projectDataSnapshot()).toMatchObject({
      phase: 'ready',
      data: { overview: { details: { hardware: saved.hardware }, detailsRevision: saved.detailsRevision } },
    })
  })

  it('refreshes saved project metadata without losing the detected project information', async () => {
    const metadata = { toolchain: 'IAR', sdkVersion: '1.1.4' }
    const detected = { library: 'HAL' }
    const saved = { metadata, detailsRevision: 'r2' }
    const write = vi.fn(async () => saved)
    vi.stubGlobal('window', { mcuDesktop: { mcu: {
      projectInfo: async () => ({ ...projectInfo(), metadata: detected, detailsRevision: 'r1' }),
      knowledgeSkills: { list: async () => knowledge },
      saveProjectDetails: write,
    } } })

    await refreshProjectData(true, true)
    const input = { projectRoot: root, patch: { project: metadata }, detailsRevision: 'r1' }
    await saveProjectDetails(input)

    expect(write).toHaveBeenCalledWith(input)
    expect(projectDataSnapshot()).toMatchObject({
      phase: 'ready', data: { overview: { metadata: { ...detected, ...metadata }, detailsRevision: 'r2' }, knowledge },
    })
  })

  it('invalidates other project caches when the global install list changes', async () => {
    let activeRoot = 'C:\\work\\one'
    let installedAvailable = false
    const installed = [{
      skillId: 'kb-mcu-demo-demo', version: '0.1.0', contentFingerprint: `sha256:${'c'.repeat(64)}`,
      pinned: false, installedAt: '2026-01-01T00:00:00.000Z',
    }]
    const list = vi.fn(async () => ({
      installed: installedAvailable ? installed : [],
      project: [],
      targets: [],
    }))
    vi.stubGlobal('window', {
      mcuDesktop: { mcu: { projectInfo: async () => ({ ...projectInfo(), root: activeRoot }), knowledgeSkills: { list } } },
    })
    await refreshProjectData(true, true)
    activeRoot = 'C:\\work\\two'
    await refreshProjectData(true, true)
    installedAvailable = true
    updateProjectKnowledge(activeRoot, { installed, project: [], targets: [] })

    activeRoot = root
    await refreshProjectData(false)
    expect(list).toHaveBeenCalledTimes(3)
    expect(projectDataSnapshot()).toMatchObject({ phase: 'ready', data: { knowledge: { installed } } })
  })

  it('refreshes current hardware targets when the install list changes', async () => {
    let hardwareTargets = [{ skillId: 'kb-mcu-old-old', version: '0.1.0', contentFingerprint: `sha256:${'1'.repeat(64)}`, part: 'OLD', packageName: 'LQFP48' }]
    const read = vi.fn(async () => ({ ...projectInfo(), hardwareTargets }))
    vi.stubGlobal('window', {
      mcuDesktop: { mcu: { projectInfo: read, knowledgeSkills: { list: async () => knowledge } } },
    })
    await refreshProjectData(true, true)
    hardwareTargets = [{ skillId: 'kb-mcu-new-new', version: '0.1.0', contentFingerprint: `sha256:${'2'.repeat(64)}`, part: 'NEW', packageName: 'QFN48' }]

    updateProjectKnowledge(root, {
      installed: [{
        skillId: 'kb-mcu-new-new', version: '0.1.0', contentFingerprint: `sha256:${'d'.repeat(64)}`,
        pinned: false, installedAt: '2026-01-01T00:00:00.000Z',
      }],
      project: [],
      targets: [],
    })

    await vi.waitFor(() => expect(projectDataSnapshot()).toMatchObject({
      phase: 'ready',
      data: { overview: { hardwareTargets }, knowledge: { installed: [expect.objectContaining({ skillId: 'kb-mcu-new-new' })] } },
    }))
  })

  it('does not let a late candidate refresh overwrite saved project details', async () => {
    const oldHardware = { part: 'DEMO-1', packageName: 'LQFP48' }
    const savedHardware = { part: 'DEMO-2', packageName: 'QFN48' }
    const oldTargets = [{ skillId: 'kb-mcu-old-old', version: '0.1.0', contentFingerprint: `sha256:${'3'.repeat(64)}`, part: 'OLD', packageName: 'LQFP48' }]
    const newTargets = [{ skillId: 'kb-mcu-new-new', version: '0.1.0', contentFingerprint: `sha256:${'4'.repeat(64)}`, part: 'NEW', packageName: 'QFN48' }]
    let detailsRevision: string | null = 'r1'
    let details = { hardware: oldHardware }
    let hardwareTargets = oldTargets
    let helperPending = false
    let resolveHelper: ((value: unknown) => void) | undefined
    const read = vi.fn(async () => {
      if (helperPending) {
        helperPending = false
        return new Promise(resolve => { resolveHelper = resolve })
      }
      return { ...projectInfo(), details, detailsRevision, hardwareTargets }
    })
    const list = vi.fn(async () => knowledge)
    vi.stubGlobal('window', {
      mcuDesktop: {
        mcu: {
          projectInfo: read,
          knowledgeSkills: { list },
          saveProjectDetails: async () => ({ ...savedHardware, detailsRevision: 'r2' }),
        },
      },
    })
    await refreshProjectData(true, true)
    helperPending = true
    updateProjectKnowledge(root, {
      installed: [{
        skillId: 'kb-mcu-new-new', version: '0.1.0', contentFingerprint: `sha256:${'e'.repeat(64)}`,
        pinned: false, installedAt: '2026-01-01T00:00:00.000Z',
      }],
      project: [],
      targets: [],
    })
    await vi.waitFor(() => expect(resolveHelper).toBeDefined())
    details = { hardware: savedHardware }
    detailsRevision = 'r2'
    await saveProjectDetails({ projectRoot: root, patch: { hardware: savedHardware } })
    hardwareTargets = newTargets
    resolveHelper!({ ...projectInfo(), details: { hardware: oldHardware }, detailsRevision: 'r1', hardwareTargets: newTargets })

    await vi.waitFor(() => expect(projectDataSnapshot()).toMatchObject({
      phase: 'ready',
      data: {
        overview: {
          details: { hardware: savedHardware },
          detailsRevision: 'r2',
          hardwareTargets: newTargets,
        },
      },
    }))
  })

  it('reloads the lock when candidates arrive with a new config revision', async () => {
    let detailsRevision = 'r1'
    let listed = knowledge
    let helperPending = false
    let resolveHelper: ((value: unknown) => void) | undefined
    const read = vi.fn(async () => {
      if (helperPending) {
        helperPending = false
        return new Promise(resolve => { resolveHelper = resolve })
      }
      return { ...projectInfo(), detailsRevision }
    })
    const list = vi.fn(async () => listed)
    vi.stubGlobal('window', {
      mcuDesktop: { mcu: { projectInfo: read, knowledgeSkills: { list } } },
    })
    await refreshProjectData(true, true)
    helperPending = true
    updateProjectKnowledge(root, {
      installed: [{
        skillId: 'kb-mcu-new-new', version: '0.1.0', contentFingerprint: `sha256:${'f'.repeat(64)}`,
        pinned: false, installedAt: '2026-01-01T00:00:00.000Z',
      }],
      project: [],
      targets: [],
    })
    await vi.waitFor(() => expect(resolveHelper).toBeDefined())
    detailsRevision = 'r2'
    listed = { ...knowledge, targets: [{ domain: 'mcu', vendor: 'demo', subject: 'fresh-lock' }] }
    resolveHelper!({ ...projectInfo(), detailsRevision: 'r2' })

    await vi.waitFor(() => expect(projectDataSnapshot()).toMatchObject({
      phase: 'ready',
      data: { overview: { detailsRevision: 'r2' }, knowledge: listed },
    }))
    expect(list).toHaveBeenCalledTimes(2)
  })

  it('rejects a project refresh that changed while knowledge was loading', async () => {
    let reads = 0
    const read = vi.fn(async () => {
      reads += 1
      return { ...projectInfo(), root: reads === 1 ? root : 'C:\\work\\other' }
    })
    vi.stubGlobal('window', {
      mcuDesktop: { mcu: { projectInfo: read, knowledgeSkills: { list: async () => knowledge } } },
    })

    await refreshProjectData(true, true)

    expect(projectDataSnapshot()).toMatchObject({ phase: 'error', message: expect.stringContaining('已切换') })
  })
})
