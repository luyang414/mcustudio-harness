import { resolve } from 'node:path'
import { replaceOnce } from '../../scripts/dsh-reference-preview.mjs'

const directory = 'packages/client/ui-deliverables/src/client/'
const input = resolve(import.meta.dirname, '../../apps/desktop/renderer/src/adapters/desktop-client/presented-files.ts').replaceAll('\\', '/')
const messages = {
  zh: ['正在检查文件…', '文件已缺失，点击重新检查', '无法预览，点击重新检查', '重新检查 {name}'],
  en: ['Checking file…', 'File missing. Click to check again.', 'Preview unavailable. Click to check again.', 'Check {name} again'],
  ja: ['ファイルを確認中…', 'ファイルが見つかりません。クリックして再確認します。', 'プレビューできません。クリックして再確認します。', '{name} を再確認'],
  es: ['Comprobando archivo…', 'Falta el archivo. Haz clic para volver a comprobarlo.', 'Vista previa no disponible. Haz clic para volver a comprobarlo.', 'Volver a comprobar {name}'],
  fr: ['Vérification du fichier…', 'Fichier manquant. Cliquez pour vérifier à nouveau.', 'Aperçu indisponible. Cliquez pour vérifier à nouveau.', 'Vérifier à nouveau {name}'],
  de: ['Datei wird geprüft…', 'Datei fehlt. Zum erneuten Prüfen klicken.', 'Vorschau nicht verfügbar. Zum erneuten Prüfen klicken.', '{name} erneut prüfen'],
  ru: ['Проверка файла…', 'Файл отсутствует. Нажмите, чтобы проверить снова.', 'Предпросмотр недоступен. Нажмите, чтобы проверить снова.', 'Проверить {name} снова'],
  pt: ['Verificando arquivo…', 'Arquivo ausente. Clique para verificar novamente.', 'Prévia indisponível. Clique para verificar novamente.', 'Verificar {name} novamente'],
}
const keys = ['checking', 'missing', 'previewUnavailable', 'checkAgain']

function card(source) {
  let text = replaceOnce(source, `import type { ContextMenuTriggerProps } from '@deepseek-ai/dsh-client-ui-context-menu/client'
/** File identity, Sidebar preview, and contributed native actions for one delivery. */
import type { ReactNode } from 'react'
import { resolveWorkspacePath } from '@deepseek-ai/dsh-util-workspace-path'`, `/** File identity and revalidated Sidebar preview for one delivery. */
import { useCallback, useEffect, useId, useRef, useState } from 'react'
import { accessPresentedFile } from ${JSON.stringify(input)}`)
  text = replaceOnce(text, `import type { PresentedHost } from '../presented.ts'
import type { PresentedOpenPhase } from './present-open.ts'
`, '')
  text = replaceOnce(text, `/**
 * Render independent file actions without nesting buttons inside a clickable card.
 * @param props - durable file metadata, Sidebar preview, Host capabilities, gesture status, and localized copy.
 * @returns the file card and its anchored action menu.
 */
export function PresentedFileCard({ file, cwd, phase, host, onPreview, contextMenuProps, actions, t }: {
  file: PresentedPath
  cwd: string | undefined
  phase: PresentedOpenPhase | undefined
  host: PresentedHost | null
  onPreview: () => void
  contextMenuProps: ContextMenuTriggerProps
  actions: ReactNode
} & PropsLocale<typeof NS>) {
  const reveal = host?.fileManager ?? 'directory'`, `export function PresentedFileCard({ file, sessionId, onPreview, t }: {
  file: PresentedPath
  sessionId: string
  onPreview: (path: string) => void
} & PropsLocale<typeof NS>) {
  const [availability, setAvailability] = useState<'checking' | 'ready' | 'missing' | 'unavailable'>('checking')
  const statusId = useId()
  const pending = useRef<AbortController | undefined>(undefined)
  const check = useCallback((preview?: (path: string) => void) => {
    pending.current?.abort()
    const controller = new AbortController()
    pending.current = controller
    setAvailability('checking')
    void accessPresentedFile(sessionId, file.path, controller.signal, preview).then(result => {
      if (!controller.signal.aborted) setAvailability(result.status)
    })
  }, [file.path, sessionId])
  useEffect(() => {
    check()
    return () => pending.current?.abort()
  }, [check])`)
  text = replaceOnce(text, `  const status = phase === undefined
    ? cardDescription(file.description, metadata)
    : t(reveal === 'directory' && phase === 'revealing' ? 'presented.directoryOpening'
      : reveal === 'directory' && phase === 'revealError' ? 'presented.directoryError' : \`presented.\${phase}\`)
  return <div className={css.file} data-presented-file>
    <button type="button" className={css.cardPreview} title={resolveWorkspacePath(cwd, file.path)}
      aria-label={t('presented.previewCard', { name: file.path })} onClick={onPreview}
      {...contextMenuProps} />`, `  const ready = availability === 'ready'
  const unavailable = availability === 'missing' || availability === 'unavailable'
  const status = ready ? cardDescription(file.description, metadata)
    : t(availability === 'checking' ? 'presented.checking' : availability === 'missing' ? 'presented.missing' : 'presented.previewUnavailable')
  return <div className={css.file} data-presented-file data-availability={availability}>
    <button type="button" className={css.cardPreview} title={ready ? file.path : status}
      aria-label={t(unavailable ? 'presented.checkAgain' : 'presented.previewCard', { name: file.path })}
      aria-describedby={ready ? undefined : statusId} aria-busy={availability === 'checking' || undefined}
      onClick={() => check(onPreview)} />`)
  text = replaceOnce(text, `        <span className={css.description} data-presented-description role={phase === undefined ? undefined : 'status'}
          data-error={phase === 'error' || phase === 'revealError' || phase === 'nativeUnavailable' ? true : undefined}>`, `        <span id={statusId} className={css.description} data-presented-description role={ready ? undefined : 'status'}
          data-error={unavailable || undefined}>`)
  return replaceOnce(text, '      <div className={css.actions}>{actions}</div>\n', '')
}

export const deliverableCardsOverlay = {
  input,
  targets: ['Deliverables.tsx', 'PresentedFileCard.tsx', 'index.ts', 'locales.ts'].map(name => directory + name),
  moduleId: '@deepseek-ai/dsh-client-ui-deliverables',

  apply(file, source) {
    if (file === directory + 'PresentedFileCard.tsx') return card(source)
    if (file === directory + 'Deliverables.tsx') {
      let text = replaceOnce(source, `import { Button, IconChevronDownOutlineRegular, IconChevronUpOutlineRegular }`,
        'import { IconChevronDownOutlineRegular, IconChevronUpOutlineRegular }')
      text = replaceOnce(text, 'import { presentedFileUrl } from \'../presented.ts\'\n', '')
      text = replaceOnce(text, `  matched, openFile, useContextMenu, t, sessionId, useSessions, openPresented, openChangesReview, usePresentedOpen, usePresentedHost,
  useChangesDiff, loadChangesDiff, useChangesSummary, reloadPresentedHost, loadChangesSummary, useShowCodeDiff, renderSlot,`, `  matched, openFile, t, sessionId, useSessions, openChangesReview,
  useChangesDiff, loadChangesDiff, useChangesSummary, loadChangesSummary, useShowCodeDiff,`)
      text = replaceOnce(text, '  const { getTriggerProps } = useContextMenu()\n', '')
      text = replaceOnce(text, '  const states = usePresentedOpen(value => value)\n  const host = usePresentedHost(value => value)\n', '')
      text = replaceOnce(text, '  useEffect(() => {\n    if (host === null) void reloadPresentedHost()\n  }, [host, reloadPresentedHost])\n', '')
      return replaceOnce(text, `      {host === 'error' && <div className={css.hostStatus}>
        <span>{t('presented.hostError')}</span>
        <Button size="sm" onClick={() => { void reloadPresentedHost() }}>{t('presented.retry')}</Button>
      </div>}
      {host !== null && host !== 'error' && !host.available && <span className={css.hostStatus}>{t('presented.unavailable')}</span>}
      <div className={css.presented} data-presented-files-row data-single={matched.presented.length === 1 ? true : undefined}>
        {presented.map(file => <PresentedFileCard key={\`\${file.seq}:\${file.index}\`} file={file} cwd={cwd}
          phase={states[presentedFileUrl(sessionId, file.seq, file.index)]}
          host={host === 'error' ? null : host} t={t}
          onPreview={() => { openFile(file.path) }}
          contextMenuProps={getTriggerProps({ kind: 'file', value: { sessionId, path: file.path } })}
          actions={renderSlot('deliverables.file.actions', {
            actionUrl: presentedFileUrl(sessionId, file.seq, file.index),
            available: host !== null && host !== 'error' && host.available,
            pending: states[presentedFileUrl(sessionId, file.seq, file.index)] === 'opening'
              || states[presentedFileUrl(sessionId, file.seq, file.index)] === 'revealing',
            onAction: (action, application) => openPresented(sessionId, file.seq, file.index, action, application),
          })} />)}`, `      <div className={css.presented} data-presented-files-row data-single={matched.presented.length === 1 ? true : undefined}>
        {presented.map(file => <PresentedFileCard key={\`\${sessionId}:\${file.seq}:\${file.index}\`} file={file}
          sessionId={sessionId} t={t} onPreview={openFile} />)}`)
    }
    if (file === directory + 'index.ts') {
      const text = replaceOnce(source, '  deliverablesDefinition, presentedForClosing, producedFileMentions, selectProducedFiles,',
        '  deliverablesDefinition, producedFileMentions, selectProducedFiles,')
      return replaceOnce(text, `      const presented = presentedForClosing(owner)
      if (paths === null && presented.length === 0) return undefined
      return producedFileMentions([...new Set([...paths ?? [], ...presented.map(file => file.path)])], owner.openFile,`,
      `      if (paths === null) return undefined
      return producedFileMentions(paths, owner.openFile,`)
    }
    if (file === directory + 'locales.ts') {
      let text = source
      for (const [locale, values] of Object.entries(messages)) {
        const declaration = locale === 'en' ? 'export const en: Record<DeliverablesKey, string> = {' : `export const ${locale} = {`
        const entries = values.map((value, index) => `  'presented.${keys[index]}': ${JSON.stringify(value)},`)
        text = replaceOnce(text, declaration, [declaration, ...entries].join('\n'))
      }
      return text
    }
    throw new Error(`Unknown DSH delivery cards overlay input: ${file}`)
  },

  assertEmitted(files) {
    const chunks = files.filter(file => file.type === 'chunk')
    if (!chunks.some(file => Object.keys(file.modules).some(module => module.replaceAll('\\', '/') === input))
      || !chunks.some(file => file.code.includes('presented.previewUnavailable'))) throw new Error('Missing DSH delivered file cards adapter')
  },
}
