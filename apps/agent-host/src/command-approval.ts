import { classifyCommand } from './command-operation.js'

/** Device writes cannot be contained by a filesystem sandbox and stay explicit. */
export function requiresDeviceApproval(args: unknown, workspaceRoot?: string): boolean {
  const { kind } = classifyCommand(args, workspaceRoot)
  return kind === 'flash' || kind === 'device-write'
}
