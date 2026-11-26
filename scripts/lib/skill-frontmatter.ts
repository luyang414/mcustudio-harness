import { parseDocument } from 'yaml'

export type Frontmatter = Record<string, unknown>

export interface ParsedSkillFrontmatter {
  data: Frontmatter
  body: string
  error?: string
}

/** Parse SKILL.md frontmatter with the same YAML semantics Pi uses, including unique-key errors. */
export function parseSkillFrontmatter(content: string): ParsedSkillFrontmatter {
  const text = content.replaceAll('\r\n', '\n').replace(/^\uFEFF/u, '')
  if (!text.startsWith('---\n')) return { data: {}, body: text, error: 'missing frontmatter enclosed by ---' }
  const end = text.indexOf('\n---', 3)
  if (end === -1) return { data: {}, body: text, error: 'missing closing --- for frontmatter' }
  const body = text.slice(end + 4).replace(/^\n+/u, '')
  const document = parseDocument(text.slice(4, end), { uniqueKeys: true, prettyErrors: true })
  if (document.errors.length > 0) {
    return { data: {}, body, error: document.errors.map(error => error.message).join('\n') }
  }
  let value: unknown
  try {
    value = document.toJS()
  } catch (error) {
    return { data: {}, body, error: error instanceof Error ? error.message : 'invalid YAML frontmatter' }
  }
  if (value === null) value = {}
  if (typeof value !== 'object' || Array.isArray(value)) {
    return { data: {}, body, error: 'frontmatter must be a YAML map' }
  }
  return { data: value as Frontmatter, body }
}
