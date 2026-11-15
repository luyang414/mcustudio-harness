import { MAX_TEXT_CHARS } from '@agent-desktop/desktop-protocol'
import { expect, it } from 'vitest'
import type { HostMessageEntry } from '@agent-desktop/runtime-pi'
import type { SemanticEvent } from '@agent-desktop/event-store'
import { projectCodingMessages, restoreModelRetries, toolResultFields } from '../src/coding-messages.ts'

const failed = { id: 'pi-error', timestamp: new Date(200).toISOString(), message: {
  role: 'assistant', content: [], timestamp: 100, stopReason: 'error', errorMessage: 'Connection error. Bearer secret-value',
  provider: 'provider', model: 'model',
} } as unknown as HostMessageEntry
const event = (type: string, payload: object, ts = 210) => ({ type, payload, ts: new Date(ts).toISOString() }) as SemanticEvent

it('projects system section patches and long-run time entries before their original messages', () => {
  const history = [
    { id: 'initial', message: { role: 'system', timestamp: 1, content: '', sections: { project_context: 'old rules', skills: 'skill summaries' } } },
    { id: 'user', message: { role: 'user', timestamp: 2, content: 'question' } },
    { ...failed, id: 'answer1' },
    { id: 'time', message: { role: 'custom', customType: 'coding-time-context', timestamp: 300, content: 'updated time', display: false } },
    { id: 'answer2', message: { ...failed.message, timestamp: 301 } },
    { id: 'patch', message: { role: 'system', timestamp: 302, content: '', sections: { project_context: 'new rules', skills: null } } },
    { id: 'user2', message: { role: 'user', timestamp: 303, content: 'followup' } },
  ] as unknown as HostMessageEntry[]
  const projected = projectCodingMessages(history, undefined, false, [])
  expect(projected).toHaveLength(4)
  expect(projected[0]?.contextInjections).toMatchObject([{ kind: 'agent-instructions', text: 'old rules' }, { kind: 'skill-catalog', text: 'skill summaries' }])
  expect(projected[2]?.contextInjections).toMatchObject([{ kind: 'time-context', text: 'updated time' }])
  expect(projected[3]?.contextInjections).toMatchObject([{ kind: 'agent-instructions', text: 'new rules' }, { kind: 'skill-catalog', text: expect.stringContaining('cleared') }])
})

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

it('keeps live read_image references in the tool block before history refresh', () => {
  const image = { attachmentId: 'tool-image:call-1:1', bytes: 70, mediaType: 'image/png', width: 1, height: 1 } as const
  const history = [{ id: 'a', message: { role: 'assistant', timestamp: 1, content: [{ type: 'toolCall', id: 'call-1', name: 'read_image', arguments: { file_path: 'pixel.png' } }] } }] as never
  const [message] = projectCodingMessages(history, undefined, true, [{
    id: 'call-1', name: 'read_image', status: 'completed', args: '{"file_path":"pixel.png"}', images: [image], imagePath: 'C:/work/pixel.png',
  }])
  expect(message?.blocks[0]).toMatchObject({ type: 'tool-call', images: [image], imagePath: 'C:/work/pixel.png' })
})

it('labels an existing image when the current model cannot preview image content', () => {
  const image = { attachmentId: 'img', name: 'pixel.png', bytes: 70, mediaType: 'image/png', width: 1, height: 1 } as const
  const metadata = new Map([['u1', { text: '', attachments: [{ kind: 'image' as const, attachment: image }] }]])
  const [message] = projectCodingMessages([{ id: 'u1', message: { role: 'user', content: [{ type: 'image', mimeType: 'image/png', data: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGPgEpH7DwABpAE8k4sOtwAAAABJRU5ErkJggg==' }] } as never }], undefined, false, [], metadata, undefined, false)
  expect(message?.blocks).toEqual([{ id: 'u1:legacy:0', type: 'legacy-attachment', name: 'pixel.png', kind: 'image', reason: 'unsupported-model' }])
})

it('keeps full tool and message text without changing projection identities', () => {
  const long = 'x'.repeat(MAX_TEXT_CHARS + 1) + 'FINAL_END_MARKER'
  const history = [{ id: 'u', message: { role: 'user', timestamp: 1, content: long } },
    { id: 'a', message: { ...failed.message, content: [{ type: 'toolCall', id: 'call', name: 'read_file', arguments: { text: long } }], stopReason: 'toolUse' } },
    { id: 'r', message: { role: 'toolResult', timestamp: 3, toolCallId: 'call', content: [{ type: 'text', text: long }], isError: false } }] as unknown as HostMessageEntry[]
  const bounded = projectCodingMessages(history, undefined, false, [])
  const full = projectCodingMessages(history, undefined, false, [], undefined, undefined, true, undefined, true)
  expect(full.map(row => row.id)).toEqual(bounded.map(row => row.id))
  expect((full[0]!.blocks[0]! as { text: string }).text.length).toBe(long.length)
  expect((bounded[0]!.blocks[0]! as { text: string }).text.length).toBeLessThanOrEqual(MAX_TEXT_CHARS)
  expect((bounded[0]!.blocks[0]! as { text: string }).text).toContain('FINAL_END_MARKER')
  expect((bounded[1]!.blocks[0]! as { result: string }).result).toContain('FINAL_END_MARKER')
  expect((full[1]!.blocks[0]! as { args: string }).args.length).toBe(JSON.stringify({ text: long }).length)
  expect((full[1]!.blocks[0]! as { result: string }).result.length).toBe(long.length)
  expect((bounded[1]!.blocks[0]! as { result: string }).result.length).toBeLessThan(long.length)
})

it('projects expanded explicit Skill instructions separately from the original user request', () => {
  const rows = projectCodingMessages([{ id: 'u', message: { role: 'user', timestamp: 2,
    content: '<skill name="review" location="C:/skills/review/SKILL.md">\nReview instructions.\n</skill>\n\ncheck this change' } }] as unknown as HostMessageEntry[], undefined, false, [])
  expect(rows[0]?.contextInjections).toMatchObject([{ kind: 'skill-invocation', form: 'instructions', text: 'Review instructions.', source: { name: 'review', path: 'C:/skills/review/SKILL.md' } }])
  expect(rows[0]?.blocks).toMatchObject([{ type: 'text', text: '/skill:review check this change' }])
})

it('attaches structured durable source metadata to section patches', () => {
  const source = { changes: [{ action: 'set', path: 'C:/work/AGENTS.md' }] }
  const rows = projectCodingMessages([{ id: 's', message: { role: 'system', timestamp: 1, content: '', sections: {
    project_context: 'rules', coding_context_sources: JSON.stringify({ project_context: source }) } } },
    { id: 'u', message: { role: 'user', timestamp: 2, content: 'hello' } }] as unknown as HostMessageEntry[], undefined, false, [])
  expect(rows[0]?.contextInjections).toMatchObject([{ text: 'rules', source }])
})

it('bounds ordinary source metadata and retains full provenance with identical context IDs', () => {
  const source = { entries: Array.from({ length: 130 }, (_, index) => ({ name: `s${index}`, description: 'x'.repeat(1000) })) }
  const history = [{ id: 's', message: { role: 'system', timestamp: 1, content: '', sections: { skills: 'catalog', coding_context_sources: `<coding_context_sources>\n${JSON.stringify({ skills: source })}\n</coding_context_sources>` } } },
    { id: 'u', message: { role: 'user', timestamp: 2, content: 'hello' } }] as unknown as HostMessageEntry[]
  const ordinary = projectCodingMessages(history, undefined, false, [])[0]?.contextInjections?.[0]
  const full = projectCodingMessages(history, undefined, false, [], undefined, undefined, true, undefined, true)[0]?.contextInjections?.[0]
  expect(ordinary?.source?.entries).toHaveLength(128)
  expect(ordinary?.source?.entries?.reduce((sum, entry) => sum + entry.description.length, 0)).toBe(65536)
  expect(ordinary?.source?.incomplete).toBe(true)
  expect(full?.source?.entries).toEqual(source.entries)
  expect(full?.id).toBe(ordinary?.id)
})

it('distinguishes display clipping from executor loss in both live and full command records', () => {
  const stdout = 'output'.repeat(4000)
  const result = { content: [{ type: 'text' as const, text: stdout }], details: { stdout, stderr: '', cwd: 'C:/work' } }
  expect(toolResultFields(result, false).truncated).toBeUndefined()
  expect(toolResultFields(result, false).commandOutput?.stdout).toContain('omitted')
  const full = toolResultFields(result, false, true)
  expect(full.commandOutput?.stdout.length).toBe(stdout.length)
  expect(full.truncated).toBeUndefined()
  expect(toolResultFields({ ...result, details: { ...result.details, truncated: true } }, false, true).truncated).toBe(true)
})

it('keeps surrogate pairs intact at both display clipping boundaries', () => {
  const text = '😀'.repeat(10000) + 'END'
  const preview = toolResultFields({ content: [{ type: 'text', text }], details: {} }, false).result!
  expect(preview).toContain('END')
  expect(preview).toContain('omitted')
  expect(preview.length).toBeLessThanOrEqual(16384)
  expect(Buffer.from(preview, 'utf8').toString('utf8') === preview).toBe(true)
})
