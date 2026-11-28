import { join } from 'node:path'

/** Catalog priority order shared by the L1 audit and the eval runner. */
export const SKILL_PRIORITY_NAMES = [
  'firmware-workflow', 'keil', 'iar', 'gcc', 'makefile', 'openocd', 'jlink', 'probe-rs', 'serial', 'terminal-session',
] as const

export function skillPriorityPaths(root: string): string[] {
  return SKILL_PRIORITY_NAMES.map(name => join(root, name))
}
