import { mkdirSync, renameSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { createHash } from 'node:crypto'
import { expect, it } from 'vitest'
import { SemanticEventStore } from '@mcustudio/event-store'
import { parseSnapshot } from '@mcustudio/desktop-protocol'
import { codingFixture } from './coding-fixture.ts'

const fixture = codingFixture()

it('同轮只在真实读取后注入该子目录的已准入规则', async () => {
  const root = fixture.temp()
  for (const dir of ['a', 'b']) {
    mkdirSync(join(root, dir))
    writeFileSync(join(root, dir, 'AGENTS.md'), `SCOPED_RULE_${dir}`)
    writeFileSync(join(root, dir, 'file.txt'), 'evidence')
  }
  writeFileSync(join(root, 'AGENTS.md'), 'ROOT_RULE')
  const requests: unknown[] = []
  const service = await fixture.open(root, [
    { toolCalls: [{ id: 'read-a', name: 'read_file', arguments: { path: 'a/file.txt' } }] },
    { toolCalls: [{ id: 'reread-a', name: 'read_file', arguments: { path: 'a/file.txt' } },
      { id: 'read-b', name: 'read_file', arguments: { path: 'b/file.txt' } }] },
    { text: 'done' },
    { text: 'new session' },
  ], { projectResources: ['AGENTS.md', 'a/AGENTS.md', 'b/AGENTS.md'], requests })
  await service.start()
  await service.prompt('inspect a')
  expect(JSON.stringify(requests[0])).toContain('ROOT_RULE')
  expect(JSON.stringify(requests[0])).not.toMatch(/SCOPED_RULE_/u)
  expect(JSON.stringify(requests[1])).toContain('SCOPED_RULE_a')
  expect(JSON.stringify(requests[1])).not.toContain('SCOPED_RULE_b')
  expect(JSON.stringify(requests[2]).match(/SCOPED_RULE_a/gu)).toHaveLength(1)
  expect(JSON.stringify(requests[2])).toContain('SCOPED_RULE_b')
  expect(service.snapshot().coding?.messages.flatMap(row => row.contextInjections ?? []).flatMap(row => row.source?.changes ?? []))
    .toContainEqual(expect.objectContaining({ path: join(root, 'a', 'AGENTS.md'), action: 'set' }))
  expect(await service.createSession()).toBeTruthy()
  await service.prompt('start with empty history')
  expect(JSON.stringify(requests[3])).toContain('ROOT_RULE')
  expect(JSON.stringify(requests[3])).not.toMatch(/SCOPED_RULE_/u)
})

it('06′ 真实 find_files / search_files 结果把子目录规则注入下一次模型请求', async () => {
  const root = fixture.temp()
  for (const dir of ['a', 'b']) {
    mkdirSync(join(root, dir))
    writeFileSync(join(root, dir, 'AGENTS.md'), `SCOPED_RULE_${dir}`)
    writeFileSync(join(root, dir, 'file.txt'), 'evidence')
  }
  writeFileSync(join(root, 'AGENTS.md'), 'ROOT_RULE')
  const requests: unknown[] = []
  const service = await fixture.open(root, [
    { toolCalls: [{ id: 'find-a', name: 'find_files', arguments: { pattern: 'a/*.txt' } }] },
    { toolCalls: [{ id: 'search-all', name: 'search_files', arguments: { pattern: 'evidence' } }] },
    { text: 'done' },
  ], { projectResources: ['AGENTS.md', 'a/AGENTS.md', 'b/AGENTS.md'], requests })
  await service.start()
  await service.prompt('inspect')
  expect(requests.length).toBeGreaterThanOrEqual(3)
  // 首轮只有根规则；真实 find_files 触达 a 后，下一次请求才出现 a 的规则。
  expect(JSON.stringify(requests[0])).toContain('ROOT_RULE')
  expect(JSON.stringify(requests[0])).not.toMatch(/SCOPED_RULE_/u)
  expect(JSON.stringify(requests[1])).toContain('SCOPED_RULE_a')
  expect(JSON.stringify(requests[1])).not.toContain('SCOPED_RULE_b')
  // 真实 search_files 命中 a 与 b 两个目录后，两条规则各出现一次（有界、不重复）。
  expect(JSON.stringify(requests[2]).match(/SCOPED_RULE_a/gu)).toHaveLength(1)
  expect(JSON.stringify(requests[2])).toContain('SCOPED_RULE_b')
})

it('Host 从工作区外载入精确授权，更新文件后原授权失效', async () => {
  const root = fixture.temp()
  const preferences = fixture.temp()
  const path = join(root, 'AGENTS.md')
  writeFileSync(path, 'APPROVED_VERSION')
  writeFileSync(join(preferences, 'project-resource-grants.json'), JSON.stringify({ workspaces: [{ root, files: [
    { path: 'AGENTS.md', sha256: createHash('sha256').update('APPROVED_VERSION').digest('hex') },
  ] }] }))
  const requests: unknown[] = []
  const service = await fixture.open(root, [{ text: 'first' }, { text: 'second' }], { env: { MCU_PREFERENCE_DIR: preferences }, requests })
  await service.start()
  await service.prompt('first')
  writeFileSync(path, 'UNAPPROVED_VERSION')
  await service.prompt('second')
  expect(JSON.stringify(requests[0])).toContain('APPROVED_VERSION')
  expect(JSON.stringify(requests[1])).not.toMatch(/(?:APPROVED_VERSION|UNAPPROVED_VERSION)/u)
})

it('根规则路径授权在重开和外部编辑后加载最新正文，丢失或撤权时移除', async () => {
  const root = fixture.temp()
  const preferences = fixture.temp()
  const stateRoot = join(preferences, 'state')
  const grantFile = join(preferences, 'project-resource-grants.json')
  const path = join(root, 'AGENTS.md')
  const grant = (files: unknown[]) => writeFileSync(grantFile, JSON.stringify({ workspaces: [{ root, files }] }))
  grant([{ path: 'AGENTS.md' }, { path: 'CLAUDE.md' }, { path: 'nested/AGENTS.md' }])
  writeFileSync(path, 'FIRST_ROOT_RULE\nSee extra.md.')
  writeFileSync(join(root, 'CLAUDE.md'), '@AGENTS.md')
  writeFileSync(join(root, 'extra.md'), 'EXTRA_REFERENCE')
  const env = { MCU_PREFERENCE_DIR: preferences, MCU_STATE_ROOT: stateRoot }
  const first: unknown[] = []
  const service = await fixture.open(root, [{ text: 'ok' }], { requests: first, env })
  await service.start()
  await service.prompt('first')
  expect(JSON.stringify(first[0]).match(/FIRST_ROOT_RULE/gu)).toHaveLength(1)
  expect(JSON.stringify(first[0])).not.toMatch(/@AGENTS\.md|EXTRA_REFERENCE/u)
  await service.dispose()

  const requests: unknown[] = []
  const reopened = await fixture.open(root, Array.from({ length: 6 }, () => ({ text: 'ok' })), { requests, env })
  await reopened.start()
  await reopened.prompt('reopen')
  expect(JSON.stringify(requests[0]).match(/FIRST_ROOT_RULE/gu)).toHaveLength(1)
  writeFileSync(path, 'EDITED_ROOT_RULE')
  await reopened.prompt('edit')
  expect(JSON.stringify(requests[1]).match(/EDITED_ROOT_RULE/gu)).toHaveLength(1)
  expect(JSON.stringify(requests[1])).not.toContain('FIRST_ROOT_RULE')
  writeFileSync(join(root, 'new.md'), 'REPLACED_ROOT_RULE')
  renameSync(join(root, 'new.md'), path)
  await reopened.prompt('replace')
  expect(JSON.stringify(requests[2]).match(/REPLACED_ROOT_RULE/gu)).toHaveLength(1)
  unlinkSync(path)
  await reopened.prompt('delete')
  expect(JSON.stringify(requests[3])).not.toContain('REPLACED_ROOT_RULE')
  expect(reopened.snapshot().coding?.messages.flatMap(message => message.contextInjections ?? []))
    .toEqual(expect.arrayContaining([expect.objectContaining({ text: expect.stringContaining('AGENTS.md 未加载') })]))

  const outside = fixture.temp()
  writeFileSync(join(outside, 'outside.md'), 'OUTSIDE_ROOT_RULE')
  symlinkSync(outside, path, 'junction')
  await reopened.prompt('link')
  expect(JSON.stringify(requests[4])).not.toMatch(/OUTSIDE_ROOT_RULE|REPLACED_ROOT_RULE/u)
  unlinkSync(path)
  writeFileSync(path, 'REVOKED_ROOT_RULE')
  grant([{ path: 'AGENTS.md', sha256: null }])
  await reopened.prompt('revoke')
  expect(JSON.stringify(requests[5])).not.toContain('REVOKED_ROOT_RULE')
})

it('根规则超出上下文预算时说明原因，缩短后下一次请求恢复加载', async () => {
  const root = fixture.temp()
  const preferences = fixture.temp()
  const path = join(root, 'AGENTS.md')
  writeFileSync(path, 'OVERSIZED_ROOT_RULE\n' + '规'.repeat(24 * 1024))
  writeFileSync(join(preferences, 'project-resource-grants.json'), JSON.stringify({
    workspaces: [{ root, files: [{ path: 'AGENTS.md' }] }],
  }))
  const requests: unknown[] = []
  const service = await fixture.open(root, [{ text: 'ok' }, { text: 'ok' }], {
    requests, env: { MCU_PREFERENCE_DIR: preferences },
  })
  await service.start()
  await service.prompt('检查工程规则')
  expect(JSON.stringify(requests[0])).not.toContain('OVERSIZED_ROOT_RULE')
  expect(service.snapshot().coding?.messages.flatMap(message => message.contextInjections ?? []))
    .toContainEqual(expect.objectContaining({ text: expect.stringContaining('超出 64 KiB 工程规则上下文预算') }))

  writeFileSync(path, 'SHORT_ROOT_RULE')
  await service.prompt('检查修改后的工程规则')
  expect(JSON.stringify(requests[1]).match(/SHORT_ROOT_RULE/gu)).toHaveLength(1)
})

it('上下文明细覆盖真实系统提示、工具定义和读取到的文件，重开仍可计算', async () => {
  const root = fixture.temp()
  writeFileSync(join(root, 'context.txt'), 'context from file\n'.repeat(1000))
  const service = await fixture.open(root, [
    { toolCalls: [{ id: 'read-context', name: 'read_file', arguments: { path: 'context.txt' } }] },
    { text: '已读取资料', usage: { input: 6000, output: 20, totalTokens: 6020 } },
  ], { contextWindow: 1_000_000 })
  await service.start()
  await service.prompt('检查文件中的资料')
  const usage = service.snapshot().coding?.contextUsage
  expect(usage?.contextWindow).toBe(1_000_000)
  expect(usage?.breakdown?.systemTokens).toBeGreaterThan(0)
  expect(usage?.breakdown?.toolsTokens).toBeGreaterThan(0)
  expect(usage?.breakdown?.messageTokens).toBeGreaterThan(4000)
  expect(parseSnapshot(service.snapshot()).ok).toBe(true)
  await service.dispose()
  const reopened = await fixture.open(root)
  await reopened.start()
  const reopenedBreakdown = reopened.snapshot().coding?.contextUsage?.breakdown
  // 静态前缀可重算一致；动态后缀（时间/状态栏）会随会话进度变化，不能要求逐 token 相等。
  expect(reopenedBreakdown?.systemTokens).toBeGreaterThan(0)
  expect(reopenedBreakdown?.toolsTokens).toBe(usage?.breakdown?.toolsTokens)
  expect(reopenedBreakdown?.messageTokens).toBeGreaterThan(4000)
})

it('publishes the configured one-million-token model window to the context meter', async () => {
  const service = await fixture.open(fixture.temp(), [{ text: 'ready' }], { contextWindow: 1_000_000 })
  await service.start()
  expect(service.snapshot().coding?.contextUsage?.contextWindow).toBe(1_000_000)
})

it('compacts the real Pi session, preserves visible history and resumes with fresh usage', async () => {
  const root = fixture.temp()
  const agentDir = join(root, '.mcu-desktop', 'agent')
  mkdirSync(agentDir, { recursive: true })
  writeFileSync(join(agentDir, 'settings.json'), JSON.stringify({ compaction: { enabled: false, keepRecentTokens: 100 } }))
  const usage = { input: 1500, output: 30, totalTokens: 1530 }
  const service = await fixture.open(root, [
    { text: 'first reply', usage }, { text: 'second reply', usage }, { text: 'the durable compaction summary' }, { text: 'continued', usage },
  ])
  await service.start()
  await service.prompt('old context '.repeat(350))
  await service.prompt('recent context '.repeat(60))
  const before = service.snapshot().coding!
  expect(before.contextUsage?.tokens).toBeGreaterThan(0)
  const compact = service.compactContext()
  try {
    expect(service.snapshot().coding?.compacting).toBe(true)
    expect(await service.submit('this must not race with compaction')).toEqual({ accepted: false })
    expect(await service.compactContext()).toBe(false)
    expect(await service.createSession()).toBeUndefined()
    expect(await compact).toBe(true)
    expect(await service.compactContextOutcome()).toBe('already-compacted')
    expect(await service.compactContext()).toBe(false)
  } finally { await compact.catch(() => undefined) }
  const after = service.snapshot()
  expect(after.coding?.messages).toEqual(before.messages)
  expect(after.coding?.contextUsage).toEqual({ tokens: null, contextWindow: 8192, percent: null })
  expect(parseSnapshot(after).ok).toBe(true)
  expect(await service.prompt('continue after compaction')).toBe(true)
  expect(service.snapshot().coding?.messages.at(-1)?.blocks[0]).toMatchObject({ text: 'continued' })
  expect(service.snapshot().coding?.contextUsage?.tokens).toBeGreaterThan(0)
})

it('reports a too-small manual compaction without recording a failed compaction', async () => {
  const root = fixture.temp()
  const service = await fixture.open(root, [{ text: 'ok' }])
  await service.start()
  expect(await service.compactContextOutcome()).toBe('session-too-small')
  expect(await service.compactContext()).toBe(false)
  const events = SemanticEventStore.open(join(root, '.mcu-desktop', 'events')).read('test-session')
  expect(events.some(event => event.type === 'model.attempt.started')).toBe(false)
  const failures = events
    .filter(event => event.type === 'error' && (event.payload as Record<string, unknown>)['code'] === 'compaction-failed')
  expect(failures).toHaveLength(0)
})

it('keeps a real summary model failure instead of treating it as a no-op', async () => {
  const root = fixture.temp()
  const agentDir = join(root, '.mcu-desktop', 'agent')
  mkdirSync(agentDir, { recursive: true })
  writeFileSync(join(agentDir, 'settings.json'), JSON.stringify({ compaction: { enabled: false, keepRecentTokens: 100 } }))
  const service = await fixture.open(root, [
    { text: 'first reply' }, { text: 'second reply' }, { errorMessage: 'gateway error: session too small' },
  ])
  await service.start()
  await service.prompt('old context '.repeat(350))
  await service.prompt('recent context '.repeat(60))
  await expect(service.compactContextOutcome()).rejects.toThrow(/session too small/u)
  const failures = SemanticEventStore.open(join(root, '.mcu-desktop', 'events')).read('test-session')
    .filter(event => event.type === 'error' && (event.payload as Record<string, unknown>)['code'] === 'compaction-failed')
  expect(failures).toHaveLength(1)
})
