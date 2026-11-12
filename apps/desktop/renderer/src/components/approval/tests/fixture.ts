import type { ApprovalView } from '@agent-desktop/desktop-protocol'

/** The same minimal unified diff shape `applyUnifiedDiff` consumes. */
export const FROZEN_DIFF = [
  '--- a/src/main.c',
  '+++ b/src/main.c',
  '@@ -1,3 +1,3 @@',
  ' void setup() {',
  '-  delay(100);',
  '+  delay_ms(100);',
  ' }',
  '',
].join('\n')

export function makeApproval(overrides: Partial<ApprovalView> = {}): ApprovalView {
  const base: ApprovalView = {
    id: 'ap-1',
    proposalId: 'pr-1',
    runId: 'run-1',
    toolName: 'apply_edit',
    diff: FROZEN_DIFF,
    diffHash: 'sha256-frozen',
    paths: ['src/main.c'],
    command: null,
    args: [],
    executable: null,
    external: null,
    expiresAt: '2026-11-11T12:00:00.000Z',
    requestedAt: '2026-11-11T11:59:00.000Z',
  }
  return { ...base, ...overrides }
}
