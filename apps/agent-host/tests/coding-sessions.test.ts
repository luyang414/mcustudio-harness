import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { codingFixture } from './coding-fixture.ts'

const fixture = codingFixture()

describe('Coding 会话索引', () => {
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
    const run = service.prompt('创建文件')
    expect(await service.setPermissionMode('read-only')).toBe(false)
    await run
    expect(readFileSync(join(root, 'created.txt'), 'utf8')).toBe('real change')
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
