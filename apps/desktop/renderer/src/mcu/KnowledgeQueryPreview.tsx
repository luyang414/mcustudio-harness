import { useState, type FormEvent } from 'react'
import { collectKnowledgeEvidence, type CodingKnowledgeAction, type CodingKnowledgePin, type CodingKnowledgeResult } from '@agent-desktop/desktop-protocol'
import { KnowledgeEvidenceView } from './KnowledgeEvidenceView'
import css from './WorkspacePanels.module.css'

export function KnowledgeQueryPreview({ pin, run }: {
  pin: CodingKnowledgePin
  run(action: CodingKnowledgeAction): Promise<CodingKnowledgeResult>
}) {
  const [result, setResult] = useState<Extract<CodingKnowledgeResult, { kind: 'preview' }>>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string>()

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (busy) return
    const data = new FormData(event.currentTarget)
    setBusy(true)
    setResult(undefined)
    setError(undefined)
    try {
      const request: unknown = JSON.parse(String(data.get('request')))
      if (request === null || typeof request !== 'object' || Array.isArray(request)) throw new Error('查询请求必须是 JSON 对象。')
      const preview = await run({ kind: 'preview', pin, request: request as Record<string, unknown> })
      if (preview.kind !== 'preview') throw new Error('查询结果类型不匹配。')
      setResult(preview)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '查询失败。')
    } finally {
      setBusy(false)
    }
  }

  return (
    <details className={css.knowledgePreview}>
      <summary>查询预览</summary>
      <form onSubmit={event => void submit(event)}>
        <label>查询请求 JSON
          <textarea name="request" rows={5} required maxLength={16_384} />
        </label>
        <p className={css.subtle}>填写 Skill 查询契约中的字段。Host 按工程锁填充包标识、版本、料号和封装。</p>
        <button type="submit" disabled={busy}>{busy ? '查询中…' : '运行预览'}</button>
      </form>
      {error === undefined ? null : <p role="alert" className={css.detailsError}>{error}</p>}
      {result === undefined ? null : (
        <>
          <p>{result.matchesSession ? '工程查询绑定与当前会话快照一致。' : '本次使用工程锁。当前会话尚未固定相同的版本、料号和封装。'}</p>
          <pre className={css.knowledgeOutput}>{JSON.stringify(result.receipt, null, 2)}</pre>
          <KnowledgeEvidenceView evidence={collectKnowledgeEvidence(result.receipt)} read={(evidenceRef, offset) =>
            run({ kind: 'source', binding: 'project', pin, evidenceRef, ...(offset === undefined ? {} : { offset }) })} />
        </>
      )}
    </details>
  )
}
