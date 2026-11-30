import { useEffect, useRef, useState } from 'react'
import { PROJECT_TEMPLATES } from '@agent-desktop/desktop-protocol'
import css from './KnowledgePackagesPage.module.css'

export const PROJECT_TEMPLATES_PANEL = 'mcu-project-templates'

export function ProjectTemplatesPage({ begin }: { begin: (prompt: string, signal: AbortSignal) => Promise<void> }) {
  const pending = useRef<AbortController | undefined>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string>()
  useEffect(() => () => pending.current?.abort(), [])

  async function useTemplate(template: typeof PROJECT_TEMPLATES[number]) {
    if (pending.current !== undefined) return
    const operation = new AbortController()
    pending.current = operation
    setBusy(true)
    setError(undefined)
    const prompt = `使用${template.vendor}工程模板（templateId: ${template.id}）创建 MCU 工程。请用问答卡补齐料号、SDK 目录和其余必需参数，预览后等我确认。`
    try {
      await begin(prompt, operation.signal)
    } catch (cause) {
      if (!operation.signal.aborted) setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      pending.current = undefined
      if (!operation.signal.aborted) setBusy(false)
    }
  }

  return <main className={css.page} aria-labelledby="project-templates-title">
    <header className={css.header}><h1 id="project-templates-title">工程模板</h1></header>
    {error === undefined ? null : <p role="alert">{error}</p>}
    {PROJECT_TEMPLATES.map(template => <article key={template.id} className={css.row}>
      <div>
        <h3>{template.vendor}</h3>
        {template.series.map(series => <div key={series.name}>
          <p>{series.name} <span className={css.muted}>· 需本地 SDK {series.sdkVersion}</span></p>
          <p>{series.parts.join('、')}</p>
        </div>)}
      </div>
      <button className={css.primary} type="button" disabled={busy} onClick={() => void useTemplate(template)}>选择空目录</button>
    </article>)}
  </main>
}
