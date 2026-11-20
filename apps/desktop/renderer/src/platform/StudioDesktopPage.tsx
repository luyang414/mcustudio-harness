import type { ReactNode } from 'react'
import css from './StudioDesktopPage.module.css'

interface SessionLayout {
  conversation: ReactNode
  inspector: ReactNode
  bottom: ReactNode
  controls: ReactNode
  inspectorWidth: number
}

export function StudioDesktopPage({ page, overlays }: { page: ReactNode; overlays: ReactNode }) {
  return (
    <>
      <div className={css.home} data-studio-page="home">{page}</div>
      {overlays}
    </>
  )
}

export function StudioSessionPane({ conversation, inspector, bottom, controls, inspectorWidth }: SessionLayout) {
  return (
    <section className={css.session} data-studio-page="session" aria-label="会话内容"
      style={{ gridTemplateColumns: `minmax(0, 1fr) minmax(0, ${inspectorWidth}px)` }}>
      <div className={css.conversation}>{conversation}</div>
      <div className={css.inspector}>{inspector}</div>
      {bottom}
      {controls}
    </section>
  )
}
