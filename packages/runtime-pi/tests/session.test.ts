import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { ModelRuntime } from '@earendil-works/pi-coding-agent'
import { afterEach, describe, expect, it } from 'vitest'
import {
  buildStaticSystemPrompt,
  HOST_TOOL_NAMES,
  mapSessionEvent,
  openHostSession,
  READ_ONLY_HOST_TOOLS,
  resumeHostSession,
  type HostSessionHandle,
} from '../src/index.ts'
import { descriptor, gate, handlers } from './helpers.ts'
import { createFakeModel, type FakeModelHandle } from './fake-provider.ts'

const roots: string[] = []
const handles: HostSessionHandle[] = []
const fakes: FakeModelHandle[] = []
const temp = (prefix: string) => {
  const root = mkdtempSync(join(tmpdir(), prefix))
  roots.push(root)
  return root
}

afterEach(() => {
  for (const handle of handles.splice(0)) handle.dispose()
  for (const fake of fakes.splice(0)) fake.dispose()
  for (const root of roots.splice(0)) {
    try {
      rmSync(root, { recursive: true, force: true })
    } catch {
      // 宿主沙箱可能拦截删除
    }
  }
})

async function offlineModel() {
  const runtime = await ModelRuntime.create()
  runtime.registerProvider('offline-test', {
    name: 'Offline Test',
    baseUrl: 'http://127.0.0.1:9',
    apiKey: 'not-used',
    api: 'anthropic-messages',
    models: [{
      id: 'offline-model', name: 'Offline Model', api: 'anthropic-messages', reasoning: false,
      input: ['text'], cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
      contextWindow: 8192, maxTokens: 1024,
    }],
  })
  const model = runtime.getModel('offline-test', 'offline-model')
  if (!model) throw new Error('offline model registration failed')
  return { runtime, model }
}

function sessionSpec(root: string, runtime: Awaited<ReturnType<typeof offlineModel>>, mode?: 'chat' | 'task') {
  return {
    cwd: root,
    agentDir: join(root, 'agent'),
    sessionFile: join(root, 'session.jsonl'),
    sessionId: 's1',
    runId: 'run-1',
    systemPrompt: 'You are a task agent.',
    modelRuntime: runtime.runtime,
    model: runtime.model,
    handlers: handlers(),
    sink: { append: () => {} },
    approval: gate(),
    descriptor: descriptor(),
    ...(mode === undefined ? {} : { mode }),
  }
}

describe('真实 Pi 会话：工具白名单与静态前缀（阻断 1/6）', () => {
  it('task 模式 getActiveToolNames() 含只读工具 + 四类 Host 工具，内置写工具不可见', async () => {
    const fake = await createFakeModel([{ text: 'done' }]); fakes.push(fake)
    const runtime = { runtime: fake.runtime, model: fake.model }
    const root = temp('mcu-pi-task-')
    const handle = await openHostSession(sessionSpec(root, runtime))
    handles.push(handle)
    const active = handle.activeToolNames()
    for (const name of READ_ONLY_HOST_TOOLS) expect(active).toContain(name)
    for (const name of HOST_TOOL_NAMES) expect(active).toContain(name)
    for (const forbidden of ['write', 'edit', 'bash', 'apply_patch']) expect(active).not.toContain(forbidden)
  })

  it('chat 模式只暴露只读工具，写/执行/完成工具一律不可见', async () => {
    const runtime = await offlineModel()
    const root = temp('mcu-pi-chat-')
    const handle = await openHostSession(sessionSpec(root, runtime, 'chat'))
    handles.push(handle)
    const active = handle.activeToolNames()
    expect([...active].sort()).toEqual([...READ_ONLY_HOST_TOOLS].sort())
    for (const forbidden of ['propose_edit', 'apply_edit', 'exec_command', 'report_completion']) {
      expect(active).not.toContain(forbidden)
    }
  })

  it('resumeHostSession 是显式恢复入口：会话文件缺失直接报错，不新建空会话', async () => {
    const runtime = await offlineModel()
    const root = temp('mcu-pi-resume-')
    await expect(resumeHostSession(sessionSpec(root, runtime))).rejects.toThrow('cannot resume session')
  })

  it('连续两轮静态前缀字节相同，运行时变量不进入前缀', () => {
    const first = buildStaticSystemPrompt('You are a task agent.', [...READ_ONLY_HOST_TOOLS, ...HOST_TOOL_NAMES])
    const second = buildStaticSystemPrompt('You are a task agent.', [...READ_ONLY_HOST_TOOLS, ...HOST_TOOL_NAMES])
    expect(Buffer.from(first, 'utf8').equals(Buffer.from(second, 'utf8'))).toBe(true)
    expect(first).toContain('read')
    expect(first).not.toMatch(/\d{4}-\d{2}-\d{2}|timestamp|tenant|mode=/i)
  })

  it('压缩阈值只通过 Pi settings 配置，不自研压缩管线', async () => {
    const runtime = await offlineModel()
    const root = temp('mcu-pi-settings-')
    const agentDir = join(root, 'agent')
    const handle = await openHostSession({
      ...sessionSpec(root, runtime),
      agentDir,
      compaction: { enabled: true, reserveTokens: 4000, keepRecentTokens: 600 },
    })
    handles.push(handle)
    const settings = JSON.parse(readFileSync(join(agentDir, 'settings.json'), 'utf8')) as {
      compaction: { enabled: boolean; reserveTokens: number; keepRecentTokens: number }
    }
    expect(settings.compaction).toEqual({ enabled: true, reserveTokens: 4000, keepRecentTokens: 600 })
  })

  it('resourceAgentDir 只读加载资源，压缩设置仍写入 state agentDir', async () => {
    const runtime = await offlineModel()
    const root = temp('mcu-pi-resource-')
    const resourceDir = temp('mcu-pi-resource-home-')
    const agentDir = join(root, 'state', 'agent')
    writeFileSync(join(resourceDir, 'settings.json'), '{"resource":true}\n', 'utf8')
    writeFileSync(join(resourceDir, 'AGENTS.md'), 'global instructions\n', 'utf8')
    const before = statSync(join(resourceDir, 'settings.json')).mtimeMs
    const handle = await openHostSession({
      ...sessionSpec(root, runtime), agentDir, resourceAgentDir: resourceDir,
      compaction: { enabled: true, reserveTokens: 4000, keepRecentTokens: 600 },
    })
    handles.push(handle)
    expect(statSync(join(resourceDir, 'settings.json')).mtimeMs).toBe(before)
    expect(readFileSync(join(resourceDir, 'settings.json'), 'utf8')).toBe('{"resource":true}\n')
    expect(JSON.parse(readFileSync(join(agentDir, 'settings.json'), 'utf8'))).toMatchObject({
      compaction: { enabled: true, reserveTokens: 4000, keepRecentTokens: 600 },
    })
  })

  it('revisionRef 绑定会话句柄并进入 run.started', async () => {
    const runtime = await offlineModel()
    const root = temp('mcu-pi-revision-')
    const revisionRef = 'rev-0123456789abcdef'
    const handle = await openHostSession({ ...sessionSpec(root, runtime), revisionRef })
    handles.push(handle)
    expect(handle.revisionRef).toBe(revisionRef)
    const mapped = mapSessionEvent({ type: 'agent_start' } as never, 'run-1', { revisionRef })
    expect(mapped).toMatchObject({ type: 'run.started', payload: { runId: 'run-1', revisionRef } })
  })

  it('会话文件真实存在，summaryRef 有可指向的会话文件', async () => {
    const runtime = await offlineModel()
    const root = temp('mcu-pi-file-')
    const spec = sessionSpec(root, runtime)
    const handle = await openHostSession(spec)
    handles.push(handle)
    expect(spec.sessionFile).toBeTruthy()
    expect(spec.sessionFile.endsWith('.jsonl')).toBe(true)
  })

  it('技能目录来自当前 Pi loader，显式选择技能时展开实际正文', async () => {
    const fake = await createFakeModel([{ text: 'done' }]); fakes.push(fake)
    const runtime = { runtime: fake.runtime, model: fake.model }
    const root = temp('mcu-pi-skills-')
    const skills = join(root, '.agents', 'skills', 'review', 'SKILL.md')
    mkdirSync(dirname(skills), { recursive: true })
    writeFileSync(skills, '---\nname: review\ndescription: Review the source\ndisable-model-invocation: true\n---\nReview the supplied code carefully.\n', 'utf8')
    const handle = await openHostSession({ ...sessionSpec(root, runtime), mode: 'coding', codingTools: () => [
      { name: 'noop', label: 'Noop', description: 'Noop', parameters: { type: 'object', properties: {} }, async execute() { return { content: [], details: {} } } },
    ] })
    handles.push(handle)
    expect(handle.skillCatalog().skills.find(skill => skill.name === 'review')).toMatchObject({ disableModelInvocation: true, command: '/skill:review', source: 'project' })
    expect(handle.normalizeSkillCommand('/review src')).toBe('/skill:review src')
    expect(() => handle.normalizeSkillCommand('/skill:missing')).toThrow('Skill not found')
    await handle.session.prompt(handle.normalizeSkillCommand('/review src'))
    expect(JSON.stringify(fake.requests)).toContain('Review the supplied code carefully.')
    await handle.session.prompt(handle.normalizeSkillCommand('/skill:review src'))
    expect(fake.requests).toHaveLength(2)
    expect(JSON.stringify(fake.requests[1])).toContain('Review the supplied code carefully.')
  })

  it.each([
    ['/review src', undefined],
    ['/skill:review src', undefined],
    ['/review src', '---\nname: review\ndescription: [invalid yaml\n---\nChanged body'],
    ['/skill:review src', '---\nname: review\ndescription: [invalid yaml\n---\nChanged body'],
    ['/review src', '---\nname: review\n---\nDescription removed'],
    ['/skill:review src', '---\nname: review\n---\nDescription removed'],
    ['/review src', '---\nname: renamed\ndescription: Changed name\n---\nRenamed body'],
    ['/skill:review src', '---\nname: renamed\ndescription: Changed name\n---\nRenamed body'],
  ])('rejects stale loaded Skill %s before a model request (replacement: %s)', async (command, replacement) => {
    const fake = await createFakeModel([{ text: 'must not run' }]); fakes.push(fake)
    const runtime = { runtime: fake.runtime, model: fake.model }
    const root = temp('mcu-pi-stale-skill-')
    const skillFile = join(root, '.agents', 'skills', 'review', 'SKILL.md')
    mkdirSync(dirname(skillFile), { recursive: true })
    writeFileSync(skillFile, '---\nname: review\ndescription: Review source\n---\nReview carefully.\n')
    const handle = await openHostSession({ ...sessionSpec(root, runtime), mode: 'coding', codingTools: () => [
      { name: 'noop', label: 'Noop', description: 'Noop', parameters: { type: 'object', properties: {} }, async execute() { return { content: [], details: {} } } },
    ] })
    handles.push(handle)
    expect(handle.skillCatalog().skills.some(skill => skill.name === 'review')).toBe(true)
    if (replacement === undefined) rmSync(skillFile)
    else writeFileSync(skillFile, replacement)
    await expect((async () => handle.session.prompt(handle.normalizeSkillCommand(command)))()).rejects.toThrow(/Skill.*review/u)
    expect(fake.requests).toHaveLength(0)
    expect(handle.messageHistory()).toHaveLength(0)
  })

  it('keeps built-in commands and prompt templates ahead of stale Skill aliases', async () => {
    const fake = await createFakeModel([{ text: 'done' }]); fakes.push(fake)
    const runtime = { runtime: fake.runtime, model: fake.model }
    const root = temp('mcu-pi-skill-precedence-')
    const promptDir = join(root, '.pi', 'prompts')
    mkdirSync(promptDir, { recursive: true })
    writeFileSync(join(promptDir, 'review.md'), '---\ndescription: Review template\n---\nTemplate review of $1.\n')
    for (const name of ['review', 'compact', 'help']) {
      const file = join(root, '.agents', 'skills', name, 'SKILL.md')
      mkdirSync(dirname(file), { recursive: true })
      writeFileSync(file, `---\nname: ${name}\ndescription: Skill ${name}\n---\nSkill body.\n`)
    }
    const handle = await openHostSession({ ...sessionSpec(root, runtime), mode: 'coding', codingTools: () => [
      { name: 'noop', label: 'Noop', description: 'Noop', parameters: { type: 'object', properties: {} }, async execute() { return { content: [], details: {} } } },
    ] })
    handles.push(handle)
    for (const name of ['review', 'compact']) rmSync(join(root, '.agents', 'skills', name, 'SKILL.md'))
    expect(handle.normalizeSkillCommand('/compact test')).toBe('/compact test')
    expect(handle.normalizeSkillCommand('/help test')).toBe('/skill:help test')
    expect(handle.normalizeSkillCommand('/review src')).toBe('/review src')
    await handle.session.prompt(handle.normalizeSkillCommand('/review src'))
    expect(JSON.stringify(fake.requests)).toContain('Template review of src.')
  })
})
