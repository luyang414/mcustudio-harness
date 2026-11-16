import { existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { codingFixture } from './coding-fixture.ts'

const fixture = codingFixture()

it('rejects actual child attempts to write, execute, use MCP, ask, delegate, or elevate even when the parent can write', async () => {
  const root = fixture.temp()
  writeFileSync(join(root, 'keep.txt'), 'original')
  const requests: unknown[] = []
  const service = await fixture.open(root, [
    { toolCalls: [{ id: 'child', name: 'Agent', arguments: { subagent_type: 'scout', task: 'read only' } }] },
    { toolCalls: [
      { id: 'write', name: 'write_file', arguments: { path: 'keep.txt', content: 'changed' } },
      { id: 'edit', name: 'edit_file', arguments: { path: 'keep.txt', oldText: 'original', newText: 'changed' } },
      { id: 'delete', name: 'delete_file', arguments: { path: 'keep.txt' } },
      { id: 'move', name: 'move_file', arguments: { from: 'keep.txt', to: 'moved.txt' } },
      { id: 'exec', name: 'exec_command', arguments: { command: 'node', args: ['-e', 'throw new Error("MUST_NOT_EXECUTE")'] } },
      { id: 'mcp', name: 'mcp__fake__write', arguments: { value: 'changed' } },
      { id: 'ask', name: 'ask_user', arguments: { question: 'approve?' } },
      { id: 'recursive', name: 'Agent', arguments: { subagent_type: 'scout', task: 'recursive' } },
      { id: 'elevate', name: 'request_permissions', arguments: { mode: 'danger-full-access' } },
      { id: 'bash', name: 'bash', arguments: { command: 'exit 1' } },
      { id: 'read', name: 'read', arguments: { path: 'keep.txt' } },
    ] },
    { text: 'All forbidden tools unavailable.' },
    { text: 'parent finished' },
  ], { env: { MCU_CODING_SUBAGENTS: '1' }, requests })
  await service.start()
  expect(await service.setPermissionMode('danger-full-access')).toBe(true)
  const before = service.snapshot().coding!.permissionMode
  expect(await service.prompt('delegate')).toBe(true)
  const childContext = JSON.stringify(requests[2])
  for (const id of ['write', 'edit', 'delete', 'move', 'exec', 'mcp', 'ask', 'recursive', 'elevate', 'bash', 'read']) {
    expect(childContext).toContain(`"toolCallId":"${id}"`)
  }
  expect((childContext.match(/Tool .*? not found/gu) ?? []).length).toBe(11)
  expect(readFileSync(join(root, 'keep.txt'), 'utf8')).toBe('original')
  expect(existsSync(join(root, 'moved.txt'))).toBe(false)
  expect(requests).toHaveLength(4)
  expect(service.snapshot().coding!.permissionMode).toBe(before)
})

it('applies workspace, protected-path and junction boundaries to actual child reads', async () => {
  const root = fixture.temp()
  const outside = fixture.temp()
  writeFileSync(join(outside, 'private.txt'), 'OUTSIDE_SENTINEL')
  mkdirSync(join(root, '.git'))
  writeFileSync(join(root, '.git', 'config'), 'GIT_SENTINEL')
  const linked = join(root, 'linked')
  symlinkSync(outside, linked, process.platform === 'win32' ? 'junction' : 'dir')
  const requests: unknown[] = []
  const service = await fixture.open(root, [
    { toolCalls: [{ id: 'child', name: 'Agent', arguments: { subagent_type: 'reviewer', task: 'area review, read only' } }] },
    { toolCalls: [
      { id: 'absolute', name: 'read_file', arguments: { path: join(outside, 'private.txt') } },
      { id: 'traversal', name: 'read_file', arguments: { path: '../private.txt' } },
      { id: 'protected', name: 'read_file', arguments: { path: '.git/config' } },
      { id: 'linked', name: 'read_file', arguments: { path: 'linked/private.txt' } },
      { id: 'transcript', name: 'read_file', arguments: { path: '.mcu-desktop/agent/sessions' } },
    ] },
    { text: 'Denied as expected.' }, { text: 'parent finished' },
  ], { env: { MCU_CODING_SUBAGENTS: '1' }, requests })
  await service.start()
  expect(await service.prompt('delegate')).toBe(true)
  const childContext = JSON.stringify(requests[2])
  expect(childContext).not.toContain('OUTSIDE_SENTINEL')
  expect(childContext).not.toContain('GIT_SENTINEL')
  expect((childContext.match(/"isError":true/gu) ?? []).length).toBe(5)
})
