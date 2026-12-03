/**
 * DSH-style command approval policy.
 *
 * Permission presets bind a sandbox mode and an approval policy. Repeating or
 * narrowing the current sandbox never escalates: the command stays inside the
 * existing boundary. The approval seam is only consulted for operations the
 * sandbox cannot contain, such as device writes, MCP calls, or a wider sandbox
 * request.
 */
import { isFlashCommand } from './build-gate.js'

function commandText(args: unknown): string {
  if (typeof args === 'string') return args
  if (args === null || typeof args !== 'object') return ''
  const record = args as Record<string, unknown>
  const command = typeof record['command'] === 'string' ? record['command'] : ''
  const argv = Array.isArray(record['args']) ? record['args'].map(String).join(' ') : ''
  return `${command} ${argv}`.trim()
}

/** Device writes cannot be contained by a filesystem sandbox and stay explicit. */
const DEVICE_WRITE_COMMAND =
  /(?:serial_send\.py|serial_shell\.py|serial_mux\.py|can_send\.py|modbus_tool\.py[^\n]*\b(?:write|send)\b|jlink_exec\.py[^\n]*\b(?:flash|loadbin|loadfile)\b|openocd_run\.py[^\n]*\b(?:flash|erase|raw)\b|pyocd_tool\.py[^\n]*\b(?:flash|erase)\b|probe_rs_exec\.py[^\n]*\b(?:download|run)\b|mass_erase|option.?bytes|write-mem)/iu

/** True when an exec command writes a device or debug target rather than the workspace. */
export function requiresDeviceApproval(args: unknown): boolean {
  return isFlashCommand(args) || DEVICE_WRITE_COMMAND.test(commandText(args))
}
