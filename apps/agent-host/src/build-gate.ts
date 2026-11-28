/** Guard hardware flashing until this turn has a successful build and no later source edit. */
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import type { ToolRunEvidence } from './claim-guard.js'

const BUILD_ENTRIES = [
  'MDK-ARM/Project.uvprojx',
  'EWARM/Project.ewp',
  'CMakeLists.txt',
  'Makefile',
  'makefile',
  'platformio.ini',
  'eide.yml',
]

const BUILD_COMMAND = /(?:keil_build\.py|keil_project\.py[^\n]*\b(?:build|rebuild)\b|\bcmake\b[^\n]*--build|\bmake\b|\bgcc_link\.py|\bbuild\.py\b|\bUV4(?:\.exe)?\b[^\n]*\s-b\b|\bpio\b[^\n]*\brun\b|\bidf\.py\b[^\n]*\bbuild\b|eide_build\.py)/iu

const FLASH_COMMAND = /(?:pyocd_tool\.py[^\n]*\bflash\b|openocd[^\n]*\b(?:program|flash)\b|\bjlink(?:exe)?\b[^\n]*\b(?:flash|loadbin|loadfile)\b|\bprobe-rs\b[^\n]*\b(?:download|run)\b|\bUV4(?:\.exe)?\b[^\n]*\s-f\b)/iu

const SOURCE_EDIT_TOOLS = new Set(['write_file', 'edit_file', 'move_file', 'delete_file', 'mcu_peripheral_edit'])

function commandText(args: unknown): string {
  if (typeof args === 'string') return args
  if (args === null || typeof args !== 'object') return ''
  const record = args as Record<string, unknown>
  const command = typeof record['command'] === 'string' ? record['command'] : ''
  const argv = Array.isArray(record['args']) ? record['args'].map(String).join(' ') : ''
  return `${command} ${argv}`.trim()
}

export function isBuildCommand(args: unknown): boolean {
  return BUILD_COMMAND.test(commandText(args))
}

export function isFlashCommand(args: unknown): boolean {
  return FLASH_COMMAND.test(commandText(args))
}

export function isSourceEditTool(name: string): boolean {
  return SOURCE_EDIT_TOOLS.has(name)
}

/** A flash request is gated only when the workspace exposes a recognized build entry. */
export function hasBuildEntry(workspaceRoot: string): boolean {
  return BUILD_ENTRIES.some(entry => existsSync(join(workspaceRoot, entry)))
}

export function buildGateReason(
  evidence: readonly ToolRunEvidence[],
  sourceChangedAfterBuild: boolean,
): string | undefined {
  const built = evidence.some(row => row.tool === 'exec_command'
    && row.status === 'completed'
    && (row.exitCode === undefined || row.exitCode === 0)
    && isBuildCommand(row.args))
  if (!built) return 'build_before_flash: no successful build in this turn; build the current sources first, then retry the flash command'
  if (sourceChangedAfterBuild) return 'build_before_flash: source changed after the last successful build; rebuild before flashing'
  return undefined
}
