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

/**
 * Check serial output against the accumulated trace.
 *
 * The final coding view is often compacted and no longer contains the serial
 * command, so callers must pass every tool call observed during the session.
 * File-read tool calls are excluded: the example source contains the same
 * prompt strings and must not count as hardware evidence.
 */
export function hasSerialEvidence(toolCalls, scenario, mode) {
  const text = value => typeof value === 'string' ? value : JSON.stringify(value ?? '')
  const invoked = toolCalls.some(call => call.name === 'exec_command'
    && /serial_(?:send|log|monitor|hex)\.py/iu.test(text(call.args)))
  if (!invoked) return false
  const output = toolCalls
    .filter(call => call.name === 'exec_command' || call.name === 'job_output')
    .map(call => text(call.result))
    .join('\n')
  const expected = scenario === 'autobaud'
    ? /Auto BaudRate Test/iu
    : scenario === 'indefinite'
      ? /(?:\\x0?1|01)[^\n]{0,160}?(?:\\x10|10)/iu
      : new RegExp(`based on ${mode}`, 'iu')
  return expected.test(output) && (scenario !== 'fixed12' || /Example Finished/iu.test(output))
}
