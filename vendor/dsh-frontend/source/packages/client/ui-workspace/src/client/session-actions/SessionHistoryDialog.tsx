import { useEffect, useRef, useState } from 'react'
import { Button, Modal } from '@deepseek-ai/dsh-client-ui-primitives'
import type { SessionEventLikeEntry, SessionEventStream, SessionEventStreamOptions } from '@deepseek-ai/dsh-api-session-controller/client'
import type { TranslateNS } from '@deepseek-ai/dsh-client-locale/client'
import css from '../rows/WorkspaceBrowser.module.css'

export function SessionHistoryDialog({ title, openHistory, close, t }: {
  title: string
  openHistory: (options: SessionEventStreamOptions) => SessionEventStream
  close: () => void
  t: TranslateNS<'workspace'>
}) {
  const stream = useRef<SessionEventStream | null>(null)
  const paging = useRef(false)
  const [page, setPage] = useState<{ entries: readonly SessionEventLikeEntry[]; hasMore: boolean }>()
  const [error, setError] = useState(false)
  const [loading, setLoading] = useState(true)
  useEffect(() => {
    let live = true
    setPage(undefined)
    setError(false)
    setLoading(true)
    const failed = () => {
      if (!live) return
      setError(true)
      setLoading(false)
    }
    const history = openHistory({
      publish(change) {
        if (!live || (change.type !== 'replace' && change.type !== 'prepend')) return
        if (change.type === 'replace') {
          setPage({ entries: change.entries, hasMore: change.hasMore })
          return
        }
        setPage(previous => {
          const visible = previous?.entries ?? []
          const seen = new Set(visible.map(({ event }) => event.seq))
          const earlier = change.entries.filter(({ event }) => {
            if (seen.has(event.seq)) return false
            seen.add(event.seq)
            return true
          })
          return { entries: [...earlier, ...visible], hasMore: change.hasMore }
        })
      },
      failed,
    })
    stream.current = history
    void history.open({ maxMessages: 100 }).then(() => { if (live) setLoading(false) }, failed)
    return () => {
      live = false
      stream.current = null
      paging.current = false
      void history.dispose()
    }
  }, [openHistory])

  async function older() {
    const beforeSeq = page?.entries[0]?.event.seq
    if (loading || paging.current || beforeSeq === undefined || stream.current === null) return
    const history = stream.current
    paging.current = true
    setLoading(true)
    setError(false)
    try { await history.prepend({ beforeSeq, maxMessages: 100 }) }
    catch { if (stream.current === history) setError(true) }
    finally {
      if (stream.current === history) {
        paging.current = false
        setLoading(false)
      }
    }
  }

  const messages = (page?.entries ?? []).flatMap(({ event }) => {
    const content = event.type === 'user/message' && event.data.source.kind === 'user' ? event.data.content
      : event.type === 'assistant/message' ? event.data.message.content : []
    const text = content.flatMap(block => block.type === 'text' ? [block.text] : []).join('\n')
    return text === '' ? [] : [{ seq: event.seq, text, user: event.type === 'user/message' }]
  })
  return (
    <Modal open title={t('menu.previewHistory')} description={title} closeLabel={t('close')} onClose={close}
      className={css.historyDialog} footer={page?.hasMore === true && (
        <Button variant="outline" disabled={loading} onClick={() => { void older() }}>{t('history.older')}</Button>
      )}>
      <section className={css.historyPage} aria-busy={loading}>
        {error && <p role="alert">{t('history.failed')}</p>}
        {loading && <p role="status">{t('history.loading')}</p>}
        {page !== undefined && messages.length === 0 && <p>{t('history.empty')}</p>}
        {messages.map(message => <article key={message.seq}>
          <strong>{t(message.user ? 'history.user' : 'history.assistant')}</strong>
          <p>{message.text}</p>
        </article>)}
      </section>
    </Modal>
  )
}
