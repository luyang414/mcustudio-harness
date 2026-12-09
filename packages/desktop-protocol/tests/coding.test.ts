import { describe, expect, it } from 'vitest'
import { journalToolPresentation, journalToolResultPresentation, MAX_TEXT_CHARS, parseSnapshot, parseHostParams } from '@mcustudio/desktop-protocol'
import { expectErr, expectOk, snapshotRecord } from './fixture.js'

const text = { type: 'text', id: 'block-1', text: '检查文件' }
const call = { type: 'tool-call', id: 'block-2', toolCallId: 'call-1', name: 'read_file', args: '{}', status: 'completed' }
const message = { role: 'assistant', id: 'assistant-1', sourceId: 'pi-1', turnId: 'user-1', state: 'complete', timestamp: 1, blocks: [text, call] }

function snapshot(messages: unknown) {
  return {
    ...snapshotRecord(),
    session: { status: 'ready', mode: 'coding' },
    coding: { workspaceRoot: 'C:\\work', workspaceId: 'workspace-1', sessionId: 'session-1', permissionMode: 'read-only', toolCalls: [], messages },
  }
}

it('round-trips a board proposal as part of its parsed netlist and validates its identity and target', () => {
  const base = snapshot([])
  const bindingProposal = {
    id: '4aa725b6-f3a4-417f-a72c-c6fa5e127706', detailsRevision: `sha256:${'a'.repeat(64)}`,
    componentRef: 'U18', target: { path: 'firmware.uvprojx', toolchain: 'MDK-ARM', selector: 'Debug', part: 'PY32F072ExB' },
    boardName: 'START', boardRevision: 'V2',
  }
  const preview = { id: 'preview', status: 'ready', fileName: 'board.NET', componentCount: 2, netCount: 1 }
  const receipt = { name: 'START', revision: 'V2', componentRef: 'U18' }
  const parse = (boardImport: unknown) => parseSnapshot({ ...base, coding: { ...base.coding, boardImport } })
  expect(expectOk(parse(preview)).coding?.boardImport).toEqual(preview)
  expect(expectOk(parse({ ...preview, bindingProposal })).coding?.boardImport).toEqual({ ...preview, bindingProposal })
  expect(expectOk(parse({ ...preview, savedBinding: receipt })).coding?.boardImport).toEqual({ ...preview, savedBinding: receipt })
  for (const change of [{ id: 'preview' }, { detailsRevision: null }, { boardName: ' ' }, { target: { ...bindingProposal.target, selector: 1 } }]) {
    expect(parse({ ...preview, bindingProposal: { ...bindingProposal, ...change } }).ok).toBe(false)
  }
  for (const change of [{ name: ' ' }, { revision: '' }, { componentRef: 'U18\n' }, { name: 1 }]) {
    expect(parse({ ...preview, savedBinding: { ...receipt, ...change } }).ok).toBe(false)
  }
})

describe('Coding message projection', () => {
  it('模型重试证据往返保留并拒绝无效、越界或非错误消息的重试', () => {
    const retry = { timestamp: 2, attempt: 1, maxAttempts: 3, delayMs: 2000 }
    const row = { ...message, state: 'error', retry }
    expect(expectOk(parseSnapshot(snapshot([row]))).coding?.messages[0]).toEqual(row)
    for (const invalid of [{ ...retry, attempt: 0 }, { ...retry, attempt: 4 }, { ...retry, timestamp: -1 }, { ...retry, delayMs: -1 }, { ...retry, maxAttempts: 1.5 }]) {
      expect(parseSnapshot(snapshot([{ ...row, retry: invalid }])).ok).toBe(false)
    }
    expect(parseSnapshot(snapshot([{ ...row, state: 'complete' }])).ok).toBe(false)
    expect(parseSnapshot(snapshot([{ ...row, role: 'user' }])).ok).toBe(false)
  })
  it('保留上下文估算明细并拒绝不完整或负数的分类计数', () => {
    const base = snapshot([])
    const contextUsage = { tokens: 1500, percent: 0, contextWindow: 1_000_000, breakdown: { systemTokens: 200, toolsTokens: 300, messageTokens: 1000 } }
    expect(expectOk(parseSnapshot({ ...base, coding: { ...base.coding, contextUsage } })).coding?.contextUsage).toEqual(contextUsage)
    for (const breakdown of [{ systemTokens: 200 }, { systemTokens: 200, toolsTokens: -1, messageTokens: 1000 }]) {
      expect(parseSnapshot({ ...base, coding: { ...base.coding, contextUsage: { ...contextUsage, breakdown } } }).ok).toBe(false)
    }
  })
  it('preserves unknown usage after compaction while retaining model capacity', () => {
    const base = snapshot([])
    const contextUsage = { tokens: null, percent: null, contextWindow: 8192 }
    expect(expectOk(parseSnapshot({ ...base, coding: { ...base.coding, contextUsage } })).coding?.contextUsage).toEqual(contextUsage)
  })
  it('preserves long file paths and unsigned Windows process exit codes', () => {
    const block = { ...call, exitCode: 0xC0000005, fileDiffs: [{ path: 'segment/'.repeat(30) + 'file.ts', oldText: 'old', newText: 'new' }], commandOutput: { stdout: '', stderr: 'crashed', cwd: 'C:/work', timedOut: false } }
    expect(expectOk(parseSnapshot(snapshot([{ ...message, blocks: [block] }]))).coding?.messages[0]?.blocks[0]).toEqual(block)
    expect(parseSnapshot(snapshot([{ ...message, blocks: [{ ...block, fileDiffs: [{ ...block.fileDiffs[0], newText: 'x'.repeat(256 * 1024 + 1) }] }] }])).ok).toBe(false)
  })
  it('keeps the applied Diff for an approved group of peripheral edits', () => {
    const fileDiffs = ['src/main.c', 'src/msp.c', 'inc/uart.h'].map(path => ({ path, oldText: 'old', newText: 'new' }))
    const block = { ...call, name: 'mcu_peripheral_edit', fileDiffs }
    expect(expectOk(parseSnapshot(snapshot([{ ...message, blocks: [block] }]))).coding?.messages[0]?.blocks[0]).toEqual(block)
    expect(parseSnapshot(snapshot([{ ...message, blocks: [{ ...block, name: 'edit_file' }] }])).ok).toBe(false)
  })
  it('keeps ordered content and stable IDs across the wire', () => {
    expect(expectOk(parseSnapshot(snapshot([message]))).coding?.messages).toEqual([message])
  })
  it('preserves durable tool-result image references and rejects malformed image cards', () => {
    const image = { attachmentId: 'tool-image:entry-1:1', bytes: 70, mediaType: 'image/png', width: 1, height: 1 }
    const imageCall = { ...call, name: 'read_image', images: [image], imagePath: 'C:\\work\\diagram.png' }
    expect(expectOk(parseSnapshot(snapshot([{ ...message, blocks: [imageCall] }]))).coding?.messages[0]?.blocks[0]).toEqual(imageCall)
    expect(parseSnapshot(snapshot([{ ...message, blocks: [{ ...imageCall, images: [{ ...image, bytes: 0 }] }] }])).ok).toBe(false)
    expect(parseSnapshot(snapshot([{ ...message, blocks: [{ ...imageCall, images: [{ ...image, width: 5000 }] }] }])).ok).toBe(false)
    expect(parseSnapshot(snapshot([{ ...message, blocks: [{ ...imageCall, images: Array.from({ length: 5 }, () => image) }] }])).ok).toBe(false)
  })
  it('emits the original read_image card content and absolute path metadata', () => {
    const image = { attachmentId: 'tool-image:entry-1:1', bytes: 70, mediaType: 'image/png', width: 1, height: 1 }
    const envelope = '<path>diagram.png</path>\n<type>image</type>\n<content>\nimage/png image, 1x1 px, 70 bytes\n</content>'
    const result = journalToolResultPresentation({ ...call, name: 'read_image', result: envelope, images: [image], imagePath: 'C:\\work\\diagram.png' } as never)
    expect(result.content).toEqual([{ type: 'text', text: envelope }, { type: 'image', attachment: image }])
    expect(result.meta).toMatchObject({ localToolName: 'read_image', path: 'C:\\work\\diagram.png' })
  })
  it('maps local file mutations to DSH write/edit arguments for produced files', () => {
    const write = journalToolPresentation({
      ...call, name: 'write_file', args: JSON.stringify({ path: 'src/app.ts', content: 'export const id = 1\n' }),
    } as never)
    expect(write.name).toBe('write')
    expect(JSON.parse(write.arguments)).toMatchObject({ file_path: 'src/app.ts', content: 'export const id = 1\n' })

    const edit = journalToolPresentation({
      ...call, name: 'edit_file', args: JSON.stringify({ path: 'src/app.ts', edits: [{ oldText: 'id = 1', newText: 'id = 2' }] }),
    } as never)
    expect(edit.name).toBe('edit')
    expect(JSON.parse(edit.arguments)).toMatchObject({ file_path: 'src/app.ts', old_string: 'id = 1', new_string: 'id = 2' })
  })
  it('maps run_in_background exec_command calls to the original background terminal card', () => {
    const presentation = journalToolPresentation({
      ...call,
      name: 'exec_command',
      args: JSON.stringify({ command: 'node', args: ['server.mjs'], run_in_background: true, cwd: 'src' }),
    } as never)
    expect(presentation.name).toBe('bash')
    expect(JSON.parse(presentation.arguments)).toMatchObject({ command: 'node server.mjs', run_in_background: true, workdir: 'src' })
  })

  it('round-trips bounded subagent details and rejects negative usage', () => {
    const subagent = {
      childSessionId: 'child-1', roleName: 'scout', task: 'inspect', status: 'completed',
      usage: { input: 1, output: 2, cacheRead: 0, cacheWrite: 0, cost: 0.25, turns: 1, contextTokens: 10 }, durationMs: 20,
    }
    const block = { ...call, id: 'block-3', name: 'Agent', subagent }
    expect(expectOk(parseSnapshot(snapshot([{ ...message, blocks: [block] }]))).coding?.messages[0]?.blocks[0]).toEqual(block)
    expect(parseSnapshot(snapshot([{ ...message, blocks: [{ ...block, subagent: { ...subagent, usage: { ...subagent.usage, input: -1 } } }] }])).ok).toBe(false)
    const measured = { ...block, subagent: { ...subagent, usage: { ...subagent.usage, modelAttempts: 2, toolCalls: 3, measured: true } } }
    expect(expectOk(parseSnapshot(snapshot([{ ...message, blocks: [measured] }]))).coding?.messages[0]?.blocks[0]).toEqual(measured)
    for (const invalid of [{ toolCalls: -1 }, { modelAttempts: 0.5 }, { measured: 'true' }]) {
      expect(parseSnapshot(snapshot([{ ...message, blocks: [{ ...block, subagent: { ...subagent, usage: { ...subagent.usage, ...invalid } } }] }])).ok).toBe(false)
    }
  })

  it.each([
    ['messages', undefined],
    ['messages[0].id', [{ ...message, id: '' }]],
    ['messages[0].sourceId', [{ ...message, sourceId: undefined }]],
    ['messages[1].id', [message, { ...message, sourceId: 'pi-2' }]],
    ['messages[1].sourceId', [message, { ...message, id: 'assistant-2' }]],
    ['messages[0].blocks[1].id', [{ ...message, blocks: [text, text] }]],
    ['messages[0].blocks[0].type', [{ ...message, blocks: [{ ...text, type: 'unknown' }] }]],
    ['messages[0].blocks[0].text', [{ ...message, blocks: [{ ...text, text: 'x'.repeat(MAX_TEXT_CHARS + 1) }] }]],
  ])('rejects invalid %s', (field, value) => {
    expect(expectErr(parseSnapshot(snapshot(value))).path).toBe(`snapshot.coding.${field}`)
  })
})

describe('DSH 目标与计划动作', () => {
  const context = { hostInstanceId: 'host-1', workspaceId: 'workspace-1', sessionId: 'session-1' }

  it('只接收完整且有界的目标变更参数和计划状态', () => {
    expect(expectOk(parseHostParams('codingAction', { kind: 'goal', operation: 'create', context, objective: '修复登录', maxGoalRounds: 12 })))
      .toEqual({ kind: 'goal', operation: 'create', context, objective: '修复登录', maxGoalRounds: 12 })
    expect(expectOk(parseHostParams('codingAction', { kind: 'goal', operation: 'pause', context, id: 'goal-1', revision: 2 })))
      .toEqual({ kind: 'goal', operation: 'pause', context, id: 'goal-1', revision: 2 })
    expect(expectOk(parseHostParams('codingAction', { kind: 'setPlanMode', context, active: true })))
      .toEqual({ kind: 'setPlanMode', context, active: true })
    expect(expectErr(parseHostParams('codingAction', { kind: 'goal', operation: 'create', context, objective: ' ', maxGoalRounds: 12 })).path)
      .toBe('params.objective')
    expect(expectErr(parseHostParams('codingAction', { kind: 'setPlanMode', context, active: 'true' })).path)
      .toBe('params.active')
  })
})

describe('scoped Coding actions', () => {
  const context = { hostInstanceId: 'host-1', workspaceId: 'workspace-1', sessionId: 'session-1' }

  it('admits compaction only with a complete session scope', () => {
    expect(expectOk(parseHostParams('codingAction', { kind: 'compact', context }))).toEqual({ kind: 'compact', context })
    expect(expectErr(parseHostParams('codingAction', { kind: 'compact', context: { ...context, sessionId: '' } })).path).toBe('params.context.sessionId')
  })

  it('preserves the action scope and accepts text-only prompts', () => {
    const action = { kind: 'prompt', context, text: 'check the file' }
    expect(expectOk(parseHostParams('codingAction', action))).toEqual(action)
    expect(expectErr(parseHostParams('codingAction', { ...action, attachments: ['secret.txt'] })).path).toBe('params.attachments')
  })

  it('preserves a valid board import path on a Coding prompt', () => {
    const prompt = { kind: 'prompt', context, text: 'Import the board', boardImportPath: 'C:/work/board.NET' }
    expect(expectOk(parseHostParams('codingAction', prompt))).toEqual(prompt)
    expect(expectErr(parseHostParams('codingAction', { ...prompt, boardImportPath: 'board.NET' })).path)
      .toBe('params.boardImportPath')
  })

  it('validates queue and steer delivery plus every queue update operation', () => {
    const prompt = { kind: 'prompt', context, text: 'follow up', delivery: 'queue' }
    expect(expectOk(parseHostParams('codingAction', prompt))).toEqual(prompt)
    expect(expectOk(parseHostParams('codingAction', { ...prompt, delivery: 'steer' })))
      .toEqual({ ...prompt, delivery: 'steer' })
    expect(parseHostParams('codingAction', { ...prompt, delivery: 'immediate' }).ok).toBe(false)

    for (const action of [
      { type: 'edit', text: 'edited follow up' },
      { type: 'remove' },
      { type: 'steer' },
    ]) {
      expect(expectOk(parseHostParams('codingAction', { kind: 'updateQueue', context, itemId: 'queue-1', action })))
        .toEqual({ kind: 'updateQueue', context, itemId: 'queue-1', action })
    }
    expect(parseHostParams('codingAction', {
      kind: 'updateQueue', context, itemId: 'queue-1', action: { type: 'remove', text: 'unexpected' },
    }).ok).toBe(false)
  })

  it('accepts queue recovery acknowledgment only with the current record identity and revision', () => {
    const action = { kind: 'acknowledgeQueueRecovery', context, recoveryId: 'recovery-1', revision: 2 }
    expect(expectOk(parseHostParams('codingAction', action))).toEqual(action)
    expect(parseHostParams('codingAction', { ...action, revision: 0 }).ok).toBe(false)
    expect(parseHostParams('codingAction', { ...action, unexpected: true }).ok).toBe(false)
  })

  it('requires a run, turn and approval identity for a Coding decision', () => {
    const action = { kind: 'decide', context, runId: 'run-1', turnId: 'turn-1', approvalId: 'approval-1', decision: 'approved' }
    expect(expectOk(parseHostParams('codingAction', action))).toEqual(action)
    for (const field of ['runId', 'turnId', 'approvalId', 'decision']) {
      expect(parseHostParams('codingAction', { ...action, [field]: undefined }).ok).toBe(false)
    }
    expect(parseHostParams('codingAction', { ...action, decision: 'always' }).ok).toBe(false)
    expect(parseHostParams('codingAction', { ...action, executable: 'other' }).ok).toBe(false)
  })

  it('requires the current turn for stop and rejects empty scope IDs', () => {
    expect(expectErr(parseHostParams('codingAction', { kind: 'abort', context })).path).toBe('params.turnId')
    expect(expectErr(parseHostParams('codingAction', { kind: 'abort', context: { ...context, sessionId: '' }, turnId: 'turn-1' })).path).toBe('params.context.sessionId')
  })
})

it('round-trips context provenance and explicit Skill bodies while accepting old source-free logs', () => {
  const context = { id: 'ctx', timestamp: 1, kind: 'skill-invocation', form: 'instructions', text: 'skill body', source: { name: 'review', path: 'C:/skills/review/SKILL.md' } }
  const row = { ...message, contextInjections: [context] }
  expect(expectOk(parseSnapshot(snapshot([row]))).coding?.messages[0]).toEqual(row)
  expect(parseSnapshot(snapshot([{ ...row, contextInjections: [{ ...context, source: { changes: [{ action: 'execute', path: 'C:/rules' }] } }] }])).ok).toBe(false)
  expect(parseSnapshot(snapshot([{ ...row, contextInjections: [{ ...context, source: { sections: [{ name: 'runtime', text: 'x'.repeat(65537) }] } }] }])).ok).toBe(false)
  expect(parseSnapshot(snapshot([{ ...row, contextInjections: [{ ...context, source: undefined }] }])).ok).toBe(true)
})
