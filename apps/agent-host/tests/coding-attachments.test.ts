import { restoreLegacyImageMetadata, committedImage, committedToolImage } from '../src/coding-attachments.ts'
import { expect, it } from 'vitest'
import { readdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { parseSnapshot } from '@agent-desktop/desktop-protocol'
import { codingFixture } from './coding-fixture.ts'
import { queryCodingSessions } from '../src/coding-session-queries.ts'

const fixture = codingFixture()
const textUpload = { name: 'notes.txt', data: Buffer.from('independent UTF-8 attachment: 附件').toString('base64') }
const pixel = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGPgEpH7DwABpAE8k4sOtwAAAABJRU5ErkJggg=='

it('忙时只排队完整附件消息，拒绝插话不消费回执', async () => {
  const requests: unknown[] = []
  let release!: () => void
  const gate = new Promise<void>(resolve => { release = resolve })
  const service = await fixture.open(fixture.temp(), [{ text: 'first', waitBeforeFinish: gate }, { text: 'second' }], { vision: true, requests })
  await service.start()
  await service.submitRequest({ requestId: 'active', text: 'start' })
  try {
    const image = await service.stageAttachment({ name: 'pixel.png', mediaType: 'image/png', data: pixel })
    if (image.kind !== 'image') throw new Error('Expected image receipt')
    const next = { requestId: 'queued-image', text: 'look at this', receipts: [image.receiptId] }
    expect(await service.submitRequest({ ...next, delivery: 'steer' })).toEqual({ accepted: false, submissionError: 'attachment-steer-unavailable' })
    expect(await service.submitRequest({ ...next, delivery: 'queue' })).toEqual({ accepted: true })
    expect(service.snapshot().coding?.queue?.items).toEqual([expect.objectContaining({ requestId: next.requestId, text: next.text })])
    expect(await service.submitRequest(next)).toEqual({ accepted: true, duplicate: true })
    release()
    await expect.poll(() => requests.length).toBe(2)
    await expect.poll(() => service.activeTasks()).toHaveLength(0)
    const message = service.snapshot().coding?.messages.find(row => row.requestId === next.requestId)
    expect(message?.blocks).toContainEqual(expect.objectContaining({ type: 'image-attachment', attachment: image.attachment }))
    expect(JSON.stringify(requests[1])).toContain(pixel)
    expect(JSON.stringify(requests)).not.toContain('mcuSubmission')
  } finally { release() }
})

it('排队附件损坏后只显示恢复项，不把正文单独发给模型', async () => {
  const root = fixture.temp()
  const requests: unknown[] = []
  let release!: () => void
  const gate = new Promise<void>(resolve => { release = resolve })
  const service = await fixture.open(root, [{ text: 'first', waitBeforeFinish: gate }], { vision: true, requests })
  await service.start()
  await service.submitRequest({ requestId: 'first', text: 'start' })
  try {
    await expect.poll(() => requests).toHaveLength(1)
    const image = await service.stageAttachment({ name: 'pixel.png', mediaType: 'image/png', data: pixel })
    if (image.kind !== 'image') throw new Error('Expected image receipt')
    expect(await service.submitRequest({ requestId: 'queued', text: 'require this image', receipts: [image.receiptId] })).toEqual({ accepted: true })
    const dir = join(root, '.mcu-desktop', 'submissions')
    const session = join(dir, readdirSync(dir)[0]!)
    const asset = readdirSync(session).find(name => name !== 'receipts.json')!
    writeFileSync(join(session, asset), '{"text":"changed"}')
  } finally { release() }
  await expect.poll(() => service.snapshot().coding?.queue?.recovery?.operation).toBe('submit')
  expect(requests).toHaveLength(1)
  expect(service.snapshot().coding?.messages.some(row => row.requestId === 'queued')).toBe(false)
})

it('consumes session-scoped text receipts and restores original attachment cards from Pi', async () => {
  const root = fixture.temp()
  const service = await fixture.open(root)
  await service.start()
  const initial = service.snapshot().coding!.sessionId
  const staged = await service.stageAttachment(textUpload)
  if (staged.kind !== 'file') throw new Error('Expected a text receipt')
  expect(staged.attachment).toMatchObject({ name: 'notes.txt', bytes: Buffer.from(textUpload.data, 'base64').length })
  const stale = await service.stageAttachment(textUpload)
  if (stale.kind !== 'file') throw new Error('Expected a second text receipt')
  expect(await service.submitAttachments('Read the attachment', [staged.receiptId])).toMatchObject({ accepted: true })
  await expect.poll(() => service.snapshot().runState).toBe('idle')
  expect(await service.submitAttachments('Do not reuse', [staged.receiptId])).toEqual({ accepted: false, attachmentError: 'FILE_NOT_STAGED' })
  const blocks = [
    expect.objectContaining({ type: 'text', text: 'Read the attachment' }),
    expect.objectContaining({ type: 'file-attachment', attachment: staged.attachment }),
  ]
  expect(service.snapshot().coding?.messages[0]?.blocks).toEqual(blocks)
  const next = await service.createSession()
  expect(next).toBeDefined()
  expect(await service.submitAttachments('Wrong session', [stale.receiptId])).toEqual({ accepted: false, attachmentError: 'FILE_NOT_STAGED' })
  expect(await service.switchSession(initial)).toBe(true)
  expect(await service.submitAttachments('Old draft', [stale.receiptId])).toEqual({ accepted: false, attachmentError: 'FILE_NOT_STAGED' })
  expect(service.snapshot().coding?.messages[0]?.blocks).toEqual(blocks)
  expect(parseSnapshot(service.snapshot()).ok).toBe(true)
})

it('rejects images for text-only models and reads back only committed image bytes for a vision model', async () => {
  const textOnly = await fixture.open(fixture.temp())
  await textOnly.start()
  const upload = { name: 'pixel.png', mediaType: 'image/png', data: pixel } as const
  expect(await textOnly.stageAttachment(upload)).toEqual({ kind: 'error', reason: 'MODEL_DOES_NOT_SUPPORT_IMAGES' })
  const vision = await fixture.open(fixture.temp(), undefined, { vision: true })
  await vision.start()
  expect(await vision.stageAttachment({ ...upload, mediaType: 'image/jpeg' })).toEqual({ kind: 'error', reason: 'IMAGE_TYPE_MISMATCH' })
  const truncated = Buffer.from(pixel, 'base64').subarray(0, 33).toString('base64')
  expect(await vision.stageAttachment({ ...upload, data: truncated })).toEqual({ kind: 'error', reason: 'INVALID_IMAGE' })
  const staged = await vision.stageAttachment(upload)
  if (staged.kind !== 'image') throw new Error('Expected an image receipt')
  expect(vision.readImageAttachment(staged.attachment.attachmentId)).toBeUndefined()
  expect(await vision.submitAttachments('', [staged.receiptId])).toMatchObject({ accepted: true })
  await expect.poll(() => vision.snapshot().runState).toBe('idle')
  expect(vision.snapshot().coding?.messages[0]?.blocks).toContainEqual(expect.objectContaining({ type: 'image-attachment', attachment: staged.attachment }))
  expect(vision.readImageAttachment(staged.attachment.attachmentId)).toEqual({ kind: 'imageBytes', attachment: staged.attachment, data: pixel })
})

it('projects and reads a legacy image only when embedded bytes and MIME metadata validate', () => {
  const history = [{ id: 'old-user', message: { role: 'user', content: [
    { type: 'text', text: 'Explain this diagram' }, { type: 'image', mimeType: 'image/png', data: pixel },
    { type: 'text', text: 'Focus on the labels' },
  ] } } as never]
  const metadata = new Map()
  restoreLegacyImageMetadata(history, metadata)
  const attachment = metadata.get('old-user')?.attachments[0]?.attachment
  expect(attachment).toMatchObject({ name: 'image-1', mediaType: 'image/png', width: 1, height: 1 })
  expect(metadata.get('old-user')?.text).toBe('Explain this diagram\nFocus on the labels')
  expect(committedImage(history, metadata, attachment!.attachmentId)).toMatchObject({ kind: 'imageBytes', data: pixel })
  const invalid = new Map()
  restoreLegacyImageMetadata([{ id: 'bad', message: { role: 'user', content: [{ type: 'image', mimeType: 'image/jpeg', data: pixel }] } } as never], invalid)
  expect(invalid.size).toBe(0)
})

it('keeps persisted text and image attachment cards identical in snapshots and history queries', async () => {
  const root = fixture.temp()
  const service = await fixture.open(root, undefined, { vision: true })
  await service.start()
  const text = await service.stageAttachment(textUpload)
  const image = await service.stageAttachment({ name: 'diagram.png', mediaType: 'image/png', data: pixel })
  if (text.kind !== 'file' || image.kind !== 'image') throw new Error('Expected attachment receipts')
  expect(await service.submitAttachments('Explain the attached files', [text.receiptId, image.receiptId])).toMatchObject({ accepted: true })
  await expect.poll(() => service.snapshot().runState).toBe('idle')
  const snapshot = service.snapshot().coding!
  expect(snapshot.messages[0]?.blocks).toEqual([
    expect.objectContaining({ type: 'text', text: 'Explain the attached files' }),
    expect.objectContaining({ type: 'file-attachment', attachment: text.attachment }),
    expect.objectContaining({ type: 'image-attachment', attachment: image.attachment }),
  ])
  const result = await queryCodingSessions([{ workspaceId: 'one', workspaceName: 'One', workspaceRoot: root, stateRoot: join(root, '.mcu-desktop') }], {
    kind: 'history', context: { hostInstanceId: 'host', workspaceId: 'one', sessionId: snapshot.sessionId },
  })
  expect(result.kind === 'history' && result.records.find(row => row.event.type === 'user/message' && (row.event.data['source'] as { kind: string }).kind === 'user')?.event.data['content']).toEqual([
    { type: 'text', text: 'Explain the attached files' },
    { type: 'file', attachment: text.attachment },
    { type: 'image', attachment: image.attachment },
  ])
})

it('reads tool-result images only from validated content and a stable anchor', () => {
  const content = [
    { type: 'text', text: '<path>diagram.png</path>\n<type>image</type>\n<content>\nimage/png image, 1x1 px, 70 bytes\n</content>' },
    { type: 'image', mimeType: 'image/png', data: pixel },
  ]
  const history = [{ id: 'tool-entry', message: { role: 'toolResult', toolCallId: 'read-image-1', content } } as never]
  const image = committedToolImage(history, 'tool-image:tool-entry:1')
  expect(image).toMatchObject({ kind: 'imageBytes', data: pixel, attachment: { mediaType: 'image/png', bytes: 70, width: 1, height: 1 } })
  expect(committedToolImage(history, 'tool-image:read-image-1:1')).toMatchObject({ kind: 'imageBytes', data: pixel })
  expect(committedToolImage(history, 'tool-image:tool-entry:0')).toBeUndefined()
  expect(committedToolImage(history, 'tool-image:tool-entry:2')).toBeUndefined()

  const reused = [
    { id: 'first-result', message: { role: 'toolResult', toolCallId: 'reused', content: [{ type: 'image', mimeType: 'image/png', data: pixel }] } },
    { id: 'second-result', message: { role: 'toolResult', toolCallId: 'reused', content: [{ type: 'image', mimeType: 'image/png', data: pixel }] } },
  ] as never
  expect(committedToolImage(reused, 'tool-image:reused:0')?.attachment.attachmentId).toBe('tool-image:reused:0')

  const corrupted = Buffer.alloc(70).toString('base64')
  const invalid = [{ id: 'bad-tool', message: { role: 'toolResult', toolCallId: 'bad', content: [{ type: 'image', mimeType: 'image/png', data: corrupted }] } } as never]
  expect(committedToolImage(invalid, 'tool-image:bad-tool:0')).toBeUndefined()
})

it('does not return corrupt bytes from persisted image metadata', () => {
  const corrupted = Buffer.alloc(Buffer.from(pixel, 'base64').byteLength).toString('base64')
  const attachment = { attachmentId: 'forged', name: 'pixel.png', bytes: Buffer.from(pixel, 'base64').byteLength, mediaType: 'image/png', width: 1, height: 1 } as const
  const history = [{ id: 'u', message: { role: 'user', content: [{ type: 'image', mimeType: 'image/png', data: corrupted }] } } as never]
  const metadata = new Map([['u', { text: '', attachments: [{ kind: 'image' as const, attachment }] }]])
  expect(committedImage(history, metadata, 'forged')).toBeUndefined()
})

it('reads a valid later legacy image at its original content index', () => {
  const history = [{ id: 'multi', message: { role: 'user', content: [
    { type: 'image', mimeType: 'image/jpeg', data: pixel },
    { type: 'image', mimeType: 'image/png', data: pixel },
  ] } } as never]
  const metadata = new Map()
  restoreLegacyImageMetadata(history, metadata)
  const attachment = metadata.get('multi')?.attachments[0]?.attachment
  expect(attachment?.attachmentId).toBe('multi:legacy-image:1')
  expect(committedImage(history, metadata, attachment!.attachmentId)).toMatchObject({ data: pixel })
})
