import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { codingFixture } from './coding-fixture.ts'

const fixture = codingFixture()

it('rejects a selected template removed or replaced since the command catalog was refreshed', async () => {
  const root = fixture.temp()
  const agentDir = fixture.temp()
  const prompts = join(agentDir, 'prompts')
  mkdirSync(prompts)
  const file = join(prompts, 'report.md')
  writeFileSync(file, 'Summarize $1')
  const service = await fixture.open(root, [{ text: 'ok' }], { env: { MCU_PI_AGENT_DIR: agentDir } })
  await service.start()
  const snapshot = service.snapshot().coding!
  const context = { hostInstanceId: 'test', workspaceId: snapshot.workspaceId, sessionId: snapshot.sessionId }
  const refresh = () => service.codingQuery({ kind: 'skills', context, refresh: true }, [])
  const initial = await refresh()
  expect(initial).toMatchObject({ kind: 'skills', promptTemplates: [{ name: 'report', filePath: file, revision: expect.stringMatching(/^[a-f0-9]{64}$/u) }] })
  if (initial?.kind !== 'skills') throw new Error('Expected a refreshed catalog')
  const expected = initial.promptTemplates![0]!

  rmSync(file)
  await refresh()
  expect(await service.submit('/report board', undefined, undefined, expected)).toEqual({ accepted: false, submissionError: 'prompt-template-unavailable' })
  writeFileSync(file, 'Different template $1')
  await refresh()
  expect(await service.submit('/report board', undefined, undefined, expected)).toEqual({ accepted: false, submissionError: 'prompt-template-unavailable' })
  expect(service.snapshot().transcript).toEqual([])

  const current = await refresh()
  if (current?.kind !== 'skills') throw new Error('Expected a refreshed catalog')
  expect(await service.submit('/report board', undefined, undefined, current.promptTemplates![0]!)).toMatchObject({ accepted: true })
  await vi.waitFor(() => expect(service.snapshot().coding?.messages?.some(message => message.role === 'user' && message.blocks.some(block =>
    block.type === 'text' && block.text === 'Different template board'))).toBe(true))
})
