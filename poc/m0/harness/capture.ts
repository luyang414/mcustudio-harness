import type { InlineExtension } from '@earendil-works/pi-coding-agent'

export interface CapturedPayload {
  model: string
  system: string
  tools: string[]
  firstUserText: string
  raw: unknown
}

function systemToText(system: unknown): string {
  if (typeof system === 'string') return system
  if (Array.isArray(system)) {
    return system
      .map((block) => (typeof block === 'string' ? block : String((block as { text?: string }).text ?? '')))
      .join('\n')
  }
  return ''
}

function firstUserText(messages: unknown): string {
  if (!Array.isArray(messages)) return ''
  for (const message of messages) {
    const item = message as { role?: string; content?: unknown }
    if (item.role !== 'user') continue
    if (typeof item.content === 'string') return item.content
    if (Array.isArray(item.content)) {
      return item.content
        .map((block) => String((block as { text?: string }).text ?? ''))
        .join('\n')
    }
  }
  return ''
}

/** 采集真实发出的 provider 请求（Anthropic Messages payload），用于前缀/工具快照断言。 */
export function captureExtension(sink: CapturedPayload[]): InlineExtension {
  return (pi) => {
    pi.on('before_provider_request', (event) => {
      const payload = event.payload as {
        model?: string
        system?: unknown
        tools?: Array<{ name?: string }>
        messages?: unknown
      }
      sink.push({
        model: String(payload.model ?? ''),
        system: systemToText(payload.system),
        tools: (payload.tools ?? []).map((tool) => String(tool.name ?? '')),
        firstUserText: firstUserText(payload.messages),
        raw: payload,
      })
    })
  }
}
