import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { parseSnapshot } from '@agent-desktop/desktop-protocol'
import { codingFixture } from './coding-fixture.ts'

const fixture = codingFixture()
const pixel = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGPgEpH7DwABpAE8k4sOtwAAAABJRU5ErkJggg=='

it('projects a real Pi read_image result into the DSH image card and durable attachment reader', async () => {
  const root = fixture.temp()
  writeFileSync(join(root, 'diagram.png'), Buffer.from(pixel, 'base64'))
  const requests: unknown[] = []
  const service = await fixture.open(root, [
    { toolCalls: [{ id: 'read-image-1', name: 'read_image', arguments: { file_path: 'diagram.png' } }] },
    { text: 'I can see the diagram.' },
  ], { vision: true, requests })
  await service.start()
  try {
    expect(await service.submitRequest({ requestId: 'read-image-submit', text: 'look at the image' })).toEqual({ accepted: true })
    await expect.poll(() => service.snapshot().runState).toBe('idle')

    const coding = service.snapshot().coding!
    const toolBlock = coding.messages.flatMap(message => message.blocks).find(
      block => block.type === 'tool-call' && block.name === 'read_image',
    )
    expect(toolBlock).toMatchObject({
      type: 'tool-call',
      status: 'completed',
      imagePath: join(root, 'diagram.png'),
      images: [{ attachmentId: expect.stringMatching(/^tool-image:/u), mediaType: 'image/png', width: 1, height: 1 }],
    })
    if (toolBlock?.type !== 'tool-call' || toolBlock.images === undefined) throw new Error('read_image images missing from the projected message')
    const image = toolBlock.images[0]!
    expect(service.readImageAttachment(image.attachmentId)).toMatchObject({ kind: 'imageBytes', data: pixel, attachment: image })
    const liveCall = coding.toolCalls.find(row => row.id === 'read-image-1')
    expect(liveCall?.images).toHaveLength(1)
    expect(service.readImageAttachment(liveCall!.images![0]!.attachmentId)).toMatchObject({ kind: 'imageBytes', data: pixel })

    const result = coding.journal!.records.find(record => record.event.type === 'tool/result' && (record.event.data['meta'] as { localToolName?: string } | undefined)?.localToolName === 'read_image')
    expect(result).toBeDefined()
    const data = result!.event.data as { message: { content: unknown[] }; meta: { path: string } }
    expect(data.meta.path).toBe(join(root, 'diagram.png'))
    expect(data.message.content[0]).toMatchObject({ type: 'text', text: expect.stringMatching(/^<path>diagram\.png<\/path>\n<type>image<\/type>/u) })
    expect(data.message.content[1]).toMatchObject({ type: 'image', attachment: image })

    expect(JSON.stringify(requests)).toContain(pixel)
    expect(parseSnapshot(service.snapshot()).ok).toBe(true)
  } finally {
    await service.dispose()
  }
})

it('keeps a tool-result image readable after reopening the session', async () => {
  const root = fixture.temp()
  writeFileSync(join(root, 'diagram.png'), Buffer.from(pixel, 'base64'))
  const first = await fixture.open(root, [
    { toolCalls: [{ id: 'read-image-persist', name: 'read_image', arguments: { file_path: 'diagram.png' } }] },
    { text: 'done' },
  ], { vision: true })
  await first.start()
  expect(await first.submitRequest({ requestId: 'persist-image', text: 'look' })).toEqual({ accepted: true })
  await expect.poll(() => first.snapshot().runState).toBe('idle')
  const block = first.snapshot().coding!.messages.flatMap(message => message.blocks).find(
    item => item.type === 'tool-call' && item.name === 'read_image',
  )
  if (block?.type !== 'tool-call' || block.images === undefined) throw new Error('image ref missing before reopen')
  const attachment = block.images[0]!
  await first.dispose()

  const reopened = await fixture.open(root, [{ text: 'reopened' }], { vision: true })
  await reopened.start()
  try {
    expect(reopened.snapshot().coding?.messages.flatMap(message => message.blocks).find(
      item => item.type === 'tool-call' && item.name === 'read_image',
    )).toMatchObject({ images: [attachment] })
    expect(reopened.readImageAttachment(attachment.attachmentId)).toMatchObject({ kind: 'imageBytes', data: pixel })
  } finally {
    await reopened.dispose()
  }
})

it('returns an explicit failure when a text-only model calls read_image', async () => {
  const root = fixture.temp()
  writeFileSync(join(root, 'diagram.png'), Buffer.from(pixel, 'base64'))
  const service = await fixture.open(root, [
    { toolCalls: [{ id: 'read-image-text-only', name: 'read_image', arguments: { file_path: 'diagram.png' } }] },
    { text: 'The model could not read the image.' },
  ])
  await service.start()
  try {
    expect(await service.submitRequest({ requestId: 'text-only-image', text: 'look' })).toEqual({ accepted: true })
    await expect.poll(() => service.snapshot().runState).toBe('idle')
    const call = service.snapshot().coding?.toolCalls.find(row => row.id === 'read-image-text-only')
    expect(call).toMatchObject({ status: 'failed' })
    expect(call?.result).toMatch(/requires a model that accepts image input/u)
  } finally {
    await service.dispose()
  }
})
