import type { AgentSession, InlineExtension } from '@earendil-works/pi-coding-agent'

export interface SubmissionIdentity {
  readonly sessionId: string
  readonly requestId: string
  readonly token: string
}

export function submissionIdentity(message: unknown): SubmissionIdentity | undefined {
  if (typeof message !== 'object' || message === null || !('role' in message) || message.role !== 'user'
    || !('mcuSubmission' in message)) return undefined
  const row = message.mcuSubmission as Partial<SubmissionIdentity> | null | undefined
  return row && typeof row.sessionId === 'string' && typeof row.requestId === 'string' && row.requestId.length > 0 && row.requestId.length <= 200
    && typeof row.token === 'string' && /^[\da-f-]{36}$/u.test(row.token)
    ? { sessionId: row.sessionId, requestId: row.requestId, token: row.token } : undefined
}

/** Put identity on the same Pi user entry as its content. A separate metadata
 * entry would leave a crash window between the user entry and its receipt. */
export function createSubmissionIdentity() {
  let starting: SubmissionIdentity | undefined
  const extension: InlineExtension = pi => {
    pi.on('message_end', event => {
      if (event.message.role !== 'user' || submissionIdentity(event.message) !== undefined || starting === undefined) return
      const message = { ...event.message, mcuSubmission: starting }
      starting = undefined
      return { message }
    })
    pi.on('context', event => {
      if (!event.messages.some(message => submissionIdentity(message) !== undefined)) return
      return { messages: event.messages.map(message => {
        if (message.role !== 'user' || submissionIdentity(message) === undefined) return message
        return { role: message.role, content: message.content, timestamp: message.timestamp }
      }) }
    })
  }
  return {
    extension,
    async prompt(session: AgentSession, text: string, options: Parameters<AgentSession['prompt']>[1], identity: SubmissionIdentity) {
      try {
        await session.prompt(text, { ...options, preflightResult(disposition) {
          if (disposition === 'started') starting = identity
        } })
      } finally {
        if (starting === identity) starting = undefined
      }
    },
    steer(session: AgentSession, text: string, identity: SubmissionIdentity) {
      const message = { role: 'user' as const, content: [{ type: 'text' as const, text }], timestamp: Date.now(), mcuSubmission: identity }
      session.agent.steer(message)
    },
  }
}
