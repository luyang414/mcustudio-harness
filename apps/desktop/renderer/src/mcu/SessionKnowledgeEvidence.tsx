import {
  knowledgeQueryEvidenceAt, type CodingKnowledgePin, type CodingKnowledgeRequest, type CodingKnowledgeResult,
  type KnowledgeEvidenceRef, type KnowledgeQueryEvidence,
} from '@agent-desktop/desktop-protocol'
import { dshSessionId } from '../adapters/desktop-client/session-id'
import { KnowledgeEvidenceView } from './KnowledgeEvidenceView'

type GetView = () => Promise<{
  hostInstanceId?: string
  snapshot?: { coding?: { workspaceId: string; sessionId?: string } }
} | undefined>

type ReadKnowledge = (input: CodingKnowledgeRequest) => Promise<CodingKnowledgeResult>

export async function readSessionKnowledgeEvidence(
  sessionId: string, pin: CodingKnowledgePin, evidenceRef: KnowledgeEvidenceRef, offset: number | undefined,
  getView: GetView, read: ReadKnowledge,
): Promise<CodingKnowledgeResult> {
  const view = await getView()
  const coding = view?.snapshot?.coding
  const hostInstanceId = view?.hostInstanceId
  if (hostInstanceId === undefined || coding?.sessionId === undefined
    || dshSessionId(coding.workspaceId, coding.sessionId) !== sessionId) {
    throw new Error('请先打开此会话，再读取知识证据。')
  }
  return read({ kind: 'source', binding: 'session', pin, evidenceRef, ...(offset === undefined ? {} : { offset }),
    context: { hostInstanceId, workspaceId: coding.workspaceId, sessionId: coding.sessionId } })
}

export function SessionKnowledgeEvidence({ sessionId, meta }: { sessionId: string; meta: unknown }) {
  if (typeof meta !== 'object' || meta === null || !('knowledgeEvidence' in meta)) return null
  let evidence: KnowledgeQueryEvidence
  try { evidence = knowledgeQueryEvidenceAt(meta.knowledgeEvidence, 'knowledgeEvidence') }
  catch { return null }
  if (!evidence.missing && evidence.refs.length === 0) return null
  return (
    <details>
      <summary>手册与 SDK 证据 · {evidence.pin.skillId}@{evidence.pin.version}</summary>
      <KnowledgeEvidenceView evidence={evidence} read={async (evidenceRef, offset) => {
        const host = (window as Window & { localDshHost?: { getView: GetView } }).localDshHost
        const api = window.mcuDesktop?.mcu
        if (host === undefined || api === undefined) throw new Error('当前桌面未提供会话取证接口。')
        return readSessionKnowledgeEvidence(sessionId, evidence.pin, evidenceRef, offset, () => host.getView(), input => api.knowledge(input))
      }} />
    </details>
  )
}
