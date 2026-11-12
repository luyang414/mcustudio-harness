// Pi IDs are local to a workspace, while the DSH client caches them globally.
// Qualify only the DSH identity so existing Host indexes and logs stay readable.
export function dshSessionId(workspaceId: string, sessionId: string): string {
  return `${workspaceId}:${sessionId}`
}
