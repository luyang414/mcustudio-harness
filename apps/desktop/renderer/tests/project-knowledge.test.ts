import type { ProjectKnowledgeChoice, ProjectKnowledgeView } from '@agent-desktop/desktop-protocol'
import { describe, expect, it, vi } from 'vitest'
import { createProjectKnowledgeActions, type ProjectKnowledgeState } from '../src/mcu/ProjectKnowledgeCard'

const projectRoot = 'D:\\firmware\\sensor'
const current: ProjectKnowledgeChoice = {
  catalogKey: 'entry-v1', id: 'puya.py32f072e', version: '1.0.0', contentFingerprint: `sha256:${'a'.repeat(64)}`,
  part: 'PY32F072E', packageDefinitionId: 'LQFP64', instance: 'MCU',
}
const next: ProjectKnowledgeChoice = {
  ...current, catalogKey: 'entry-v2', version: '2.0.0', contentFingerprint: `sha256:${'b'.repeat(64)}`,
}
const bound: ProjectKnowledgeView = { status: 'bound', revision: 7, binding: current, choices: [current, next] }
const unbound: ProjectKnowledgeView = { status: 'unbound', revision: null, choices: [next] }
const saved: ProjectKnowledgeView = { status: 'bound', revision: 8, binding: next, choices: [current, next] }

function setup(view: ProjectKnowledgeView = bound) {
  const abort = new AbortController()
  const api = {
    projectKnowledge: vi.fn<() => Promise<ProjectKnowledgeView>>().mockResolvedValue(view),
    setProjectKnowledge: vi.fn<(input: { projectRoot: string; expectedRevision: number | null; catalogKey: string }) => Promise<ProjectKnowledgeView>>().mockResolvedValue(saved),
  }
  const render = vi.fn<(state: ProjectKnowledgeState) => void>()
  const actions = createProjectKnowledgeActions(projectRoot, api, abort.signal, render)
  return { actions, api, abort, render }
}

function pendingResponse() {
  let resolve!: (view: ProjectKnowledgeView) => void
  const promise = new Promise<ProjectKnowledgeView>(complete => { resolve = complete })
  return { promise, resolve }
}

describe('工程知识版本', () => {
  it.each([unbound, bound])('submits the reviewed catalog key and revision only on confirmation ($status)', async view => {
    const { actions, api, render } = setup(view)
    await actions.load()
    actions.select('entry-v2')
    actions.review()
    expect(render).toHaveBeenLastCalledWith({ phase: 'confirming', view, next })
    expect(api.setProjectKnowledge).not.toHaveBeenCalled()

    await Promise.all([actions.save(), actions.save()])
    expect(api.setProjectKnowledge).toHaveBeenCalledExactlyOnceWith({ projectRoot, expectedRevision: view.revision, catalogKey: 'entry-v2' })
    expect(render).toHaveBeenLastCalledWith(expect.objectContaining({ phase: 'ready', view: saved }))
  })

  it('cancelling the review discards confirmation and keeps the current binding', async () => {
    const { actions, api, render } = setup()
    await actions.load()
    actions.select('entry-v2')
    actions.review()
    actions.cancel()
    await actions.save()
    expect(api.setProjectKnowledge).not.toHaveBeenCalled()
    expect(render).toHaveBeenLastCalledWith(expect.objectContaining({ phase: 'ready', view: bound }))
  })

  it.each(['invalid', 'unavailable'] as const)('keeps a %s view read-only even if choices are present', async status => {
    const view = { ...bound, status, problem: '绑定服务不可用' }
    const { actions, api, render } = setup(view)
    await actions.load()
    actions.select('entry-v2')
    actions.review()
    await actions.save()
    expect(api.setProjectKnowledge).not.toHaveBeenCalled()
    expect(render).toHaveBeenLastCalledWith(expect.objectContaining({ phase: 'ready', view }))
  })

  it('keeps an existing binding read-only when its identity cannot be shown in the review', async () => {
    const view: ProjectKnowledgeView = { status: 'bound', revision: 7, choices: [next] }
    const { actions, api, render } = setup(view)
    await actions.load()
    actions.select('entry-v2')
    actions.review()
    await actions.save()
    expect(api.setProjectKnowledge).not.toHaveBeenCalled()
    expect(render).toHaveBeenLastCalledWith(expect.objectContaining({ phase: 'ready', view }))
  })

  it('reports a read failure without presenting the project as unbound', async () => {
    const { actions, api, render } = setup()
    api.projectKnowledge.mockRejectedValueOnce(new Error('workspace unavailable'))
    await actions.load()
    expect(render).toHaveBeenLastCalledWith({ phase: 'error', message: expect.stringContaining('workspace unavailable') })
    await actions.load()
    expect(render).toHaveBeenLastCalledWith(expect.objectContaining({ phase: 'ready', view: bound }))
  })

  it('ignores a previous project read that finishes after leaving that project', async () => {
    const { actions, api, abort, render } = setup()
    const response = pendingResponse()
    api.projectKnowledge.mockReturnValueOnce(response.promise)
    const loading = actions.load()
    abort.abort()
    render.mockClear()
    response.resolve(bound)
    await loading
    expect(render).not.toHaveBeenCalled()
  })

  it('ignores a previous project save result and rejects further actions after leaving', async () => {
    const { actions, api, abort, render } = setup()
    const response = pendingResponse()
    api.setProjectKnowledge.mockReturnValueOnce(response.promise)
    await actions.load()
    actions.select('entry-v2')
    actions.review()
    const saving = actions.save()
    abort.abort()
    render.mockClear()
    response.resolve(saved)
    await saving
    await actions.load()
    expect(render).not.toHaveBeenCalled()
    expect(api.projectKnowledge).toHaveBeenCalledTimes(1)
  })

  it('shows a rejected save and requires reloading before a new confirmation', async () => {
    const { actions, api, render } = setup()
    await actions.load()
    actions.select('entry-v2')
    actions.review()
    api.setProjectKnowledge.mockRejectedValueOnce(new Error('revision conflict'))
    await actions.save()
    expect(render).toHaveBeenLastCalledWith({ phase: 'error', message: expect.stringContaining('revision conflict') })

    actions.review()
    await actions.save()
    expect(api.setProjectKnowledge).toHaveBeenCalledTimes(1)
    api.projectKnowledge.mockResolvedValueOnce(saved)
    await actions.load()
    expect(render).toHaveBeenLastCalledWith(expect.objectContaining({ phase: 'ready', view: saved }))
  })

  it('keeps the authoritative current binding when the response fails to confirm the selected version', async () => {
    const { actions, api, render } = setup()
    const differentTarget = { ...saved, binding: { ...next, packageDefinitionId: 'QFN48' } }
    await actions.load()
    actions.select('entry-v2')
    actions.review()
    api.setProjectKnowledge.mockResolvedValueOnce(differentTarget)
    await actions.save()
    expect(render).toHaveBeenLastCalledWith(expect.objectContaining({ phase: 'ready', view: differentTarget, message: expect.any(String) }))
  })

  it('registers a detected part and auto-binds the only matching version', async () => {
    const abort = new AbortController()
    const choice: ProjectKnowledgeChoice = { ...next, catalogKey: 'entry-detected', part: 'PY32F072xB' }
    const detected: ProjectKnowledgeView = {
      status: 'unbound', revision: null, choices: [choice], detected: { part: 'PY32F072xB', source: 'keil-device' },
    }
    const listed: ProjectKnowledgeView = { status: 'unbound', revision: null, choices: [choice] }
    const boundView: ProjectKnowledgeView = { status: 'bound', revision: 1, binding: choice, choices: [choice] }
    const api = {
      projectKnowledge: vi.fn<() => Promise<ProjectKnowledgeView>>()
        .mockResolvedValueOnce(detected)
        .mockResolvedValueOnce(listed),
      setProjectKnowledge: vi.fn<(input: { projectRoot: string; expectedRevision: number | null; catalogKey: string }) => Promise<ProjectKnowledgeView>>()
        .mockResolvedValueOnce(boundView),
    }
    const register = vi.fn<(part: string) => Promise<void>>().mockResolvedValue(undefined)
    const render = vi.fn<(state: ProjectKnowledgeState) => void>()
    const actions = createProjectKnowledgeActions(projectRoot, api, abort.signal, render, register)

    await actions.load()
    await actions.registerDetected()

    expect(register).toHaveBeenCalledExactlyOnceWith('PY32F072xB')
    expect(api.setProjectKnowledge).toHaveBeenCalledExactlyOnceWith({
      projectRoot, expectedRevision: null, catalogKey: 'entry-detected',
    })
    expect(render).toHaveBeenLastCalledWith({ phase: 'ready', view: boundView, catalogKey: '' })
  })
})
