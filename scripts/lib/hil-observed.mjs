/** Accumulate tool calls and assistant text across HIL view snapshots. */
export function createObservedTrace() {
  return { toolCalls: new Map(), text: new Set() }
}

export function observeCodingSnapshot(trace, coding) {
  for (const call of coding?.toolCalls ?? []) {
    trace.toolCalls.set(call.id ?? `${call.name}:${call.args}`, call)
  }
  for (const message of coding?.messages ?? []) {
    for (const block of message.blocks ?? []) {
      if (block.type === 'text' && block.text) trace.text.add(block.text)
    }
  }
}
