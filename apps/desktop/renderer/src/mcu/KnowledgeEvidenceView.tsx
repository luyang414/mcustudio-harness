import { useState } from 'react'
import type { CodingKnowledgeResult, KnowledgeEvidence, KnowledgeEvidenceRef } from '@agent-desktop/desktop-protocol'
import css from './WorkspacePanels.module.css'
import { Button } from '../ui'

type Source = Extract<CodingKnowledgeResult, { kind: 'source' }>

function label(ref: KnowledgeEvidenceRef): string {
  if ('sdk_path' in ref) return `${ref.sdk_path}:${ref.line}`
  return `${ref.source_id} · ${ref.section_slug ?? ('chunk_id' in ref ? ref.chunk_id : '')}`
}

export function KnowledgeEvidenceView({ evidence, read }: {
  evidence: KnowledgeEvidence
  read(ref: KnowledgeEvidenceRef, offset?: number): Promise<CodingKnowledgeResult>
}) {
  const [source, setSource] = useState<{ ref: KnowledgeEvidenceRef; page: Source }>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string>()

  async function open(ref: KnowledgeEvidenceRef, offset?: number) {
    setBusy(true)
    setError(undefined)
    setSource(undefined)
    try {
      const page = await read(ref, offset)
      if (page.kind !== 'source') throw new Error('读取结果类型不匹配。')
      setSource({ ref, page })
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '读取证据失败。')
    } finally {
      setBusy(false)
    }
  }

  return (
    <section aria-label="查询证据">
      {evidence.missing ? <p className={css.subtle}>部分查询事实缺少已映射的来源。</p> : null}
      {evidence.refs.length > 0 ? <ul>
        {evidence.refs.map(ref => <li key={JSON.stringify(ref)}>
          <Button variant="ghost" size="sm" disabled={busy} onClick={() => void open(ref)}>{label(ref)}</Button>
        </li>)}
      </ul> : null}
      {busy ? <p role="status">正在读取证据…</p> : null}
      {error === undefined ? null : <p role="alert" className={css.detailsError}>{error}</p>}
      {source === undefined ? null : (
        <div>
          <p>{source.page.label}</p>
          <pre className={css.knowledgeOutput}>{source.page.text}</pre>
          {source.page.nextOffset === undefined ? null
            : <Button variant="ghost" size="sm" onClick={() => void open(source.ref, source.page.nextOffset)}>下一页</Button>}
        </div>
      )}
    </section>
  )
}
