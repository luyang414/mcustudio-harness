export type RecordValue = Record<string, unknown>
export const record = (value: unknown): RecordValue | undefined => typeof value === 'object' && value !== null && !Array.isArray(value) ? value as RecordValue : undefined
export const success = (value: unknown) => ({ ok: true as const, value })
export const failure = (message: string) => ({ ok: false as const, error: { code: 'gateway/internal', message, details: {} } })
export const codedFailure = (code: string, message: string, details: RecordValue) => ({ ok: false as const, error: { code, message, details } })

export const streamLost = () => Object.assign(new Error('本地 Host 已断开。'), { dshRemoteStreamFailure: { kind: 'carrier' } })
export const streamDenied = (message = '当前会话不可用。') => Object.assign(new Error(message), { dshRemoteStreamFailure: { kind: 'remote', code: 'gateway/internal', details: {} } })

export function pollDelay(signal: AbortSignal, delayMs = 1_000): Promise<void> {
  return new Promise(resolve => {
    if (signal.aborted) { resolve(); return }
    const done = () => { clearTimeout(timer); signal.removeEventListener('abort', done); resolve() }
    const timer = setTimeout(done, delayMs)
    signal.addEventListener('abort', done, { once: true })
  })
}

export function requestOf(payload: unknown): RecordValue {
  const args = record(payload)?.['args']
  if (Array.isArray(args)) return record(args[0]) ?? {}
  return record(record(args)?.['request']) ?? record(args) ?? {}
}
