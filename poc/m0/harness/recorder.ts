import { createHash } from 'node:crypto'
import { appendFileSync, mkdirSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'

export interface RecordedEvent {
  seq: number
  ts: string
  type: string
  payload: unknown
  prevHash: string
  hash: string
}

function sha256(input: string): string {
  return createHash('sha256').update(input).digest('hex')
}

function compact(value: unknown, depth = 0): unknown {
  if (value === null || typeof value !== 'object') return value
  if (depth > 3) return '[depth-limit]'
  if (Array.isArray(value)) return value.slice(0, 12).map((item) => compact(item, depth + 1))
  const out: Record<string, unknown> = {}
  for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
    if (key === 'messages' || key === 'systemPrompt' || key === 'tools') {
      out[key] = `[elided:${Array.isArray(item) ? item.length : 'obj'}]`
      continue
    }
    out[key] = compact(item, depth + 1)
  }
  return out
}

/** 只追加的语义事件记录器：seq 单调 + sha256 前向链。 */
export class Recorder {
  readonly events: RecordedEvent[] = []
  private seq = 0
  private prevHash = 'genesis'

  constructor(private readonly file?: string) {
    if (file) {
      mkdirSync(dirname(file), { recursive: true })
      writeFileSync(file, '', 'utf8')
    }
  }

  record(type: string, payload: unknown = {}): RecordedEvent {
    const body = { seq: ++this.seq, ts: new Date().toISOString(), type, payload: compact(payload), prevHash: this.prevHash }
    const hash = sha256(JSON.stringify(body))
    const event: RecordedEvent = { ...body, hash }
    this.prevHash = hash
    this.events.push(event)
    if (this.file) appendFileSync(this.file, `${JSON.stringify(event)}\n`, 'utf8')
    return event
  }

  reset(file?: string): void {
    this.events.length = 0
    this.seq = 0
    this.prevHash = 'genesis'
    if (file) writeFileSync(file, '', 'utf8')
  }

  types(): string[] {
    return this.events.map((event) => event.type)
  }
}

/** 校验前向链完整性；返回首个断点下标，完整返回 -1。 */
export function verifyChain(events: RecordedEvent[]): number {
  let prev = 'genesis'
  for (let index = 0; index < events.length; index += 1) {
    const event = events[index]
    const { hash, ...body } = event
    if (event.prevHash !== prev || sha256(JSON.stringify(body)) !== hash) return index
    prev = hash
  }
  return -1
}
