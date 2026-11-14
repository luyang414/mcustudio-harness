import { journalToolPresentation, journalToolResultPresentation } from '@agent-desktop/desktop-protocol'

/** Display only; execution always uses the original structured Host arguments. */
export function commandLabel(command: string, args: readonly string[]): string {
  return [command, ...args].map(value => value !== '' && /^[\w./:\\=-]+$/u.test(value) ? value : JSON.stringify(value)).join(' ')
}

export const toolPresentation = journalToolPresentation
export const toolResultPresentation = journalToolResultPresentation
