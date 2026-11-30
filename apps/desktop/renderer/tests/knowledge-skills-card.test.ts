import type {
  KnowledgeSkillInstallPreview, KnowledgeSkillPinInput, KnowledgeSkillRemoveInput, KnowledgeSkillView, KnowledgeSkillsView,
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
  pinned: false,
  installedAt: '2026-11-29T00:00:00.000Z',
}
const view: KnowledgeSkillsView = { installed: [skill], project: [], targets: [] }
const pinned: KnowledgeSkillsView = { ...view, project: [{ skillId: skill.skillId, version: skill.version, contentFingerprint: skill.contentFingerprint }] }
const preview: KnowledgeSkillInstallPreview = {
  token: '00000000-0000-4000-8000-000000000000',
  source: 'zip',
  title: 'Demo MCU',
  skillId: skill.skillId,
  version: skill.version,
  packageId: 'demo.mcu',
  target: 'mcu-series · demo · DEMO',
  parts: ['DEMO-1'],
  capabilities: ['usart'],
}

function setup(initial: KnowledgeSkillsView = view, initialView?: KnowledgeSkillsView) {
  const abort = new AbortController()
  const client = {
    list: vi.fn(async () => initial),
    installDirectory: vi.fn(async () => preview as KnowledgeSkillInstallPreview | null),
    installZip: vi.fn(async () => preview as KnowledgeSkillInstallPreview | null),
    confirmInstall: vi.fn(async () => view),
    cancelInstall: vi.fn(async () => {}),
    pin: vi.fn(async (_input: KnowledgeSkillPinInput) => pinned),
    unpin: vi.fn(async (_input: { readonly projectRoot: string; readonly skillId: string }) => view),
    remove: vi.fn(async (_input: KnowledgeSkillRemoveInput) => ({ ...view, installed: [] })),
    forgetOfflineProject: vi.fn(async (_input: { projectRoot: string; opId: string }) => view as KnowledgeSkillsView | null),
  }
  const render = vi.fn<(state: KnowledgeSkillsState) => void>()
  const actions = createKnowledgeSkillsActions(projectRoot, { knowledgeSkills: client }, abort.signal, render, initialView)
  return { actions, client, abort, render }
}

describe('项目知识库 Skill 管理', () => {
  it('共享视图已经展示时仍可直接执行锁定，不需要手动重新读取', async () => {
    const { actions, client } = setup(view, view)
    await actions.pin(skill)
    expect(client.pin).toHaveBeenCalledExactlyOnceWith({
      projectRoot, skillId: skill.skillId, version: skill.version, contentFingerprint: skill.contentFingerprint,
    })
    expect(client.list).not.toHaveBeenCalled()
  })

  it('另一个面板发布新视图后，控制器使用同一份状态执行解锁', async () => {
    const { actions, client } = setup()
    await actions.load()
    actions.syncView(pinned)
    await actions.unpin(skill)
    expect(client.unpin).toHaveBeenCalledExactlyOnceWith({ projectRoot, skillId: skill.skillId })
  })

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

  it('工程仍锁定时拒绝从本机移除', async () => {
    const { actions, client, render } = setup(pinned)
    await actions.load()
    await actions.remove(skill)
    expect(client.remove).not.toHaveBeenCalled()
    expect(render).toHaveBeenLastCalledWith(expect.objectContaining({
      phase: 'ready', error: expect.stringContaining('先解除当前工程的版本锁定'),
    }))
  })

  it('移除前请求确认，确认后移除本机内容', async () => {
    const { actions, client, render } = setup()
    await actions.load()
    await actions.remove(skill)
    expect(client.remove).not.toHaveBeenCalled()
    expect(render).toHaveBeenLastCalledWith({ phase: 'ready', view, removing: skill })
    await actions.confirmRemove()
    expect(client.remove).toHaveBeenCalledExactlyOnceWith({ projectRoot, skillId: skill.skillId, version: skill.version })
    expect(render).toHaveBeenLastCalledWith(expect.objectContaining({
      phase: 'ready', view: { ...view, installed: [] }, notice: '已从本机内容库移除。',
    }))
  })

  it('取消移除时关闭确认弹窗', async () => {
    const { actions, client, render } = setup()
    await actions.load()
    await actions.remove(skill)
    await actions.cancelRemove()
    expect(client.remove).not.toHaveBeenCalled()
    expect(render).toHaveBeenLastCalledWith({ phase: 'ready', view })
  })

  it('取消安装选择时保留当前视图', async () => {
    const { actions, client, render } = setup()
    client.installZip.mockResolvedValueOnce(null)
    await actions.load()
    await actions.installZip()
    expect(client.installZip).toHaveBeenCalledOnce()
    expect(render).toHaveBeenLastCalledWith({ phase: 'ready', view })
  })

  it('安装前展示预览，确认后关闭并提示', async () => {
    const { actions, client, render } = setup()
    await actions.load()
    await actions.installZip()
    expect(render).toHaveBeenLastCalledWith({ phase: 'ready', view, install: preview })
    await actions.confirmInstall()
    expect(client.confirmInstall).toHaveBeenCalledExactlyOnceWith(preview.token)
    expect(render).toHaveBeenLastCalledWith({ phase: 'ready', view, notice: '已安装 Demo MCU。' })
  })

  it('取消安装选择时保留等待期间到达的共享锁定视图', async () => {
    const { actions, client, render } = setup()
    await actions.load()
    let resolve!: (value: KnowledgeSkillInstallPreview | null) => void
    client.installZip.mockReturnValueOnce(new Promise<KnowledgeSkillInstallPreview | null>(done => { resolve = done }))
    const pending = actions.installZip()
    actions.syncView(pinned)
    resolve(null)
    await pending
    expect(render).toHaveBeenLastCalledWith({ phase: 'ready', view: pinned })
  })

  it('读取安装失败时保留等待期间到达的共享锁定视图', async () => {
    const { actions, client, render } = setup()
    await actions.load()
    client.installZip.mockRejectedValueOnce(new Error('picker failed'))
    const pending = actions.installZip()
    actions.syncView(pinned)
    await pending
    expect(render).toHaveBeenLastCalledWith({
      phase: 'ready', view: pinned, error: expect.stringContaining('picker failed'),
    })
  })

  it('取消已打开安装预览时保留共享新视图', async () => {
    const { actions, client, render } = setup()
    await actions.load()
    await actions.installZip()
    actions.syncView(pinned)
    await actions.cancelInstall()
    expect(client.cancelInstall).toHaveBeenCalledExactlyOnceWith(preview.token)
    expect(render).toHaveBeenLastCalledWith({ phase: 'ready', view: pinned })
  })

  it('取消待确认安装后清理 Host 侧暂存', async () => {
    const { actions, client, render } = setup()
    await actions.load()
    await actions.installZip()
    await actions.cancelInstall()
    expect(client.cancelInstall).toHaveBeenCalledExactlyOnceWith(preview.token)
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
