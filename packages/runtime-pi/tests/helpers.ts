import type { AgentSessionEvent } from '@earendil-works/pi-coding-agent'
import type {
  ApprovalDecision,
  ApprovalDescriptor,
  ApprovalGate,
  ApprovalRequest,
  HostToolHandlers,
  ToolCallContext,
} from '../src/index.ts'

export const CTX: ToolCallContext = { toolCallId: 'call-test', signal: undefined }

export function handlers(overrides: Partial<HostToolHandlers> = {}): HostToolHandlers {
  return {
    propose: () => ({ proposalId: 'p-1' }),
    apply: () => ({ status: 'applied' }),
    exec: () => ({ exitCode: 0 }),
    reportCompletion: () => ({ state: 'awaiting_verification' }),
    ...overrides,
  }
}

export function fakeEvent(type: string, fields: Record<string, unknown> = {}): AgentSessionEvent {
  return { type, ...fields } as unknown as AgentSessionEvent
}

/** 真实内容描述符：不从空 diff 盲批；proposalId 缺失即抛错。 */
export function descriptor(overrides: Partial<ApprovalRequest> = {}): ApprovalDescriptor {
  return {
    describe(input: unknown, toolName: string, toolCallId = 'call-1'): ApprovalRequest {
      const raw = (typeof input === 'object' && input !== null ? input : {}) as Record<string, unknown>
      if (toolName === 'exec_command' && typeof raw.command !== 'string') {
        throw new Error('exec_command approval requires command')
      }
      if (toolName === 'apply_edit' && typeof raw.proposalId !== 'string') {
        throw new Error('apply_edit approval requires proposalId')
      }
      return {
        toolCallId,
        toolName,
        inputHash: 'hash-1',
        proposalId: typeof raw.proposalId === 'string' ? raw.proposalId : null,
        diff: typeof raw.diff === 'string' ? raw.diff : '--- a/src/main.c\n+++ b/src/main.c\n@@ -1 +1 @@\n-a\n+b\n',
        diffHash: 'diff-hash-1',
        paths: ['src/main.c'],
        command: typeof raw.command === 'string' ? raw.command : null,
        args: Array.isArray(raw.args) ? (raw.args as string[]) : [],
        executable: null,
        expiresAt: new Date(Date.now() + 60_000).toISOString(),
        evidenceRef: `proposal:${String(raw.proposalId ?? 'call-1')}`,
        ...overrides,
      }
    },
  }
}

export function gate(decision: ApprovalDecision = { status: 'approved' }): ApprovalGate {
  return { request: () => decision }
}
