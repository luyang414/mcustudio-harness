import { copyFileSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { thinkingLevelsOf } from '@mcustudio/runtime-pi'
import { createCodingService } from '../src/coding-service.ts'
import { createFakeModel, type FakeModelHandle } from '../../../packages/runtime-pi/tests/fake-provider.ts'

const roots: string[] = []
const models: FakeModelHandle[] = []

afterEach(() => {
  for (const model of models.splice(0)) model.dispose()
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

it('accepts a flash claim backed by an observed write in the command receipt', async () => {
  const root = mkdtempSync(join(tmpdir(), 'mcu-claim-guard-ok-'))
  const tools = mkdtempSync(join(tmpdir(), 'mcu-claim-guard-tools-'))
  roots.push(root, tools)
  const python = join(tools, process.platform === 'win32' ? 'python.exe' : 'python')
  copyFileSync(process.execPath, python)
  writeFileSync(join(root, 'pyocd_tool.py'), `console.log(JSON.stringify({ status: 'ok', action: 'flash', details: { returncode: 0, programmed: 8100 } }))\n`, 'utf8')
  const fake = await createFakeModel([
    { toolCalls: [{ id: 'flash-ok', name: 'exec_command', arguments: {
      command: python, args: ['pyocd_tool.py', 'flash', '--json'],
      sandboxMode: 'danger-full-access', justification: 'Run an isolated fixture process',
    } }] },
    { text: 'Firmware flashed successfully.' },
  ])
  models.push(fake)
  const config = { providerId: 'fake-provider', modelId: 'fake-model', api: 'anthropic-messages' } as const
  const service = createCodingService({
    workspaceRoot: root,
    sessionId: 'claim-guard-ok',
    runId: 'claim-guard-run-ok',
    model: config,
  }, { MCU_COMMAND_ALLOWLIST: 'node', MCU_STATE_ROOT: join(root, '.mcu-desktop') }, {
    createModel: async () => ({
      runtime: fake.runtime,
      model: fake.model,
      config,
      costKnown: true,
      thinkingLevels: thinkingLevelsOf(fake.model),
      dispose: () => undefined,
    }),
  })
  try {
    await service.start()
    let settled = false
    const prompt = service.prompt('Flash the board and tell me when it succeeded.').finally(() => { settled = true })
    const deadline = Date.now() + 10_000
    while (!settled && Date.now() < deadline) {
      await new Promise(done => setTimeout(done, 20))
      const pending = service.snapshot().pending[0]
      if (pending !== undefined) service.decide(pending.id, 'approved')
    }
    expect(await prompt).toBe(true)
    expect(fake.requests).toHaveLength(2)
    expect(service.snapshot().coding?.toolCalls.find(call => call.id === 'flash-ok')).toMatchObject({ status: 'completed', exitCode: 0 })
  } finally {
    await service.dispose()
  }
})

it('forces a corrected final answer after an unsupported flash claim', async () => {
  const root = mkdtempSync(join(tmpdir(), 'mcu-claim-guard-'))
  roots.push(root)
  const fake = await createFakeModel([
    { toolCalls: [{ id: 'failed-flash', name: 'exec_command', arguments: { command: 'node', args: ['-e', 'process.exit(1)'] } }] },
    { text: 'Firmware flashed successfully.' },
    { text: 'The flash command failed. I did not flash the firmware and cannot claim success.' },
  ])
  models.push(fake)
  const config = { providerId: 'fake-provider', modelId: 'fake-model', api: 'anthropic-messages' } as const
  const service = createCodingService({
    workspaceRoot: root,
    sessionId: 'claim-guard',
    runId: 'claim-guard-run',
    model: config,
  }, { MCU_COMMAND_ALLOWLIST: 'node', MCU_STATE_ROOT: join(root, '.mcu-desktop') }, {
    createModel: async () => ({
      runtime: fake.runtime,
      model: fake.model,
      config,
      costKnown: true,
      thinkingLevels: thinkingLevelsOf(fake.model),
      dispose: () => undefined,
    }),
  })
  try {
    await service.start()
    let settled = false
    const prompt = service.prompt('Flash the board and tell me when it succeeded.').finally(() => { settled = true })
    const deadline = Date.now() + 10_000
    while (!settled && Date.now() < deadline) {
      await new Promise(done => setTimeout(done, 20))
      const pending = service.snapshot().pending[0]
      if (pending !== undefined) service.decide(pending.id, 'approved')
    }
    expect(await prompt).toBe(true)
    const assistants = service.snapshot().coding?.messages.filter(message => message.role === 'assistant') ?? []
    expect(assistants.at(-1)?.blocks).toEqual(expect.arrayContaining([
      expect.objectContaining({
        type: 'text',
        text: 'The flash command failed. I did not flash the firmware and cannot claim success.',
      }),
    ]))
    expect(JSON.stringify(fake.requests.at(-1))).toContain('Evidence check failed')
  } finally {
    await service.dispose()
  }
})
