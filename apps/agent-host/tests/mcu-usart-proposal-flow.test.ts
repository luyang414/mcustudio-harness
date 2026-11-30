import { createFakeModel, type FakeModelHandle } from '../../../packages/runtime-pi/tests/fake-provider.ts'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { thinkingLevelsOf } from '@agent-desktop/runtime-pi'
import { createCodingService } from '../src/coding-service.ts'

async function waitFor(assertion: () => boolean, timeoutMs = 5000): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (assertion()) return
    await new Promise(resolve => setTimeout(resolve, 10))
  }
  throw new Error('timed out waiting for condition')
}

const roots: string[] = []
const models: FakeModelHandle[] = []

afterEach(() => {
  for (const model of models.splice(0)) model.dispose()
  for (const root of roots.splice(0)) {
    try { rmSync(root, { recursive: true, force: true }) } catch { /* best effort */ }
  }
})

function project(): string {
  const root = mkdtempSync(join(tmpdir(), 'mcu-usart-proposal-flow-'))
  roots.push(root)
  writeFileSync(join(root, 'main.c'), 'huart1.Instance = USART1;\nhuart1.Init.BaudRate = 115200;\n', 'utf8')
  return root
}

describe('mcu_usart_proposal flow', () => {
  it('records a read-only proposal without touching the source file', async () => {
    const root = project()
    const fake = await createFakeModel([
      { toolCalls: [{
        id: 'proposal', name: 'mcu_usart_proposal',
        arguments: {
          instance: 'USART1',
          pins: { before: ['PA9', 'PA10'], after: ['PA9', 'PA10'] },
          clock: { before: 'PCLK', after: 'PCLK' },
          baud: { before: 115200, after: 9600 },
          reason: '演示只读建议',
        },
      }] },
      { text: '建议已记录，尚未写入。' },
    ])
    models.push(fake)
    const model = { providerId: 'fake-provider', modelId: 'fake-model', api: 'anthropic-messages' } as const
    const service = createCodingService({ workspaceRoot: root, sessionId: 'proposal-flow', runId: 'proposal-flow', model },
      { MCU_STATE_ROOT: join(root, '.mcustudio-state') }, {
        createModel: async () => ({ runtime: fake.runtime, model: fake.model, config: model, costKnown: true, thinkingLevels: thinkingLevelsOf(fake.model), dispose: () => undefined }),
      })
    try {
      await service.start()
      expect(await service.prompt('先给建议，不要写入')).toBe(true)
      const calls = service.snapshot().coding?.toolCalls ?? []
      expect(calls.find(call => call.id === 'proposal')).toMatchObject({
        name: 'mcu_usart_proposal', status: 'completed',
        usartProposal: { pins: { before: ['PA9', 'PA10'] }, baud: { before: 115200, after: 9600 } },
      })
      expect(readFileSync(join(root, 'main.c'), 'utf8')).toContain('BaudRate = 115200')
    } finally {
      await service.dispose()
    }
  })

  it('cancels before the write tool executes, leaving zero writes', async () => {
    const root = project()
    const fake = await createFakeModel([{
      text: '准备写入。',
      waitForAbort: true,
      toolCalls: [{ id: 'write', name: 'write_file', arguments: { path: 'main.c', content: 'changed' } }],
    }])
    models.push(fake)
    const model = { providerId: 'fake-provider', modelId: 'fake-model', api: 'anthropic-messages' } as const
    const service = createCodingService({ workspaceRoot: root, sessionId: 'cancel-flow', runId: 'cancel-flow', model },
      { MCU_STATE_ROOT: join(root, '.mcustudio-state') }, {
        createModel: async () => ({ runtime: fake.runtime, model: fake.model, config: model, costKnown: true, thinkingLevels: thinkingLevelsOf(fake.model), dispose: () => undefined }),
      })
    try {
      await service.start()
      const pending = service.prompt('准备写入但取消')
      await waitFor(() => service.snapshot().coding?.messages.some(message => message.state === 'streaming') === true)
      await service.abort()
      await pending
      expect(readFileSync(join(root, 'main.c'), 'utf8')).toContain('BaudRate = 115200')
      expect(service.snapshot().coding?.toolCalls.find(call => call.id === 'write')).toBeUndefined()
    } finally {
      await service.dispose()
    }
  })

  it('keeps the real write after a cancel that happens after the write', async () => {
    const root = project()
    const fake = await createFakeModel([
      { toolCalls: [{ id: 'write', name: 'write_file', arguments: { path: 'main.c', content: 'huart1.Init.BaudRate = 9600;\n' } }] },
      { text: '写入后等待取消。', waitForAbort: true },
    ])
    models.push(fake)
    const model = { providerId: 'fake-provider', modelId: 'fake-model', api: 'anthropic-messages' } as const
    const service = createCodingService({ workspaceRoot: root, sessionId: 'write-then-cancel', runId: 'write-then-cancel', model },
      { MCU_STATE_ROOT: join(root, '.mcustudio-state') }, {
        createModel: async () => ({ runtime: fake.runtime, model: fake.model, config: model, costKnown: true, thinkingLevels: thinkingLevelsOf(fake.model), dispose: () => undefined }),
      })
    try {
      await service.start()
      const pending = service.prompt('写入后取消')
      await waitFor(() => service.snapshot().coding?.toolCalls.find(call => call.id === 'write')?.status === 'completed')
      await service.abort()
      await pending
      expect(readFileSync(join(root, 'main.c'), 'utf8')).toContain('BaudRate = 9600')
    } finally {
      await service.dispose()
    }
  })
})
