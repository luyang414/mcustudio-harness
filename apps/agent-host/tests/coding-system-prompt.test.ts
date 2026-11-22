import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { thinkingLevelsOf } from '@agent-desktop/runtime-pi'
import { createCodingService } from '../src/coding-service.ts'
import { buildCodingSystemPrompt } from '../src/coding-system-prompt.ts'
import { createFakeModel } from '../../../packages/runtime-pi/tests/fake-provider.ts'

function systemText(request: unknown): string {
  const args = request as [unknown, { messages: Array<{ role: string; content: string; sections?: Record<string, string | null> }> }]
  // Pi records named section patches on resume; replay them instead of concatenating superseded preambles.
  const sections = new Map<string, string>()
  const content: string[] = []
  for (const message of args[1].messages.filter(message => message.role === 'system')) {
    content.push(message.content)
    for (const [name, text] of Object.entries(message.sections ?? {})) {
      if (text === null) sections.delete(name)
      else sections.set(name, text)
    }
  }
  return [...content, ...sections.values()].join('\n')
}

it('only advertises Agent delegation policy when subagents are enabled', () => {
  const without = buildCodingSystemPrompt('workspace-write', false)
  const withAgents = buildCodingSystemPrompt('workspace-write', false, true)
  expect(without).not.toContain('Use the Agent tool')
  expect(withAgents).toContain('Use the Agent tool')
  expect(withAgents).toContain('At most two Agent calls per turn')
})

it('routes session builds through workflow and the executable/args contract', () => {
  const prompt = buildCodingSystemPrompt('workspace-write', false)
  expect(prompt).toContain('references/session-build.md')
  expect(prompt).toContain('shell variables, pipes or redirection')
  expect(prompt).toContain('To run a bundled Skill script outside the workspace')
  expect(prompt).toContain('request sandboxMode="danger-full-access" on that exec_command call')
  expect(buildCodingSystemPrompt('danger-full-access', false)).not.toContain('To run a bundled Skill script outside the workspace')
  expect(prompt).not.toContain('embed-ai-tool')
})

it('reads current and project builds with the originating session and without knowledge enabled', async () => {
  const root = mkdtempSync(join(tmpdir(), 'coding-build-history-'))
  const fake = await createFakeModel([
    { toolCalls: [{ id: 'current-builds', name: 'mcu_build_results', arguments: {} }] },
    { toolCalls: [{ id: 'single-build', name: 'mcu_build_results', arguments: { operationId: 'op-selected' } }] },
    { toolCalls: [{ id: 'project-builds', name: 'mcu_build_results', arguments: { scope: 'project' } }] },
    { text: '构建记录已读取。' },
  ])
  const config = { providerId: 'fake-provider', modelId: 'fake-model', api: 'anthropic-messages' } as const
  const readProjectBuilds = vi.fn(async (_session: string, scope: 'session' | 'project', operationId?: string) => [{
    operationId: operationId ?? 'op-' + scope, lifecycle: 'ended', outcome: 'failed', hexAvailable: false,
    diagnostics: { phase: 'build' as const, logEvidenceId: 'ev-build', first: { severity: 'error' as const, message: 'SDK.h: No such file' } },
  }])
  const service = createCodingService({ workspaceRoot: root, sessionId: 'build-session', runId: 'build-run', model: config }, { MCU_KNOWLEDGE: '0' }, {
    createModel: async () => ({ runtime: fake.runtime, model: fake.model, config, costKnown: true,
      thinkingLevels: thinkingLevelsOf(fake.model), dispose: () => undefined }),
    readProjectBuilds,
  })
  try {
    await service.start()
    const session = service.snapshot().coding?.sessionId
    expect(await service.prompt('先查看本会话构建，再核对工程历史')).toBe(true)
    expect(readProjectBuilds.mock.calls).toEqual([[session, 'session'], [session, 'session', 'op-selected'], [session, 'project']])
    const toolCalls = service.snapshot().coding?.messages.flatMap(message => message.blocks ?? [])
    expect(toolCalls).toEqual(expect.arrayContaining([
      expect.objectContaining({ toolCallId: 'current-builds', result: expect.stringContaining('op-session') }),
      expect.objectContaining({ toolCallId: 'single-build', result: expect.stringContaining('SDK.h: No such file') }),
      expect.objectContaining({ toolCallId: 'project-builds', result: expect.stringContaining('op-project') }),
    ]))
  } finally {
    await service.dispose()
    fake.dispose()
    rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  }
})

it('真实模型请求使用 DSH 分段提示词、Pi 工程规则及本轮有效权限，切换后不残留旧说明', async () => {
  const root = mkdtempSync(join(tmpdir(), 'coding-prompt-'))
  const rule = 'Project rule: preserve the calibration fixtures.\n'
  writeFileSync(join(root, 'AGENTS.md'), rule)
  const fake = await createFakeModel(Array.from({ length: 5 }, () => ({ text: 'ok' })))
  const config = { providerId: 'fake-provider', modelId: 'fake-model', api: 'anthropic-messages' } as const
  const service = createCodingService({ workspaceRoot: root, sessionId: 'prompt-session', runId: 'prompt-run', model: config }, {}, {
    projectResourceGrants: () => [{ path: 'AGENTS.md', sha256: createHash('sha256').update(rule).digest('hex') }],
    createModel: async () => ({ runtime: fake.runtime, model: fake.model, config, costKnown: true,
      thinkingLevels: thinkingLevelsOf(fake.model), dispose: () => undefined }),
  })
  try {
    await service.start()
    await service.prompt('inspect the project')
    const workspace = systemText(fake.requests.at(-1))
    expect(workspace).toContain('McuStudio Harness')
    expect(workspace).toContain('Project rule: preserve the calibration fixtures.')
    expect(workspace).toContain(root)
    expect(workspace).toContain('fake-model')
    expect(workspace).toContain('Effective permission mode: workspace-write')
    expect(workspace).toContain('exitCode')
    expect(workspace).toContain('references/session-build.md')
    expect(workspace).not.toContain('mcu_build')
    expect(workspace).toMatch(/incomplete.*absence/i)
    expect(workspace).toContain('find_files')
    expect(workspace).toContain('read_image')
    expect(workspace).toContain('run_in_background')
    expect(workspace).toContain('job_output')
    expect(workspace).toContain('todo_write')
    expect(workspace).toContain('status and reason')
    expect(workspace).toContain('key symbols')
    expect(workspace).toContain('continuation offset')
    expect(workspace).toContain('fallback selection from merging')
    expect(workspace).toContain('override order')
    expect(workspace).toContain('defaults as invariants')

    expect(await service.setPermissionMode('danger-full-access')).toBe(true)
    await service.prompt('continue with full access')
    const full = systemText(fake.requests.at(-1))
    expect(full).toContain('Effective permission mode: danger-full-access')
    expect(full).toContain('without per-call user confirmation')
    expect(full).not.toContain('commands require a per-call user confirmation')
    expect(full).not.toContain('Effective permission mode: workspace-write')

    expect(await service.setPermissionMode('workspace-write')).toBe(true)
    await service.prompt('continue with workspace access')
    expect(systemText(fake.requests.at(-1))).toContain('Effective permission mode: workspace-write')
    expect(systemText(fake.requests.at(-1))).not.toContain('without per-call user confirmation')

    expect(await service.setPermissionMode('read-only')).toBe(true)
    await service.prompt('read only')
    expect(systemText(fake.requests.at(-1))).toContain('Effective permission mode: read-only')
    expect(systemText(fake.requests.at(-1))).not.toContain('exec_command')

    expect(await service.setPermissionMode('workspace-write')).toBe(true)
    expect(await service.setPlanMode(true)).toBe(true)
    await service.prompt('make a plan')
    expect(systemText(fake.requests.at(-1))).toContain('exit_plan_mode')
    expect(systemText(fake.requests.at(-1))).not.toContain('exec_command')
    expect(systemText(fake.requests.at(-1))).not.toContain('todo_write')
  } finally {
    await service.dispose()
    fake.dispose()
    rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  }
})
