// Pi IDs are local to a workspace, while the DSH client caches them globally.
// Qualify only the DSH identity so existing Host indexes and logs stay readable.
export function dshSessionId(workspaceId: string, sessionId: string): string {
  return `${workspaceId}:${sessionId}`
}

/** DSH 全局会话 ID 由 workspaceId 与 Pi 会话 ID 组成，workspaceId 自身不含冒号。 */
export function splitDshSessionId(value: string): { workspaceId: string; sessionId: string } | undefined {
  const separator = value.indexOf(':')
  if (separator <= 0 || separator >= value.length - 1) return undefined
  return { workspaceId: value.slice(0, separator), sessionId: value.slice(separator + 1) }
}
