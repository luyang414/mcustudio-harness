import { expect, it } from 'vitest'
import type { HostMessageEntry } from '@agent-desktop/runtime-pi'
import type { SemanticEvent } from '@agent-desktop/event-store'
import { projectCodingMessages, restoreModelRetries, toolResultFields } from '../src/coding-messages.ts'

const failed = { id: 'pi-error', timestamp: new Date(200).toISOString(), message: {
  role: 'assistant', content: [], timestamp: 100, stopReason: 'error', errorMessage: 'Connection error. Bearer secret-value',
  provider: 'provider', model: 'model',
} } as unknown as HostMessageEntry
const event = (type: string, payload: object, ts = 210) => ({ type, payload, ts: new Date(ts).toISOString() }) as SemanticEvent

it('空内容模型错误有可读正文，但不把 provider 原始错误中的凭据传给 renderer', () => {
  const [row] = projectCodingMessages([failed], undefined, false, [])
  expect(row).toMatchObject({ state: 'error', blocks: [{ type: 'text', text: expect.stringContaining('连接') }] })
  expect(JSON.stringify(row)).not.toContain('secret-value')
  expect(row?.retry).toBeUndefined()
})

it('仅真实 auto-retry 事件关联到对应模型响应；重载恢复，其他错误不冒充重试', () => {
  const events = [event('model.responded', { runId: 'r', messageId: 'assistant:100' }),
    event('error', { runId: 'r', code: 'auto-retry-start', attempt: 1, maxAttempts: 3, delayMs: 2000 })]
  const retries = restoreModelRetries(events)
  expect(projectCodingMessages([failed], undefined, false, [], undefined, retries)[0]?.retry)
    .toEqual({ timestamp: 210, attempt: 1, maxAttempts: 3, delayMs: 2000 })
  for (const tail of [event('error', { code: 'other' }), event('error', { runId: 'other', code: 'auto-retry-start', attempt: 1, maxAttempts: 3 }),
    event('error', { runId: 'r', code: 'auto-retry-start', attempt: -1, maxAttempts: 3 })]) {
    expect(restoreModelRetries([events[0]!, tail]).size).toBe(0)
  }
  expect(restoreModelRetries([events[0]!, event('model.requested', {}), events[1]!]).size).toBe(0)
})

it('命令超时即使没有非零退出码也投影为失败，取消仍是取消', () => {
  const result = { content: [], details: { stdout: '', stderr: '', cwd: 'C:/work', timedOut: true, exitCode: null } }
  expect(toolResultFields(result, false).status).toBe('failed')
  expect(toolResultFields({ ...result, details: { ...result.details, aborted: true } }, false).status).toBe('cancelled')
})

it('projects legacy text attachment only from embedded source data and uses its basename', () => {
  const [message] = projectCodingMessages([{ id: 'u1', message: { role: 'user', content: 'Read this\n\nAttached files:\n--- folder/old.txt ---\ntrusted\n' } as never }], undefined, false, [])
  expect(message?.blocks).toEqual([{ id: 'u1:text', type: 'text', text: 'Read this' }, { id: 'u1:legacy:0', type: 'file-attachment', attachment: { attachmentId: 'legacy-0-8', name: 'old.txt', bytes: 8 } }])
})

it('does not render a file attachment card when stored metadata has no corresponding source data', () => {
  const metadata = new Map([['u1', { text: '', attachments: [{ kind: 'file' as const, attachment: { attachmentId: 'file-id', name: 'notes.txt', bytes: 5 } }] }]])
  const [message] = projectCodingMessages([{ id: 'u1', message: { role: 'user', content: 'Only a name: notes.txt' } as never }], undefined, false, [], metadata)
  expect(message?.blocks).toEqual([{ id: 'u1:legacy:0', type: 'legacy-attachment', name: 'notes.txt', kind: 'file', reason: 'source-missing' }])
})

it('labels an existing image when the current model cannot preview image content', () => {
  const image = { attachmentId: 'img', name: 'pixel.png', bytes: 70, mediaType: 'image/png', width: 1, height: 1 } as const
  const metadata = new Map([['u1', { text: '', attachments: [{ kind: 'image' as const, attachment: image }] }]])
  const [message] = projectCodingMessages([{ id: 'u1', message: { role: 'user', content: [{ type: 'image', mimeType: 'image/png', data: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGPgEpH7DwABpAE8k4sOtwAAAABJRU5ErkJggg==' }] } as never }], undefined, false, [], metadata, undefined, false)
  expect(message?.blocks).toEqual([{ id: 'u1:legacy:0', type: 'legacy-attachment', name: 'pixel.png', kind: 'image', reason: 'unsupported-model' }])
})
