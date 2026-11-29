import type {
  KnowledgeSkillAuthorizeInput, KnowledgeSkillPinInput, KnowledgeSkillRemoveInput, KnowledgeSkillView, KnowledgeSkillsView,
} from '../../src/knowledge-skills-contract.js'
import { describe, expect, it, vi } from 'vitest'
import { createKnowledgeSkillsActions, type KnowledgeSkillsState } from '../src/mcu/ProjectKnowledgeSkillsCard'

const projectRoot = 'D:\\firmware\\sensor'
const skill: KnowledgeSkillView = {
  skillId: 'kb-mcu-demo-demo',
  version: '0.1.0',
  title: 'Demo MCU',
  contentFingerprint: `sha256:${'a'.repeat(64)}`,
  packageId: 'demo.mcu',
  domain: 'mcu',
  target: { kind: 'mcu-series', vendor: 'demo', series: 'DEMO', parts: ['DEMO-1'] },
  capabilities: ['usart'],
  license: 'Demo license',
  distribution: 'local_only',
  integrity: 'docs-only',
  documentsAuthorized: true,
  executeAuthorized: false,
  reviewed: true,
  pinned: false,
  installedAt: '2026-11-29T00:00:00.000Z',
}
const view: KnowledgeSkillsView = { installed: [skill], project: [], targets: [] }
const pinned: KnowledgeSkillsView = { ...view, project: [{ skillId: skill.skillId, version: skill.version, contentFingerprint: skill.contentFingerprint }] }
const authorized: KnowledgeSkillsView = { ...view, installed: [{ ...skill, executeAuthorized: true }] }

function setup(initial: KnowledgeSkillsView = view, confirm = vi.fn(() => true)) {
  const abort = new AbortController()
  const client = {
    list: vi.fn(async () => initial),
    installDirectory: vi.fn(async () => initial),
    installZip: vi.fn(async () => initial as KnowledgeSkillsView | null),
    pin: vi.fn(async (_input: KnowledgeSkillPinInput) => pinned),
    unpin: vi.fn(async (_input: { readonly projectRoot: string; readonly skillId: string }) => view),
    authorize: vi.fn(async (_input: KnowledgeSkillAuthorizeInput) => authorized),
    remove: vi.fn(async (_input: KnowledgeSkillRemoveInput) => ({ ...view, installed: [] })),
    forgetOfflineProject: vi.fn(async (_input: { projectRoot: string; opId: string }) => view as KnowledgeSkillsView | null),
  }
  const render = vi.fn<(state: KnowledgeSkillsState) => void>()
  const actions = createKnowledgeSkillsActions(projectRoot, { knowledgeSkills: client }, abort.signal, render, confirm)
  return { actions, client, abort, render }
}

describe('项目知识库 Skill 管理', () => {
  it('requests removal only for an offline registration returned by the Host', async () => {
    const offline = { opId: 'known-reference', projectRoot: 'E:\\offline', pins: pinned.project }
    const { actions, client, render } = setup({ ...view, offlineProjects: [offline] })
    await actions.load()
    await actions.forgetOfflineProject('unknown-reference')
    expect(client.forgetOfflineProject).not.toHaveBeenCalled()
    await actions.forgetOfflineProject(offline.opId)
    expect(client.forgetOfflineProject).toHaveBeenCalledExactlyOnceWith({ projectRoot, opId: offline.opId })
    expect(render).toHaveBeenLastCalledWith(expect.objectContaining({ phase: 'ready', view }))
  })
  it('读取本机安装和工程锁定', async () => {
    const { actions, render } = setup()
    await actions.load()
    expect(render).toHaveBeenLastCalledWith({ phase: 'ready', view })
  })

  it('锁定版本时只提交工程、版本和指纹', async () => {
    const { actions, client, render } = setup()
    await actions.load()
    await actions.pin(skill)
    expect(client.pin).toHaveBeenCalledExactlyOnceWith({
      projectRoot, skillId: skill.skillId, version: skill.version, contentFingerprint: skill.contentFingerprint,
    })
    expect(render).toHaveBeenLastCalledWith(expect.objectContaining({ phase: 'ready', view: pinned, notice: '已锁定到当前工程。' }))
  })

  it('解除工程锁定', async () => {
    const { actions, client, render } = setup(pinned)
    await actions.load()
    await actions.unpin(skill)
    expect(client.unpin).toHaveBeenCalledExactlyOnceWith({ projectRoot, skillId: skill.skillId })
    expect(render).toHaveBeenLastCalledWith(expect.objectContaining({ phase: 'ready', view, notice: '已解除当前工程锁定。' }))
  })

  it('没有受信审阅时不调用执行授权', async () => {
    const unreviewed = { ...view, installed: [{ ...skill, reviewed: false }] }
    const { actions, client, render } = setup(unreviewed)
    await actions.load()
    await actions.authorize(unreviewed.installed[0]!, true)
    expect(client.authorize).not.toHaveBeenCalled()
    expect(render).toHaveBeenLastCalledWith(expect.objectContaining({
      phase: 'ready', error: expect.stringContaining('没有受信审阅记录'),
    }))
  })

  it('受信审阅命中且用户确认后才授权执行', async () => {
    const confirm = vi.fn(() => false)
    const { actions, client, render } = setup(view, confirm)
    await actions.load()
    await actions.authorize(skill, true)
    expect(confirm).toHaveBeenCalledOnce()
    expect(client.authorize).not.toHaveBeenCalled()

    confirm.mockReturnValue(true)
    await actions.authorize(skill, true)
    expect(client.authorize).toHaveBeenCalledExactlyOnceWith({
      projectRoot, skillId: skill.skillId, version: skill.version, contentFingerprint: skill.contentFingerprint, execute: true,
    })
    expect(render).toHaveBeenLastCalledWith(expect.objectContaining({ phase: 'ready', view: authorized }))
  })

  it('binds document revocation to the shown fingerprint without changing execution authorization', async () => {
    const { actions, client } = setup(authorized)
    await actions.load()
    await actions.authorizeDocuments(authorized.installed[0]!, false)
    expect(client.authorize).toHaveBeenCalledExactlyOnceWith({
      projectRoot, skillId: skill.skillId, version: skill.version, contentFingerprint: skill.contentFingerprint, documents: false,
    })
  })

  it('工程仍锁定时拒绝从本机移除', async () => {
    const { actions, client, render } = setup(pinned)
    await actions.load()
    await actions.remove(skill)
    expect(client.remove).not.toHaveBeenCalled()
    expect(render).toHaveBeenLastCalledWith(expect.objectContaining({
      phase: 'ready', error: expect.stringContaining('先解除当前工程的版本锁定'),
    }))
  })

  it('解锁并确认后移除本机内容', async () => {
    const { actions, client } = setup()
    await actions.load()
    await actions.remove(skill)
    expect(client.remove).toHaveBeenCalledExactlyOnceWith({ projectRoot, skillId: skill.skillId, version: skill.version })
  })

  it('取消安装选择时保留当前视图', async () => {
    const { actions, client, render } = setup()
    client.installZip.mockResolvedValueOnce(null)
    await actions.load()
    await actions.installZip()
    expect(client.installZip).toHaveBeenCalledOnce()
    expect(render).toHaveBeenLastCalledWith({ phase: 'ready', view })
  })

  it('丢弃离开工程后到达的读取结果', async () => {
    const { actions, client, abort, render } = setup()
    let resolve!: (value: KnowledgeSkillsView) => void
    const pending = new Promise<KnowledgeSkillsView>(done => { resolve = done })
    client.list.mockReturnValueOnce(pending)
    const loading = actions.load()
    abort.abort()
    render.mockClear()
    resolve(view)
    await loading
    expect(render).not.toHaveBeenCalled()
  })

  it('接口缺失时说明当前桌面版本不支持', async () => {
    const render = vi.fn<(state: KnowledgeSkillsState) => void>()
    const actions = createKnowledgeSkillsActions(projectRoot, {}, new AbortController().signal, render)
    await actions.load()
    expect(render).toHaveBeenLastCalledWith({ phase: 'error', message: expect.stringContaining('未提供项目知识库 Skill 管理接口') })
  })
})
