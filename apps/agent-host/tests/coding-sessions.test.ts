import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { codingFixture } from './coding-fixture.ts'
import { persistCodingSessions, readCodingSessionEntries, sessionFileFor } from '../src/coding-session-catalog.js'

const fixture = codingFixture()

describe('Coding 会话索引', () => {
  it('retains the active session when opening its replacement fails', async () => {
    const root = fixture.temp()
    const state = join(root, '.mcu-desktop')
    const source = 'test-session'
    const replacement = 'broken'
    persistCodingSessions(state, [
      { id: source, name: 'Source', blank: true },
      { id: replacement, name: 'Replacement', blank: true },
    ])
    const service = await fixture.open(root)
    await service.start()
    await service.prompt('keep this history')
    mkdirSync(sessionFileFor(join(state, 'agent'), replacement), { recursive: true })
    const sourceFile = sessionFileFor(join(state, 'agent'), source)
    const history = readFileSync(sourceFile, 'utf8')
    expect(await service.removeSession(source)).toBe(false)
    expect(readCodingSessionEntries(state).map(row => row.id)).toEqual([source, replacement])
    expect(readFileSync(sourceFile, 'utf8')).toBe(history)
    expect(service.snapshot().coding?.sessionId).toBe(source)
    expect(service.snapshot().session.status).toBe('ready')
  })

  it('推理等级只接受当前 Pi 模型能力，并在重开恢复真实选择', async () => {
    const root = fixture.temp()
    const service = await fixture.open(root, undefined, { reasoning: true })
    await service.start()
    expect(service.snapshot().coding!.model!.reasoningEfforts).toContain('medium')
    expect(await service.selectModel('foreign', 'fake-model', 'medium')).toBe(false)
    expect(await service.selectModel('fake-provider', 'fake-model', 'invented')).toBe(false)
    expect(await service.selectModel('fake-provider', 'fake-model', 'medium')).toBe(true)
    await service.prompt('保存选择')
    await service.dispose()
    const reopened = await fixture.open(root, undefined, { reasoning: true })
    await reopened.start()
    expect(reopened.snapshot().coding!.model!.reasoningEffort).toBe('medium')
    expect(await reopened.selectModel('fake-provider', 'fake-model')).toBe(true)
    expect(reopened.snapshot().coding!.model).not.toHaveProperty('reasoningEffort')
  })
  it('从已完成轮次分支，只复制截止历史，原会话和磁盘文件保持完整', async () => {
    const root = fixture.temp()
    const service = await fixture.open(root, [{ text: 'first answer' }, { text: 'second answer' }, { text: 'branch answer' }])
    await service.start()
    await service.prompt('first question')
    const firstAssistant = service.snapshot().coding!.messages.find(row => row.role === 'assistant')!
    await service.prompt('second question')
    const original = service.snapshot().coding!.sessionId
    const originalMessages = service.snapshot().coding!.messages
    const child = await service.forkSession(firstAssistant.sourceId!)
    expect(child).toBeTruthy()
    expect(child).not.toBe(original)
    expect(service.snapshot().coding!.messages.flatMap(row => row.blocks).filter(row => row.type === 'text').map(row => row.text)).toEqual(['first question', 'first answer'])
    await service.prompt('branch question')
    await service.switchSession(original)
    expect(service.snapshot().coding!.messages).toEqual(originalMessages)
    expect(await service.forkSession('nonexistent')).toBeUndefined()
  })

  it('提供原版三档权限，完全权限持久保存且不能绕过只读启动', async () => {
    const root = fixture.temp()
    const service = await fixture.open(root)
    await service.start()
    expect(service.snapshot().coding?.permissionOptions).toEqual(['read-only', 'workspace-write', 'danger-full-access'])
    expect(await service.setPermissionMode('danger-full-access')).toBe(true)
    expect(service.snapshot().coding?.permissionMode).toBe('danger-full-access')
    await service.dispose()
    const reopened = await fixture.open(root)
    await reopened.start()
    expect(reopened.snapshot().coding?.permissionMode).toBe('danger-full-access')
    await reopened.dispose()
    const limited = await fixture.open(root, undefined, { env: { MCU_SANDBOX_MODE: 'read-only' } })
    await limited.start()
    expect(await limited.setPermissionMode('danger-full-access')).toBe(false)
    expect(limited.snapshot().coding?.permissionOptions).toEqual(['read-only'])
  })

  it('只读切换移除写工具，恢复工作区权限后才能实际写盘', async () => {
    const root = fixture.temp()
    const write = (id: string) => ({ toolCalls: [{ id, name: 'write_file', arguments: { path: 'created.txt', content: 'real change' } }] })
    const service = await fixture.open(root, [write('denied-write'), { text: '只读未写入' }, write('allowed-write'), { text: '写入完成' }])
    await service.start()
    await service.setPermissionMode('read-only')
    await service.prompt('尝试创建')
    expect(existsSync(join(root, 'created.txt'))).toBe(false)
    await service.setPermissionMode('workspace-write')
    await service.prompt('创建文件')
    expect(readFileSync(join(root, 'created.txt'), 'utf8')).toBe('real change')
    expect(await service.setPermissionMode('read-only')).toBe(true)
    expect(service.snapshot().coding?.messages.filter(row => row.role === 'user')).toHaveLength(2)
  })

  it('首条消息自动命名，手动名称不被后续消息和重开覆盖', async () => {
    const root = fixture.temp()
    const service = await fixture.open(root, [{ text: 'ok' }, { text: 'ok again' }])
    await service.start()
    await service.prompt('修复登录错误\n并补充回归')
    expect(service.snapshot().coding?.sessions?.[0]?.name).toBe('修复登录错误 并补充回归')
    expect(await service.renameSession('test-session', '登录回归')).toBe(true)
    await service.prompt('继续检查')
    expect(service.snapshot().coding?.sessions?.[0]?.name).toBe('登录回归')
    const id = await service.createSession('自定义空白标题')
    await service.prompt('不得替换标题')
    expect(service.snapshot().coding?.sessions?.find(row => row.id === id)?.name).toBe('自定义空白标题')
    await service.dispose()
    const reopened = await fixture.open(root)
    await reopened.start()
    expect(reopened.snapshot().coding?.sessions?.[0]?.name).toBe('登录回归')
  })

  it('权限切换实际改变工具，重开保留，并受只读启动上限约束', async () => {
    const root = fixture.temp()
    const service = await fixture.open(root)
    await service.start()
    expect(await service.setPermissionMode('read-only')).toBe(true)
    expect(service.snapshot().coding?.permissionMode).toBe('read-only')
    await service.dispose()
    const reopened = await fixture.open(root)
    await reopened.start()
    expect(reopened.snapshot().coding?.permissionMode).toBe('read-only')
    expect(await reopened.setPermissionMode('workspace-write')).toBe(true)
    await reopened.dispose()
    const limited = await fixture.open(root, undefined, { env: { MCU_SANDBOX_MODE: 'read-only' } })
    await limited.start()
    expect(await limited.setPermissionMode('workspace-write')).toBe(false)
    expect(limited.snapshot().coding?.permissionMode).toBe('read-only')
  })

  it('新建、切换、重命名、移除会话并在重开后恢复索引', async () => {
    const root = fixture.temp()
    mkdirSync(join(root, 'src'), { recursive: true })
    const first = await fixture.open(root, undefined, { sessionId: 'alpha' })
    await first.start()
    expect(first.snapshot().coding?.sessions?.map((item) => item.id)).toEqual(['alpha'])

    const betaId = await first.createSession('Beta')
    expect(betaId).toBeTruthy()
    expect(first.snapshot().coding?.sessionId).toBe(betaId)
    expect(first.snapshot().coding?.sessions).toHaveLength(2)

    expect(await first.renameSession(betaId!, 'Beta 2')).toBe(true)
    expect(first.snapshot().coding?.sessions?.find((item) => item.id === betaId)?.name).toBe('Beta 2')
    expect(await first.switchSession('alpha')).toBe(true)
    expect(first.snapshot().coding?.sessionId).toBe('alpha')
    expect(await first.removeSession(betaId!)).toBe(true)
    expect(first.snapshot().coding?.sessions).toHaveLength(1)
    await first.dispose()

    const reopened = await fixture.open(root, undefined, { sessionId: 'alpha' })
    await reopened.start()
    expect(reopened.snapshot().coding?.sessions?.map((item) => item.id)).toEqual(['alpha'])
    await reopened.dispose()
  })
})

describe('Coding 模型配置', () => {
  it('disposed services reject model changes without rewriting persisted configuration', async () => {
    const root = fixture.temp()
    const service = await fixture.open(root)
    await service.start()
    const path = join(root, '.mcu-desktop', 'config', 'model.json')
    const before = existsSync(path) ? readFileSync(path, 'utf8') : undefined
    await service.dispose()
    expect(await service.configureModel({ providerId: 'fake-provider', modelId: 'changed', api: 'anthropic-messages' })).toBe(false)
    expect(existsSync(path) ? readFileSync(path, 'utf8') : undefined).toBe(before)
  })

  it('keeps the settling turn busy until its promise completes', async () => {
    const service = await fixture.open(fixture.temp())
    await service.start()
    let attempted = false
    let change: Promise<boolean> | undefined
    let busy: unknown[] = []
    const off = service.subscribe(snapshot => {
      if (!attempted && snapshot.runState === 'idle' && snapshot.transcript.some(message => message.role === 'assistant')) {
        attempted = true
        busy = [...service.activeTasks()]
        change = service.configureModel({ providerId: 'fake-provider', modelId: 'changed', api: 'anthropic-messages' })
      }
    })
    try {
      await service.prompt('hello')
      expect(attempted).toBe(true)
      expect(await change).toBe(false)
      expect(busy).toHaveLength(1)
    } finally { off() }
  })

  it('保存后快照显示配置且密钥不写入 model.json', async () => {
    const root = fixture.temp()
    mkdirSync(join(root, 'src'), { recursive: true })
    const created = await fixture.open(root)
    await created.start()
    expect(await created.configureModel({
      providerId: 'fake-provider',
      modelId: 'fake-model',
      api: 'anthropic-messages',
      displayName: 'Fake',
      apiKey: 'not-a-real-key',
    })).toBe(true)
    const config = created.snapshot().coding?.model
    expect(config?.providerId).toBe('fake-provider')
    expect(config?.configured).toBe(true)
    const persisted = readFileSync(join(root, '.mcu-desktop', 'config', 'model.json'), 'utf8')
    expect(persisted).not.toContain('not-a-real-key')
    expect(persisted).toContain('fake-model')
    await created.dispose()
  })
})

describe('Coding 会话恢复', () => {
  it('重开后能看到上一会话消息且不重放历史副作用', async () => {
    const root = fixture.temp()
    mkdirSync(join(root, 'src'), { recursive: true })
    writeFileSync(join(root, 'src', 'app.js'), 'export const value = 1\n', 'utf8')
    const first = await fixture.open(root, [{ text: 'first answer' }, { text: 'second answer' }])
    await first.start()
    expect(await first.prompt('第一轮')).toBe(true)
    const sessionFile = join(root, '.mcu-desktop', 'agent', 'sessions')
    expect(existsSync(sessionFile)).toBe(true)
    await first.dispose()

    const second = await fixture.open(root, [{ text: 'first answer' }, { text: 'second answer' }])
    await second.start()
    const transcript = second.snapshot().transcript
    expect(transcript.some((message) => message.role === 'user' && message.text === '第一轮')).toBe(true)
    expect(transcript.some((message) => message.role === 'assistant' && message.text.includes('first answer'))).toBe(true)
    await second.dispose()
  })
})

describe('DSH 目标与计划能力', () => {
  it('当前轮次仍在执行时可直接暂停和恢复目标，不重启或复制当前轮次', async () => {
    const service = await fixture.open(fixture.temp(), [{ text: '当前轮次继续处理', waitForAbort: true }])
    await service.start()
    const created = await service.goalCreate('可直接恢复的目标')
    expect(await service.startGoal(created!)).toBe(true)
    const turnId = service.snapshot().coding?.activeTurnId
    expect(turnId).toBeDefined()
    const paused = await service.goalPause(created!)
    const resumed = await service.goalResume(paused!)
    expect(resumed).toMatchObject({ phase: 'active', revision: 3, activation: 'disarmed' })
    expect(await service.startGoal(resumed!)).toBe(true)
    expect(service.snapshot().coding).toMatchObject({ activeTurnId: turnId, goal: { phase: 'active', activation: 'armed', roundsStarted: 1 } })
    await service.abort()
    await vi.waitFor(() => expect(service.activeTasks()).toEqual([]))
  })

  it.each([false, true])('暂停后恢复时旧报告被拒绝，下一次模型请求可完成当前目标（修订目标：%s）', async edit => {
    const service = await fixture.open(fixture.temp(), [
      { toolCalls: [{ id: 'before-resume', name: 'update_goal', arguments: { status: 'complete' } }] },
      { toolCalls: [{ id: 'after-resume', name: 'update_goal', arguments: { status: 'complete' } }] },
      { text: '恢复后的目标已完成' },
    ])
    await service.start()
    const created = await service.goalCreate('原目标', 3)
    let attempted = false
    let controls: Promise<unknown> | undefined
    const off = service.subscribe(snapshot => {
      if (attempted || !snapshot.coding?.messages.flatMap(message => message.blocks).some(block => block.type === 'tool-call' && block.toolCallId === 'before-resume')) return
      attempted = true
      controls = (async () => {
        const paused = await service.goalPause(created!)
        const ref = edit ? await service.goalEdit(paused!, '修订后的目标') : paused
        const resumed = ref === undefined ? undefined : await service.goalResume(ref)
        return { resumed, started: resumed !== undefined && await service.startGoal(resumed) }
      })()
    })
    try {
      expect(await service.startGoal(created!)).toBe(true)
      await vi.waitFor(() => expect(service.activeTasks()).toEqual([]))
      expect(await controls).toMatchObject({ resumed: { phase: 'active' }, started: true })
      expect(service.snapshot().coding?.goal).toMatchObject({ phase: 'complete', objective: edit ? '修订后的目标' : '原目标' })
      expect(service.snapshot().coding?.toolCalls.find(call => call.id === 'before-resume')?.status).toBe('failed')
      expect(service.snapshot().coding?.toolCalls.find(call => call.id === 'after-resume')?.status).toBe('completed')
    } finally { off() }
  })

  it('运行中编辑目标后，旧轮次的完成报告不能完成修订后的目标', async () => {
    const service = await fixture.open(fixture.temp(), [
      { toolCalls: [{ id: 'old-complete', name: 'update_goal', arguments: { status: 'complete' } }] },
      { text: '旧轮次结束' },
    ])
    await service.start()
    const created = await service.goalCreate('旧目标')
    let editing: Promise<unknown> | undefined
    const off = service.subscribe(snapshot => {
      if (editing === undefined && snapshot.coding?.messages.flatMap(message => message.blocks).some(block => block.type === 'tool-call' && block.toolCallId === 'old-complete')) {
        editing = Promise.resolve()
        editing = service.goalEdit(created!, '新目标')
      }
    })
    try {
      await service.startGoal(created!)
      await vi.waitFor(() => expect(service.activeTasks()).toEqual([]))
      expect(await editing).toMatchObject({ objective: '新目标', revision: 2 })
      expect(service.snapshot().coding?.goal).toMatchObject({ objective: '新目标', phase: 'active', activation: 'disarmed', revision: 2 })
      expect(service.snapshot().coding?.toolCalls.find(call => call.id === 'old-complete')?.status).toBe('failed')
    } finally { off() }
  })
  it('当前轮次仍在执行时，暂停目标后可立即编辑和清除，不需要额外停止消息', async () => {
    const service = await fixture.open(fixture.temp(), [{ text: '仍在处理当前轮次', waitForAbort: true }])
    await service.start()
    const created = await service.goalCreate('原始目标')
    expect(await service.startGoal(created!)).toBe(true)
    await vi.waitFor(() => expect(service.snapshot().coding?.activeTurnId).toBeDefined())
    const paused = await service.goalPause(created!)
    expect(paused).toMatchObject({ phase: 'paused', activation: 'disarmed' })
    const edited = await service.goalEdit(paused!, '暂停后修订目标')
    expect(edited).toMatchObject({ objective: '暂停后修订目标', phase: 'paused', revision: 3 })
    expect(service.snapshot().coding?.activeTurnId).toBeDefined()
    expect(await service.goalClear(edited!)).toEqual({ id: created!.id, revision: 4 })
    expect(service.snapshot().coding?.goal).toBeNull()
    await service.abort()
    await vi.waitFor(() => expect(service.activeTasks()).toEqual([]))
    expect(service.snapshot().coding?.goal).toBeNull()
  })
  it('目标通过 Pi 持续推进直到模型报告完成，原始轮次和工具结果保留', async () => {
    const service = await fixture.open(fixture.temp(), [
      { text: '先检查，尚未完成' },
      { toolCalls: [{ id: 'goal-done', name: 'update_goal', arguments: { status: 'complete' } }] },
      { text: '已完成目标' },
    ])
    await service.start()
    const ref = await service.goalCreate('完成真实任务', 3)
    expect(ref).toBeTruthy()
    expect(await service.startGoal(ref!)).toBe(true)
    await vi.waitFor(() => expect(service.activeTasks()).toEqual([]))
    expect(service.snapshot().coding?.goal).toMatchObject({ phase: 'complete', activation: 'disarmed', roundsStarted: 2 })
    expect(service.snapshot().coding?.messages.flatMap(row => row.blocks).filter(block => block.type === 'text').map(block => block.text))
      .toContain('已完成目标')
  })

  it('目标达到轮次上限即停止，并允许人在当前轮次中暂停后禁止自动续跑', async () => {
    const capped = await fixture.open(fixture.temp(), [{ text: '尚未完成' }])
    await capped.start()
    const ref = await capped.goalCreate('有界目标', 2)
    await capped.startGoal(ref!)
    await vi.waitFor(() => expect(capped.activeTasks()).toEqual([]))
    expect(capped.snapshot().coding?.goal).toMatchObject({ phase: 'blocked', roundsStarted: 2, blockedReason: { code: 'round-limit' } })
    expect(capped.snapshot().coding?.messages.filter(row => row.role === 'assistant')).toHaveLength(2)

    const paused = await fixture.open(fixture.temp(), [{ text: '用户暂停这轮' }])
    await paused.start()
    const pauseRef = await paused.goalCreate('可暂停目标', 3)
    let pause: Promise<unknown> | undefined
    let attempted = false
    const off = paused.subscribe(snapshot => {
      if (!attempted && snapshot.coding?.messages.some(row => row.role === 'assistant')) { attempted = true; pause = paused.goalPause(pauseRef!) }
    })
    try {
      await paused.startGoal(pauseRef!)
      await vi.waitFor(() => expect(paused.activeTasks()).toEqual([]))
      expect(await pause).toMatchObject({ phase: 'paused' })
      expect(paused.snapshot().coding?.messages.filter(row => row.role === 'assistant')).toHaveLength(1)
    } finally { off() }
  })

  it('计划模式真实拒绝工程写入，提交的计划保留在原版工具调用历史', async () => {
    const root = fixture.temp()
    const plan = ('# 登录修复计划\n\n' + '1. 检查 "参数" 与回归边界\n'.repeat(4000)).slice(0, 65_520) + '\n2. 修改并测试\n最终核对完毕'
    const service = await fixture.open(root, [
      { toolCalls: [{ id: 'no-write', name: 'write_file', arguments: { path: 'forbidden.txt', content: 'bad' } }] },
      { toolCalls: [{ id: 'plan-one', name: 'exit_plan_mode', arguments: { plan } }] },
      { text: '请确认计划后退出计划模式' },
    ])
    await service.start()
    await service.setPlanMode(true)
    await service.prompt('制定计划')
    expect(existsSync(join(root, 'forbidden.txt'))).toBe(false)
    expect(service.snapshot().coding?.toolCalls.find(call => call.id === 'plan-one'))
      .toMatchObject({ name: 'exit_plan_mode', status: 'completed', args: expect.stringContaining('登录修复计划') })
    const assertPlan = (coding: ReturnType<typeof service.snapshot>['coding']) => {
      const liveCall = coding?.toolCalls.find(call => call.id === 'plan-one')
      if (liveCall !== undefined) expect(JSON.parse(liveCall.args)).toEqual({ plan })
      const block = coding?.messages.flatMap(message => message.blocks).find(block => block.type === 'tool-call' && block.toolCallId === 'plan-one')
      expect(block?.type === 'tool-call' && JSON.parse(block.args)).toEqual({ plan })
    }
    assertPlan(service.snapshot().coding)
    await service.dispose()
    const reopened = await fixture.open(root)
    await reopened.start()
    assertPlan(reopened.snapshot().coding)
  })
  it('设置目标或计划模式保留上一轮磁盘改动与撤回记录', async () => {
    const root = fixture.temp()
    const service = await fixture.open(root, [{ toolCalls: [{ id: 'write-before-goal', name: 'write_file', arguments: { path: 'keep.txt', content: 'keep change' } }] }, { text: 'written' }])
    await service.start()
    await service.prompt('create file')
    expect(service.snapshot().changedFiles).toEqual(['keep.txt'])
    await service.goalCreate('保留改动并继续')
    await service.setPlanMode(true)
    expect(service.snapshot().changedFiles).toEqual(['keep.txt'])
    expect(await service.revertChanges((await service.previewRevert()).revision)).toEqual({ reverted: ['keep.txt'], conflicts: [] })
    expect(existsSync(join(root, 'keep.txt'))).toBe(false)
  })
  it('目标支持 revision 冲突保护、全生命周期操作并在会话重开后恢复', async () => {
    const root = fixture.temp()
    const service = await fixture.open(root)
    await service.start()

    expect(service.snapshot().coding?.goal).toBeNull()
    const created = await service.goalCreate('修复登录回归', 12)
    if (created === undefined) throw new Error('goal was not created')
    expect(created).toEqual({ id: expect.any(String), revision: 1 })
    expect(service.snapshot().coding?.goal).toMatchObject({
      id: created.id,
      revision: 1,
      objective: '修复登录回归',
      phase: 'active',
      activation: 'disarmed',
      maxGoalRounds: 12,
    })

    expect(await service.goalEdit({ ...created, revision: 0 }, '错误覆盖')).toBeUndefined()
    const edited = await service.goalEdit(created, '修复登录回归并补测试')
    expect(edited).toMatchObject({ objective: '修复登录回归并补测试', revision: 2 })
    const paused = await service.goalPause({ id: created.id, revision: 2 })
    expect(paused).toMatchObject({ phase: 'paused', revision: 3 })
    const resumed = await service.goalResume({ id: created.id, revision: 3 })
    expect(resumed).toMatchObject({ phase: 'active', revision: 4, activation: 'disarmed' })

    await service.dispose()
    const reopened = await fixture.open(root)
    await reopened.start()
    expect(reopened.snapshot().coding?.goal).toMatchObject({ objective: '修复登录回归并补测试', phase: 'active', revision: 4 })
    expect(await reopened.goalClear({ id: created.id, revision: 4 })).toEqual({ id: created.id, revision: 5 })
    expect(reopened.snapshot().coding?.goal).toBeNull()
  })

  it('快速连续切会话按调用顺序串行执行，最终落到最后一个请求', async () => {
    const root = fixture.temp()
    const service = await fixture.open(root)
    await service.start()
    const other = await service.createSession('另一个会话')
    expect(other).toBeTruthy()
    const first = service.switchSession('test-session')
    const second = service.switchSession(other!)
    expect(await Promise.all([first, second])).toEqual([true, true])
    expect(service.snapshot().coding?.sessionId).toBe(other)
    await service.dispose()
  })

  it('计划模式只在空闲时切换，并且和其他会话隔离持久保存', async () => {
    const root = fixture.temp()
    const service = await fixture.open(root)
    await service.start()
    expect(service.snapshot().coding?.planMode).toBe(false)
    expect(await service.setPlanMode(true)).toBe(true)
    expect(service.snapshot().coding?.planMode).toBe(true)

    const otherSession = await service.createSession('普通会话')
    expect(otherSession).toBeTruthy()
    expect(service.snapshot().coding?.planMode).toBe(false)
    expect(await service.setPlanMode(true)).toBe(true)
    expect(await service.switchSession('test-session')).toBe(true)
    expect(service.snapshot().coding?.planMode).toBe(true)
    await service.dispose()

    const reopened = await fixture.open(root)
    await reopened.start()
    expect(reopened.snapshot().coding?.planMode).toBe(true)
  })
})
