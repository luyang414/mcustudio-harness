type Payload = Record<string, unknown>
type Frame = { type: string; sequence?: number }
type Invoke = (request: Payload) => Promise<unknown>
const object = (value: unknown): Payload => value !== null && typeof value === 'object' ? value as Payload : {}
const result = (value: unknown) => ({ ok: true as const, value })
const failure = () => ({ ok: false as const, error: { code: 'gateway/internal', message: '本地终端不可用，请检查会话或重新打开。' } })

function wait(signal: AbortSignal, timeout?: number): Promise<void> {
  return new Promise(resolve => {
    if (signal.aborted) { resolve(); return }
    const finish = () => { clearTimeout(timer); signal.removeEventListener('abort', finish); resolve() }
    const timer = timeout === undefined ? undefined : setTimeout(finish, timeout)
    signal.addEventListener('abort', finish, { once: true })
  })
}

function request(endpoint: string, payload: unknown): Payload {
  const args = object(object(payload)['args'])
  const fields = object(args['request'])
  return { kind: endpoint.slice('terminal/'.length), sessionId: args['sessionId'] ?? args['agentId'],
    id: args['id'] ?? fields['id'], request: fields, title: args['title'] }
}

export const terminalGrants = ['terminal/environment', 'terminal/shells', 'terminal/create', 'terminal/attach', 'terminal/close', 'terminal/rename']

export async function terminalCall(invoke: Invoke | undefined, endpoint: string, payload: unknown) {
  if (invoke === undefined) return failure()
  try { return result(await invoke(request(endpoint, payload))) }
  catch { return failure() }
}

export async function* terminalStream(invoke: Invoke | undefined, endpoint: string, payload: unknown, caller: AbortSignal, uplink?: AsyncIterable<unknown>) {
  const invalid = () => Object.assign(new Error('本地终端连接已失效。'), { dshRemoteStreamFailure: { kind: 'remote', code: 'terminal/unavailable', details: {} } })
  const replay = Object.assign(new Error('终端输出超过回放窗口。'), { dshRemoteStreamFailure: { kind: 'carrier' } })
  if (invoke === undefined) throw invalid()
  const stop = new AbortController()
  const signal = AbortSignal.any([caller, stop.signal])
  const scope = request(endpoint, payload)
  let failed = false
  let attachment: string | undefined
  let sending: Promise<void> | undefined
  try {
    if (endpoint === 'terminal/retain') {
      await invoke(scope)
      yield { type: 'retained' }
      await wait(signal)
      return
    }
    if (endpoint !== 'terminal/attach') throw invalid()
    const { lease, frame } = await invoke(scope) as { lease: string; frame: Frame }
    attachment = lease
    if (signal.aborted) return
    let cursor = frame.sequence!
    const acks: unknown[] = []
    const send = async () => {
      if (uplink === undefined) return
      const iterator = uplink[Symbol.asyncIterator]()
      const cancelled = wait(signal).then(() => undefined)
      try {
        while (!signal.aborted) {
          const next = await Promise.race([iterator.next(), cancelled])
          if (next === undefined || next.done || signal.aborted) return
          const ack = await Promise.race([invoke({ ...scope, kind: 'input', lease, input: next.value }), cancelled])
          if (signal.aborted) return
          acks.push(ack)
          if (acks.length > 512) throw invalid()
        }
      } catch {
        failed = !signal.aborted
        stop.abort()
      } finally {
        // AsyncGenerator.return may queue behind an unresolved next; do not let
        // a non-cooperative producer keep the terminal attachment alive.
        void iterator.return?.().catch(() => {})
      }
    }
    sending = send()
    yield frame
    let priorState = ''
    while (!signal.aborted) {
      while (acks.length > 0) yield acks.shift()
      const frames = await invoke({ ...scope, kind: 'read', lease, cursor }) as Frame[] | undefined
      if (frames === undefined) throw replay
      for (const next of frames) {
        if (signal.aborted) break
        if (next.sequence !== undefined) cursor = next.sequence
        if (next.type === 'state') {
          const key = JSON.stringify(next)
          if (priorState === key) continue
          priorState = key
        }
        yield next
      }
      await wait(signal, 45)
    }
    if (failed) throw invalid()
  } catch (error) {
    if (!caller.aborted) throw error === replay ? replay : invalid()
  } finally {
    stop.abort()
    await sending
    if (attachment !== undefined) await invoke({ ...scope, kind: 'detach', lease: attachment }).catch(() => {})
  }
}
