import type { Result, ValidationIssue } from '@agent-desktop/desktop-protocol'

export function expectOk<T>(result: Result<T>): T {
  if (!result.ok) throw new Error(`expected ok, got ${result.error.path}: ${result.error.message}`)
  return result.value
}

export function expectErr<T>(result: Result<T>): ValidationIssue {
  if (result.ok) throw new Error('expected failure, got ok')
  return result.error
}

/** 一份结构完整的最小快照；负向用例在这份记录上做单点破坏。 */
export function snapshotRecord(): Record<string, unknown> {
  return {
    connected: true,
    runState: 'awaiting_approval',
    enforcement: { mode: 'workspace-write', level: 'acl', reasons: [] },
    pending: [
      {
        id: 'proposal-1',
        proposalId: 'proposal-1',
        runId: 'run-1',
        toolName: 'apply_edit',
        diff: '--- a/src/main.c\n+++ b/src/main.c\n@@ -1 +1 @@\n-delay(100);\n+delay_ms(100);\n',
        diffHash: 'sha256-diff',
        paths: ['src/main.c'],
        command: null,
        args: [],
        executable: null,
        external: null,
        expiresAt: '2026-11-11T03:05:00.000Z',
        requestedAt: '2026-11-11T03:00:00.000Z',
      },
    ],
    changedFiles: ['src/main.c'],
    mcp: [],
    session: { status: 'ready', mode: 'task', runId: 'run-1' },
    recovery: { orphanRuns: [], unknownExecutions: [] },
    transcript: [{ role: 'user', text: '把 delay 改成 delay_ms' }],
    build: { runId: 'run-1', status: 'running', command: 'node', args: ['build.mjs'] },
  }
}

export function eventFrame(seq: number, hostInstanceId = 'host-1'): Record<string, unknown> {
  return { t: 'event', hostInstanceId, seq, snapshot: snapshotRecord() }
}
