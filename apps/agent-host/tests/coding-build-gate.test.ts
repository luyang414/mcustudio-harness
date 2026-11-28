import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { thinkingLevelsOf } from '@agent-desktop/runtime-pi'
import { createCodingService } from '../src/coding-service.ts'
import { createFakeModel } from '../../../packages/runtime-pi/tests/fake-provider.ts'

it('blocks flash until a build succeeds, then allows the retry', async () => {
  const root = mkdtempSync(join(tmpdir(), 'mcu-build-gate-'))
  mkdirSync(join(root, 'tools'), { recursive: true })
  writeFileSync(join(root, 'Makefile'), 'all:\n\t@true\n', 'utf8')
  writeFileSync(join(root, 'tools', 'keil_build.py'), "console.log('build ok')\n", 'utf8')
  writeFileSync(join(root, 'tools', 'pyocd_tool.py'), "console.log('flash ok')\n", 'utf8')
  const fake = await createFakeModel([
    { toolCalls: [{ id: 'flash-before-build', name: 'exec_command', arguments: { command: 'node', args: ['tools/pyocd_tool.py', 'flash'] } }] },
    { toolCalls: [{ id: 'build', name: 'exec_command', arguments: { command: 'node', args: ['tools/keil_build.py', 'rebuild'] } }] },
    { toolCalls: [{ id: 'flash-after-build', name: 'exec_command', arguments: { command: 'node', args: ['tools/pyocd_tool.py', 'flash'] } }] },
    { text: 'Build passed and flash completed from the current sources.' },
  ])
  const config = { providerId: 'fake-provider', modelId: 'fake-model', api: 'anthropic-messages' } as const
  const service = createCodingService({
    workspaceRoot: root,
    sessionId: 'build-gate',
    runId: 'build-gate-run',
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
    const prompt = service.prompt('Build the current sources and flash the board.').finally(() => { settled = true })
    const deadline = Date.now() + 15_000
    while (!settled && Date.now() < deadline) {
      await new Promise(done => setTimeout(done, 20))
      const pending = service.snapshot().pending[0]
      if (pending !== undefined) service.decide(pending.id, 'approved')
    }
    expect(await prompt).toBe(true)
    const messages = service.snapshot().coding?.messages ?? []
    const firstFlash = messages
      .flatMap(message => message.blocks)
      .find(block => block.type === 'tool-call' && block.toolCallId === 'flash-before-build')
    expect(firstFlash).toMatchObject({ status: 'failed' })
    expect(JSON.stringify(messages)).toContain('build_before_flash')
    expect(messages.at(-1)?.role).toBe('assistant')
  } finally {
    await service.dispose()
    rmSync(root, { recursive: true, force: true })
  }
})
