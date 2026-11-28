/**
 * Compatibility aliases for Skill names renamed after the catalog shipped.
 * The catalog only advertises canonical names; explicit read_skill requests
 * from old transcripts or integrations still resolve.
 */
export const SKILL_ALIASES = {
  workflow: 'firmware-workflow',
  can: 'can-bus',
  net: 'network-debug',
  visa: 'instrument-control',
  'embedded-product-workflow': 'embedded-product-planning',
  terminal: 'terminal-session',
} as const

export type SkillAlias = keyof typeof SKILL_ALIASES

export function canonicalSkillName(name: string): string {
  return Object.prototype.hasOwnProperty.call(SKILL_ALIASES, name)
    ? SKILL_ALIASES[name as SkillAlias]
    : name
}
