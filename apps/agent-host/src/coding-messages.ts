import { MAX_TEXT_CHARS, type CodingMessageBlock, type CodingMessageView, type CodingPromptAttachments, type CodingToolCallView } from '@agent-desktop/desktop-protocol'
import type { HostMessageEntry } from '@agent-desktop/runtime-pi'

type Message = HostMessageEntry['message']
type Assistant = Extract<Message, { role: 'assistant' }>
type ToolResult = Extract<Message, { role: 'toolResult' }>
type ToolBlock = Extract<CodingMessageBlock, { type: 'tool-call' }>

function executionBoundary(value: unknown): string | undefined {
  if (value === null || typeof value !== 'object') return undefined
  const info = value as Record<string, unknown>
  if (info['level'] === 'unrestricted') return '执行权限：当前用户权限（无 OS 隔离）'
  if (info['level'] === 'acl' || info['level'] === 'acl-partial' || info['level'] === 'degraded') return '执行权限：隔离 partial（读取与网络不受限）'
  if (info['level'] === 'denied') return '执行权限：隔离未建立'
  return undefined
}

export function toolViewText(value: unknown): string {
  const text = typeof value === 'string' ? value : (JSON.stringify(value) ?? '')
  const max = 16 * 1024
  return text.length > max ? `${text.slice(0, max)}…` : text
}

/** Structured plans feed the original plan parser, so keep their JSON intact. */
export function toolViewArgs(name: string, value: unknown): string {
  if (name !== 'exit_plan_mode') return toolViewText(value)
  const text = typeof value === 'string' ? value : (JSON.stringify(value) ?? '')
  return text.length <= MAX_TEXT_CHARS ? text : toolViewText(value)
}

export function toolResultFields(result: Pick<ToolResult, 'content' | 'details'>, isError: boolean): Pick<CodingToolCallView, 'status' | 'result' | 'diff' | 'exitCode' | 'truncated' | 'fileDiffs' | 'commandOutput'> {
  const details = result.details as Record<string, unknown> | undefined
  const exitCode = details?.['exitCode']
  const text = result.content.flatMap((block) => block.type === 'text' ? [block.text] : []).join('\n')
  const fileDiffs = details?.['fileDiffs'] as CodingToolCallView['fileDiffs']
  const stdout = details?.['stdout']
  const stderr = details?.['stderr']
  const cwd = details?.['cwd']
  const boundary = executionBoundary(details?.['enforcement'])
  const commandOutput = typeof stdout === 'string' && typeof stderr === 'string' && typeof cwd === 'string'
    ? { stdout: toolViewText(stdout), stderr: toolViewText(stderr), cwd, timedOut: details?.['timedOut'] === true,
      ...(boundary === undefined ? {} : { executionBoundary: boundary }) } : undefined
  const truncated = details?.['truncated'] === true || (typeof stdout === 'string' && stdout.length > 16 * 1024) || (typeof stderr === 'string' && stderr.length > 16 * 1024)
  return {
    status: details?.['aborted'] === true ? 'cancelled' : isError || (typeof exitCode === 'number' && exitCode !== 0) ? 'failed' : 'completed',
    result: toolViewText(text + (typeof details?.['diffOmitted'] === 'string' ? `\n${details['diffOmitted']}` : '')),
    ...(typeof exitCode === 'number' && Number.isSafeInteger(exitCode) && exitCode >= -0x8000_0000 && exitCode <= 0xffff_ffff ? { exitCode } : {}),
    ...(typeof details?.['diff'] === 'string' ? { diff: toolViewText(details['diff']) } : {}),
    ...(truncated ? { truncated: true } : {}),
    ...(fileDiffs === undefined ? {} : { fileDiffs }),
    ...(commandOutput === undefined ? {} : { commandOutput }),
  }
}

export function projectCodingMessages(
  history: readonly HostMessageEntry[],
  live: Assistant | undefined,
  active: boolean,
  liveCalls: Iterable<CodingToolCallView>,
  metadata?: ReadonlyMap<string, CodingPromptAttachments>,
): readonly CodingMessageView[] {
  const messages: CodingMessageView[] = []
  const unresolved = new Map<string, { turnId: string; block: ToolBlock }>()
  let previous: string | undefined
  let turnId = 'root'

  const append = (message: Assistant | Extract<Message, { role: 'user' }>, sourceId?: string, completedAt?: number): void => {
    // The previous durable message is available while streaming and stays the same after Pi appends this one.
    const id = message.role === 'user' ? sourceId! : (previous === undefined ? 'assistant:root' : `assistant:after:${previous}`)
    const content = typeof message.content === 'string' ? [{ type: 'text' as const, text: message.content }] : message.content
    const display = message.role === 'user' ? metadata?.get(id) : undefined
    const blocks = display !== undefined ? [
      ...(display.text === '' ? [] : [{ id: id + ':text', type: 'text' as const, text: display.text }]),
      ...display.attachments.map(({ kind, attachment }, index): CodingMessageBlock => kind === 'file'
        ? { id: id + ':attachment:' + index, type: 'file-attachment', attachment }
        : { id: id + ':attachment:' + index, type: 'image-attachment', attachment }),
    ] : content.flatMap<CodingMessageBlock>((block, index) => {
      const blockId = `${id}:${index}`
      switch (block.type) {
        case 'text': return [{ id: blockId, type: 'text', text: block.text.slice(0, MAX_TEXT_CHARS) }]
        case 'thinking': return [{ id: blockId, type: 'thinking', text: block.thinking.slice(0, MAX_TEXT_CHARS) }]
        case 'image': return [{ id: blockId, type: 'attachment', attachmentId: blockId }]
        case 'toolCall': {
          // The provider may emit a placeholder before the tool id and name arrive.
          if (!block.id || !block.name) return []
          const tool: ToolBlock = { id: blockId, type: 'tool-call', toolCallId: block.id, name: block.name, args: toolViewArgs(block.name, block.arguments), status: 'queued' }
          unresolved.set(block.id, { turnId, block: tool })
          return [tool]
        }
        default: return []
      }
    })
    const state = sourceId === undefined ? 'streaming' : message.role === 'assistant' && message.stopReason === 'aborted'
      ? 'interrupted' : message.role === 'assistant' && (message.stopReason === 'error' || message.stopReason === 'length')
        ? 'error' : 'complete'
    const usage = message.role === 'assistant' ? message.usage : undefined
    // Pi also uses an all-zero bucket as its missing-provider-usage placeholder.
    const exactUsage = usage !== undefined && usage.totalTokens > 0 && [usage.input, usage.output, usage.cacheRead, usage.cacheWrite, usage.totalTokens].every(value => Number.isSafeInteger(value) && value >= 0)
      && usage.input + usage.output + usage.cacheRead + usage.cacheWrite === usage.totalTokens
      ? { inputTokens: usage.input, outputTokens: usage.output, cacheReadTokens: usage.cacheRead, cacheWriteTokens: usage.cacheWrite, totalTokens: usage.totalTokens } : undefined
    messages.push({ id, ...(sourceId === undefined ? {} : { sourceId }), turnId, timestamp: message.timestamp, role: message.role, state, blocks,
      ...(completedAt === undefined || !Number.isSafeInteger(completedAt) || completedAt < message.timestamp ? {} : { completedAt }),
      ...(message.role === 'assistant' ? { provider: message.provider, model: message.model } : {}),
      ...(exactUsage === undefined || sourceId === undefined ? {} : { usage: exactUsage }),
    })
  }

  for (const entry of history) {
    const { message } = entry
    if (message.role === 'user') {
      turnId = entry.id
      append(message, entry.id)
    } else if (message.role === 'assistant') {
      append(message, entry.id, entry.timestamp === undefined ? undefined : Date.parse(entry.timestamp))
    } else if (message.role === 'toolResult') {
      const call = unresolved.get(message.toolCallId)
      if (call !== undefined) {
        Object.assign(call.block, toolResultFields(message, message.isError), { completedAt: message.timestamp })
        unresolved.delete(message.toolCallId)
      }
    }
    previous = entry.id
  }
  if (live !== undefined) append(live)

  for (const call of liveCalls) {
    const pending = unresolved.get(call.id)
    if (!active || pending?.turnId !== turnId) continue
    const { status, result, diff, exitCode, truncated, fileDiffs, commandOutput } = call
    Object.assign(pending.block, { status,
      ...(result === undefined ? {} : { result }),
      ...(diff === undefined ? {} : { diff }),
      ...(exitCode === undefined ? {} : { exitCode }),
      ...(truncated === undefined ? {} : { truncated }),
      ...(fileDiffs === undefined ? {} : { fileDiffs }),
      ...(commandOutput === undefined ? {} : { commandOutput }),
    })
  }
  for (const pending of unresolved.values()) {
    if (pending.block.status === 'queued' && (!active || pending.turnId !== turnId)) {
      Object.assign(pending.block, { status: 'cancelled' })
    }
  }
  return messages
}
