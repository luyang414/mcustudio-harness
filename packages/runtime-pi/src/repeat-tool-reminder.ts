/**
 * DSH repeat-tool-reminder adapted to Pi's durable turn boundary.
 * sourceCommit: 39163dd30f703a79079e2d2446545cff3c453738
 * sourcePath: packages/guard/repeat-tool-reminder/src/index.ts
 * Copyright (c) 2026 DeepSeek. MIT; see THIRD_PARTY_NOTICES.md.
 */
import { createHash } from 'node:crypto'
import type { InlineExtension } from '@earendil-works/pi-coding-agent'

function sortJsonValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortJsonValue)
  if (value !== null && typeof value === 'object') {
    const record = value as Record<string, unknown>
    return Object.fromEntries(Object.keys(record).sort().map(key => [key, sortJsonValue(record[key])]))
  }
  return value
}

const GENTLE_REMINDER = 'You are repeating the exact same tool call with identical arguments. '
  + 'Carefully analyze the previous result before calling again: if the task is '
  + 'not complete, try a different approach or different arguments instead of repeating the call.'

/** Advisory only: keeps Pi's tool decisions and loop continuation unchanged. */
export function codingRepeatReminder(): InlineExtension {
  return pi => {
    let previous: string | undefined
    let count = 0
    pi.on('message_start', event => {
      if (event.message.role !== 'user') return
      previous = undefined
      count = 0
    })
    pi.on('turn_end', event => {
      if (event.message.role !== 'assistant') return
      const attempted = new Set(event.toolResults.map(result => result.toolCallId))
      const notices = event.message.content.flatMap(block => {
        if (block.type !== 'toolCall' || !attempted.has(block.id)) return []
        // Compare full canonical JSON without retaining or re-quoting raw arguments.
        const key = createHash('sha256').update(JSON.stringify([block.name, sortJsonValue(block.arguments)])).digest('hex')
        count = key === previous ? count + 1 : 1
        previous = key
        if (count !== 3 && count !== 5 && count !== 8) return []
        const content = count === 3 ? GENTLE_REMINDER : 'Repeated tool call detected:\n'
          + `- tool: ${block.name}\n- consecutive_calls: ${count}\n`
          + 'The repeated calls are not making progress. Do not call this tool with these exact arguments again. '
          + 'Inspect the latest result and choose a different action, different arguments, or finish the task if enough evidence has been gathered.'
        return [{ type: 'custom_message' as const, customType: 'coding-repeat-tool-reminder', content, display: false,
          details: { source: { kind: 'repeat-tool-reminder', form: 'notice', summary: `${block.name} × ${count}` }, toolName: block.name, count } }]
      })
      if (notices.length > 0) return { entries: [...event.entries, ...notices] }
      return undefined
    })
  }
}
