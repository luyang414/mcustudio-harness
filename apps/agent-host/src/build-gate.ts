/** Guard hardware flashing until this turn has a successful build and no later source edit. */
import { existsSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import type { ToolRunEvidence } from './claim-guard.js'
import { classifyCommand } from './command-operation.js'

const BUILD_ENTRIES = [
  'MDK-ARM/Project.uvprojx',
  'EWARM/Project.ewp',
  'CMakeLists.txt',
  'Makefile',
  'makefile',
  'platformio.ini',
  'eide.yml',
]

const SOURCE_EDIT_TOOLS = new Set(['write_file', 'edit_file', 'move_file', 'delete_file'])

export function isFlashCommand(args: unknown, workspaceRoot?: string): boolean {
  return classifyCommand(args, workspaceRoot).kind === 'flash'
}

export function isSourceEditTool(name: string): boolean {
  return SOURCE_EDIT_TOOLS.has(name)
}

/** A flash request is gated only when the workspace exposes a recognized build entry. */
export function hasBuildEntry(workspaceRoot: string): boolean {
  return BUILD_ENTRIES.some(entry => existsSync(join(workspaceRoot, entry))) || ['', 'EWARM'].some(directory => {
    try {
      return readdirSync(join(workspaceRoot, directory), { withFileTypes: true }).some(entry =>
        entry.isFile() && /\.ewp$/iu.test(entry.name))
    } catch { return false }
  })
}

function successfulOperation(evidence: ToolRunEvidence, workspaceRoot?: string) {
  if (evidence.tool !== 'exec_command' || evidence.status !== 'completed' || evidence.exitCode !== 0) return undefined
  return evidence.operation ?? classifyCommand(evidence.args, workspaceRoot).kind
}

export function isSuccessfulBuild(evidence: ToolRunEvidence, workspaceRoot?: string): boolean {
  const kind = successfulOperation(evidence, workspaceRoot)
  return kind === 'build' || kind === 'rebuild'
}

export function buildGateReason(
  evidence: readonly ToolRunEvidence[],
  sourceChangedAfterBuild: boolean,
  workspaceRoot?: string,
): string | undefined {
  for (let index = evidence.length - 1; index >= 0; index -= 1) {
    const kind = successfulOperation(evidence[index]!, workspaceRoot)
    if (kind === 'clean') break
    if (kind === 'build' || kind === 'rebuild') {
      return sourceChangedAfterBuild ? 'build_before_flash: source changed after the last successful build; rebuild before flashing' : undefined
    }
  }
  return 'build_before_flash: no successful build in this turn; build the current sources first, then retry the flash command'
}
