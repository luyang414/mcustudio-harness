import type { SessionEntry } from '@earendil-works/pi-coding-agent'
import type { HostMessageEntry } from './session.js'
import { submissionIdentity } from './submission-identity.js'

/** Adapt Pi-owned non-model metadata for the host projection. These synthetic sections
 * carry no context text and create no chat/context nodes; live and disk use the same IDs. */
export function hostMessages(branch: readonly SessionEntry[]): readonly HostMessageEntry[] {
  return branch.flatMap<HostMessageEntry>(entry => {
    if (entry.type === 'message') {
      const submission = submissionIdentity(entry.message)
      return [submission === undefined ? entry : { ...entry, submission }]
    }
    if (entry.type !== 'custom' || !['coding-context-sources', 'coding-scoped-instruction-sources'].includes(entry.customType) || entry.data === undefined) return []
    const timestamp = Date.parse(entry.timestamp)
    if (!Number.isFinite(timestamp)) return []
    return [{ id: entry.id, timestamp: entry.timestamp, message: { role: 'system', content: '', timestamp,
      sections: { [entry.customType === 'coding-context-sources' ? 'coding_context_sources' : 'scoped_instruction_sources']: JSON.stringify(entry.data) } } }]
  })
}
