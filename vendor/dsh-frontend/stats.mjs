/** Adapt metrics to the timing evidence provided by the local Host. */
export function localStatsSource(text) {
  const replacements = [
    ['      const failed = message.isError === true', '      const failed = message.isError === true || (event.data as any).meta?.localFailed === true'],
    ['startSeq: event.seq, startTime: event.time }', 'startSeq: event.seq, startTime: (event.data as any).timingRecorded === false ? null : event.time }'],
    ['  const first = state.firstTokenTime', "  const first = 'localDshHost' in globalThis ? null : state.firstTokenTime"],
    ['          startedAt: event.time,', '          startedAt: (event.data as any).timingRecorded === false ? null : event.time,'],
    ['ms: isNumber(before.startedAt) ? Math.max(0, event.time - before.startedAt) : before.ms,\n          endedAt: event.time,',
      'ms: isNumber(before.startedAt) && (event.data as any).timingRecorded !== false ? Math.max(0, event.time - before.startedAt) : before.ms,\n          endedAt: (event.data as any).timingRecorded === false ? null : event.time,'],
    ['    endTime: isNumber(state.endTime) ? state.endTime : null,', '    endTime: isNumber(start) && isNumber(state.endTime) ? state.endTime : null,'],
    ['    tool: state.toolPairs > 0 ? state.toolMs : null,', "    tool: 'localDshHost' in globalThis\n      ? allCalls.some(call => isNumber(call.ms)) ? allCalls.reduce((sum, call) => sum + (call.ms ?? 0), 0) : null\n      : state.toolPairs > 0 ? state.toolMs : null,"],
  ]
  for (const [before, after] of replacements) {
    if (text.indexOf(before) === -1 || text.indexOf(before) !== text.lastIndexOf(before)) throw new Error(`Stats timing overlay no longer matches: ${before}`)
    text = text.replace(before, after)
  }
  return text
}
