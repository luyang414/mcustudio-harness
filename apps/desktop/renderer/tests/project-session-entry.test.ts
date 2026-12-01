import { describe, expect, it, vi } from 'vitest'
import { createProjectSessionEntry } from '../src/mcu/project-session-entry'

function entry({ buildAfterCreate = true, ready = true, draft = 'applied' }: {
  buildAfterCreate?: boolean
  ready?: boolean
  draft?: 'applied' | 'preserved' | 'blocked'
} = {}) {
  const input = {
    requestDraftInitialization: vi.fn(() => draft),
    submit: vi.fn(),
  }
  return {
    buildAfterCreate,
    isCurrent: vi.fn(() => true),
    openFiles: vi.fn(),
    modelReady: vi.fn(async () => ready),
    input: vi.fn(() => input),
    composer: input,
  }
}

describe('新建工程首次进入会话', () => {
  it('仅在目标会话显示后展开工作区文件并发送一次编译提问', async () => {
    const pending = createProjectSessionEntry()
    const project = entry()
    pending.prepare('new-session', project)
    await pending.enter('previous-session')
    expect(project.openFiles).not.toHaveBeenCalled()
    expect(project.composer.submit).not.toHaveBeenCalled()

    await pending.enter('new-session')
    await pending.enter('new-session')
    expect(project.openFiles).toHaveBeenCalledTimes(1)
    expect(project.composer.requestDraftInitialization).toHaveBeenCalledExactlyOnceWith({
      prompt: '帮我编译一下这个工程，告诉我结果，再说说接下来你能帮我做什么。',
      whenDraftExists: 'keep',
    })
    expect(project.composer.submit).toHaveBeenCalledExactlyOnceWith('queue')
  })

  it('取消勾选时只展开工作区文件', async () => {
    const pending = createProjectSessionEntry()
    const project = entry({ buildAfterCreate: false })
    pending.prepare('new-session', project)
    await pending.enter('new-session')
    expect(project.openFiles).toHaveBeenCalledTimes(1)
    expect(project.modelReady).not.toHaveBeenCalled()
    expect(project.input).not.toHaveBeenCalled()
  })

  it('没有可用模型时保留编译提问草稿', async () => {
    const pending = createProjectSessionEntry()
    const project = entry({ ready: false })
    pending.prepare('new-session', project)
    await pending.enter('new-session')
    expect(project.composer.requestDraftInitialization).toHaveBeenCalledTimes(1)
    expect(project.composer.submit).not.toHaveBeenCalled()
  })

  it.each(['preserved', 'blocked'] as const)('草稿状态为 %s 时不会提交', async draft => {
    const pending = createProjectSessionEntry()
    const project = entry({ draft })
    pending.prepare('new-session', project)
    await pending.enter('new-session')
    expect(project.composer.submit).not.toHaveBeenCalled()
  })

  it('会话打开失败时撤销首次进入操作', async () => {
    const pending = createProjectSessionEntry()
    const project = entry()
    pending.prepare('new-session', project)()
    await pending.enter('new-session')
    expect(project.openFiles).not.toHaveBeenCalled()
    expect(project.input).not.toHaveBeenCalled()
  })

  it('检查模型期间切走时不修改草稿或提交', async () => {
    const pending = createProjectSessionEntry()
    const project = entry()
    project.modelReady.mockImplementation(async () => {
      project.isCurrent.mockReturnValue(false)
      return true
    })
    pending.prepare('new-session', project)
    await pending.enter('new-session')
    expect(project.input).not.toHaveBeenCalled()
  })
})
