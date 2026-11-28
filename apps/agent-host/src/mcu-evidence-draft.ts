import { createHash } from 'node:crypto'
import { resolve } from 'node:path'
import { journalRecordIdentity, observationsAt, type CodingJournalRecord, type LocalEvidenceRef } from '@agent-desktop/desktop-protocol'

function hash(value: string): string {
  return createHash('sha256').update(value, 'utf8').digest('hex')
}

/** Export a local index of allowlisted observations, without copying raw conversation or receipt content. */
export function mcuEvidenceDraft(
  records: readonly CodingJournalRecord[], sessionId: string, workspaceRoot: string, messageId: string, includeContext: boolean,
): string | undefined {
  const message = records.find(row => row.event.type === 'assistant/message'
    && (row.event.data['message'] as { id?: unknown } | undefined)?.id === messageId)
  const rows = message?.event.data['localMcuEvidence'] as readonly { observation: unknown; details: readonly { seq: number; recordId: string }[] }[] | undefined
  if (message === undefined || rows === undefined || rows.length === 0) return undefined
  const observations = observationsAt(rows.map(row => row.observation), 'draft.observations')
  const receipts = new Map<number, { id: string; prefixId: string; sha256: string }>()
  const normalized = observations.map((observation, index) => {
    const evidence = observation.evidence.map((ref, offset): LocalEvidenceRef => {
      const link = rows[index]!.details[offset]
      const record = link === undefined ? undefined : records[link.seq]
      if (ref.kind !== 'receipt' || ref.sessionId !== sessionId || ref.branchId !== sessionId
        || record?.event.type !== 'tool/result' || record.event.seq >= message.event.seq
        || record.event.data['turn'] !== message.event.data['turn'] || journalRecordIdentity(record) !== link?.recordId) {
        throw new Error('MCU evidence receipt is no longer available')
      }
      let receipt = receipts.get(record.event.seq)
      if (receipt === undefined) {
        const ordinal = receipts.size + 1
        receipt = { id: `receipt-${ordinal}`, prefixId: `prefix-${ordinal}`,
          sha256: createHash('sha256').update(JSON.stringify(record.event)).digest('hex') }
        receipts.set(record.event.seq, receipt)
      }
      return { kind: 'local', recordId: receipt.id, field: 'observations' }
    })
    return { id: `observation-${index + 1}`, subject: observation.subject, stage: observation.stage, status: observation.status, evidence,
      parserVersion: observation.parserVersion, reason: observation.reason, ...(observation.value === undefined
        || observation.subject === 'debug.breakpoint' && observation.value !== 'HAL_UART_Receive_IT' ? {} : { value: observation.value }) }
  })
  const prefix = [...receipts.values()].map(receipt => ({ id: receipt.prefixId, role: 'tool', toolName: 'exec_command',
    recordId: receipt.id, isError: false,
    text: JSON.stringify({ observations: normalized.filter(item => item.evidence.some(ref => ref.recordId === receipt.id))
      .map(item => ({ id: item.id, subject: item.subject, status: item.status, reason: item.reason, ...('value' in item ? { value: item.value } : {}) })) }) }))
  const context = { stages: [...new Set(normalized.map(item => item.stage))], receiptCount: receipts.size,
    observationCount: normalized.length }
  const turn = message.event.data['turn']
  const turnRecords = typeof turn === 'number'
    ? records.filter(record => record.event.data['turn'] === turn)
    : [message]
  const workspaceIdentity = resolve(workspaceRoot).replaceAll('\\', '/')
  const canonicalWorkspaceIdentity = process.platform === 'win32' ? workspaceIdentity.toLowerCase() : workspaceIdentity
  const messageBody = message.event.data['message'] as { content?: unknown } | undefined
  const answerContentCount = Array.isArray(messageBody?.content) ? messageBody.content.length : 0
  const toolCallCount = turnRecords.filter(record => record.event.type === 'tool/call').length
  const redactions = { summary: [
    { category: 'answer-content', count: answerContentCount },
    { category: 'tool-arguments', count: toolCallCount },
    { category: 'raw-receipt-content', count: receipts.size },
    { category: 'workspace-path', count: 1 },
  ] }
  return JSON.stringify({
    format: 'mcu-evidence-index', schemaVersion: 2, source: {
      kind: 'local-session-index', requiresOriginalSession: true,
      messageHash: hash(JSON.stringify(message.event)),
      turnHash: hash(JSON.stringify(turnRecords.map(record => record.event))),
      sessionHash: hash(sessionId),
      workspaceHash: hash(canonicalWorkspaceIdentity),
    },
    ...(includeContext ? { context } : {}),
    redactions,
    receipts: [...receipts.values()].map(({ id, sha256 }) => ({ id, sha256 })),
    receiptMappings: [...receipts.values()].map(({ id, prefixId }) => ({ receiptId: id, prefixId })),
    prefix, observations: normalized,
  }, null, 2) + '\n'
}
