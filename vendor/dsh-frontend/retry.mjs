/** Historical Pi events may establish a retry without recording its backoff. */
export function localRetrySource(text) {
  const replacements = [
    ["{t('message.retry.status', { label, retry: node.retry, maximum, seconds })}",
      "{(node as any).localDelayUnknown ? `${label} (${node.retry}/${maximum})` : t('message.retry.status', { label, retry: node.retry, maximum, seconds })}"],
    ["{t('duration.milliseconds', { milliseconds: Math.round(node.delayMs) })}",
      "{(node as any).localDelayUnknown ? '—' : t('duration.milliseconds', { milliseconds: Math.round(node.delayMs) })}"],
  ]
  for (const [before, after] of replacements) {
    if (text.indexOf(before) === -1 || text.indexOf(before) !== text.lastIndexOf(before)) throw new Error(`Retry overlay no longer matches: ${before}`)
    text = text.replace(before, after)
  }
  return text
}

/** Pi's durable responses own separate steps; start a card for each recorded retry. */
export function localRetryDefinitionSource(text) {
  const before = "role: event.data.retry === 1 ? 'start' : 'update'"
  if (text.indexOf(before) === -1 || text.indexOf(before) !== text.lastIndexOf(before)) throw new Error('Retry definition overlay no longer matches')
  return text.replace(before, "role: event.data.retry === 1 || (event.data as any).localIndependentRetry === true ? 'start' : 'update'")
}
