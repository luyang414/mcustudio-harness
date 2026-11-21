import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { codingFixture } from './coding-fixture.ts'
import { designFixture, knowledgeEnv, managedPrototypeFixture } from './knowledge-fixture.ts'

const fixture = codingFixture()

it('keeps an unverified USART2 pin change out of the review card', async () => {
  const root = fixture.temp()
  const path = join(root, 'uart.c')
  const before = [
    'GPIO_InitStruct.Pin = GPIO_PIN_2 | GPIO_PIN_3;',
    'GPIO_InitStruct.Alternate = GPIO_AF1_USART2;',
    'HAL_GPIO_Init(GPIOA, &GPIO_InitStruct);',
  ].join('\n')
  writeFileSync(path, before)
  const service = await fixture.open(root, [
    { toolCalls: [{ id: 'pin-review', name: 'mcu_peripheral_edit', arguments: {
      summary: '调整 USART2 RX',
      changes: [{ path: 'uart.c', edits: [{ oldText: 'GPIO_PIN_3', newText: 'GPIO_PIN_15' }] }],
    } }] },
    { text: '结束' },
  ], { env: { MCU_KNOWLEDGE: '1' } })
  await service.start()
  let offeredReview = false
  const stop = service.subscribe(snapshot => {
    const pending = snapshot.coding?.questions?.find(item => item.status === 'waiting')
    if (pending === undefined || offeredReview) return
    offeredReview = true
    queueMicrotask(() => { void service.answerQuestion({ ...pending, answers: [{ id: 'peripheral-edit', selected: ['deny'] }] }) })
  })
  try {
    await service.prompt('PA3 已经接了别的东西，能把接收改到 PA15 吗？确认能改才给我看改动')
  } finally {
    stop()
  }
  expect(offeredReview).toBe(false)
  expect(readFileSync(path, 'utf8')).toBe(before)
  const calls = service.snapshot().coding?.messages?.flatMap(message => message.blocks ?? []) ?? []
  expect(calls.find(block => block.type === 'tool-call' && block.toolCallId === 'pin-review')).toMatchObject({
    result: expect.stringContaining('project_unbound'),
  })
})

const design = designFixture()
it.skipIf(!design.available).each(['verified', 'candidate', 'occupied', 'stale'] as const)(
  'checks the actual USART pin route and project binding before writing (%s)', async scenario => {
    const root = fixture.temp()
    const managed = await managedPrototypeFixture(root)
    const path = join(root, 'uart.c')
    const before = 'gpio.Pin = GPIO_PIN_10;\ngpio.Alternate = GPIO_AF1_USART1;\nHAL_GPIO_Init(GPIOA, &gpio);\n'
    const after = before.replace('GPIO_PIN_10', 'GPIO_PIN_15')
    writeFileSync(path, before)
    const service = await fixture.open(root, [
      { toolCalls: [{ id: 'pin-review', name: 'mcu_peripheral_edit', arguments: {
        summary: '修改 USART1 RX',
        changes: [{ path: 'uart.c', edits: [{ oldText: 'GPIO_PIN_10', newText: 'GPIO_PIN_15' }] }],
      } }] },
      { text: '结束' },
    ], { env: knowledgeEnv(root, { MCU_KNOWLEDGE_ROOT: managed.assetsRoot }), knowledge: {
      executor: async ({ document }) => {
        const { contract, request } = document as { contract: string; request: { request_id: string; arguments: Record<string, unknown> } }
        return {
          status: 'receipt', exitCode: 0, stderr: '',
          receipt: {
            contract, request_id: request.request_id, operation: 'facts',
            data: {
              context_ref: request.arguments['context_ref'], status: 'known',
              projection: {
                pads: [10, 15].map(pin => ({ native_name: `PA${pin}`, id: `puya:pad.pa${pin}` })),
                routes: [10, 15].map(pin => ({
                  id: `route:rx.pa${pin}`, pad_ref: `puya:pad.pa${pin}`, instance: managed.target.instance,
                  role: 'rx', when: {}, requires: { [`py:gpioa.afsel${pin}`]: 1 },
                  review_status: pin === 15 && scenario === 'candidate' ? 'candidate' : 'source_checked', evidence_refs: ['fixture:route'],
                })),
                pad_bonds: [{ package_definition_ref: managed.target.package_definition_id, pad_ref: 'puya:pad.pa15' }],
              },
            },
          },
        }
      },
    } })
    await service.start()
    const project = {
      target: managed.target, base: { ...managed.base, project_resources: {
        coverage: ['puya:pad.pa15'], usages: scenario === 'occupied' ? [{ resource_ref: 'puya:pad.pa15' }] : [],
      } },
    }
    service.knowledgeBind({ ...project, release: managed.releaseV1, assets: managed.managedV1 })
    let preview: string | undefined
    const stop = service.subscribe(snapshot => {
      const pending = snapshot.coding?.questions?.find(item => item.status === 'waiting')
      if (pending === undefined || preview !== undefined) return
      preview = pending.questions[0]?.text ?? ''
      queueMicrotask(() => {
        if (scenario === 'stale') service.knowledgeBind({ ...project, release: managed.releaseV2, assets: managed.managedV2 })
        void service.answerQuestion({ ...pending, answers: [{ id: 'peripheral-edit', selected: ['approve'] }] })
      })
    })
    try {
      await service.prompt('核实后修改 USART1 接收脚')
    } finally {
      stop()
    }
    if (scenario === 'verified' || scenario === 'stale') expect(preview).toContain('USART1 RX · PA10 → PA15 · AF1')
    else expect(preview).toBeUndefined()
    expect(readFileSync(path, 'utf8')).toBe(scenario === 'verified' ? after : before)
  },
)

it.each(['approve', 'deny', 'stale'] as const)('binds a peripheral edit to the reviewed bytes (%s)', async scenario => {
  const root = fixture.temp()
  const path = join(root, 'uart.c')
  const before = 'int baud = 9600;\n'
  const after = 'int baud = 115200;\n'
  writeFileSync(path, before)
  const service = await fixture.open(root, [
    { toolCalls: [{ id: 'review', name: 'mcu_peripheral_edit', arguments: {
      summary: 'USART2 9600 → 115200',
      changes: [{ path: 'uart.c', edits: [{ oldText: '9600', newText: '115200' }] }],
    } }] },
    { toolCalls: [{ id: 'bypass', name: 'write_file', arguments: { path: 'uart.c', content: 'bypass' } }] },
    { text: '完成' },
  ], { env: { MCU_KNOWLEDGE: '1' } })
  await service.start()
  const turn = service.prompt('修改 USART2 波特率，先确认具体改动')
  const question = await new Promise<NonNullable<ReturnType<typeof service.snapshot>['coding']>['questions']>((resolve) => {
    const stop = service.subscribe(snapshot => {
      const pending = snapshot.coding?.questions
      if (pending?.some(item => item.status === 'waiting')) {
        stop()
        resolve(pending)
      }
    })
  })
  const pending = question?.find(item => item.status === 'waiting')
  expect(pending?.questions[0]?.text).toContain('115200')
  expect(pending?.questions[0]?.text).toContain('uart.c')
  expect(readFileSync(path, 'utf8')).toBe(before)
  if (pending === undefined) throw new Error('Missing review')
  const editedByUser = '// external change\n' + before
  if (scenario === 'stale') writeFileSync(path, editedByUser)
  expect(await service.answerQuestion({ ...pending, answers: [{
    id: 'peripheral-edit', selected: [scenario === 'deny' ? 'deny' : 'approve'],
  }] })).toMatchObject({ accepted: true })
  await turn
  expect(readFileSync(path, 'utf8')).toBe(scenario === 'approve' ? after : scenario === 'stale' ? editedByUser : before)
  const blocks = service.snapshot().coding?.messages?.flatMap(message => message.blocks ?? []) ?? []
  const result = blocks.find(block => block.type === 'tool-call' && block.toolCallId === 'review')
  if (scenario === 'approve') {
    expect(result).toMatchObject({ fileDiffs: [{ path: 'uart.c', oldText: before, newText: after }] })
  } else {
    expect(result).not.toHaveProperty('fileDiffs')
  }
})
