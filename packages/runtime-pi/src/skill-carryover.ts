import { parseSkillBlock, type ContextWithSystemEvent } from '@earendil-works/pi-coding-agent'

type Messages = ContextWithSystemEvent['messages']
const metadataType = 'coding-skill-loaded'
export { metadataType as SKILL_LOAD_METADATA }

export interface SkillLoad {
  readonly name: string
  readonly version: string
}

export function loadRecord(value: unknown): SkillLoad | undefined {
  if (typeof value !== 'object' || value === null) return undefined
  const row = value as Partial<SkillLoad>
  return typeof row.name === 'string' && typeof row.version === 'string' ? { name: row.name, version: row.version } : undefined
}

export function visibleSkillBlock(message: Messages[number]) {
  if (message.role !== 'user') return undefined
  const text = typeof message.content === 'string' ? message.content
    : message.content.filter(block => block.type === 'text').map(block => block.text).join('\n')
  return parseSkillBlock(text) ?? undefined
}

export function carrySkills(messages: Messages, loaded: readonly SkillLoad[],
  read: (name: string, version: string) => string | undefined): Messages {
  if (!messages.some(message => message.role === 'compactionSummary')) return messages
  const present = new Set<string>()
  for (const message of messages) {
    const invoked = visibleSkillBlock(message)
    if (invoked !== undefined) present.add(invoked.name)
    if (message.role === 'toolResult' && message.toolName === 'read_skill' && !message.isError) {
      const details = message.details as { name?: unknown; kind?: unknown; fullBody?: unknown } | undefined
      if (typeof details?.name === 'string' && details.kind === 'skill-body' && details.fullBody === true) present.add(details.name)
    }
  }
  const additions: Messages = []
  let bytes = 8192
  for (let index = loaded.length - 1; index >= 0; index -= 1) {
    const entry = loaded[index]!
    if (present.has(entry.name)) continue
    present.add(entry.name)
    const body = read(entry.name, entry.version)
    if (body === undefined) continue
    const content = `Previously loaded Skill: ${entry.name}\n\n${body}`
    const size = Buffer.byteLength(content, 'utf8')
    if (size > bytes) {
      // 05′：不再静默跳过。明确告知该正文被省略及重读途径，避免长会话无声丢失操作指引。
      const notice = `Previously loaded Skill "${entry.name}" was omitted from this compaction carryover: its body did not fit the remaining budget. Use read_skill with the exact name to load it again before relying on it.`
      const noticeSize = Buffer.byteLength(notice, 'utf8')
      if (noticeSize > bytes) continue
      bytes -= noticeSize
      additions.push({ role: 'custom', customType: 'coding-skill-carryover', display: false, content: notice, timestamp: 0 })
      continue
    }
    bytes -= size
    additions.push({ role: 'custom', customType: 'coding-skill-carryover', display: false, content, timestamp: 0 })
  }
  if (additions.length === 0) return messages
  const summary = messages.findIndex(message => message.role === 'compactionSummary')
  return [...messages.slice(0, summary + 1), ...additions.reverse(), ...messages.slice(summary + 1)]
}
