import { resolve } from 'node:path'
import { replaceOnce } from '../../scripts/dsh-reference-preview.mjs'

const directory = 'packages/client/ui-deliverables/src/client/'
const input = resolve(import.meta.dirname, '../../apps/desktop/renderer/src/adapters/desktop-client/turn-changes-fetch.ts').replaceAll('\\', '/')
const messages = {
  zh: ['轮次期间观察到的文件差异', '该轮快照已清理或缺失。', '该轮快照已损坏，无法读取。', '该轮快照保存失败。', '该文件的对比超出该轮的保存上限。'],
  en: ['File changes observed during the turn', 'The turn snapshot was removed or is missing.', 'The turn snapshot is damaged and cannot be read.', 'The turn snapshot could not be saved.', 'This file comparison exceeded the turn’s storage limit.'],
  ja: ['ターン中に確認されたファイルの差分', 'ターンのスナップショットが削除されたか、見つかりません。', 'ターンのスナップショットが破損し、読み取れません。', 'ターンのスナップショットを保存できませんでした。', 'このファイルの比較はターンの保存上限を超えました。'],
  es: ['Cambios en archivos observados durante el turno', 'La instantánea del turno se eliminó o no se encuentra.', 'La instantánea del turno está dañada y no se puede leer.', 'No se pudo guardar la instantánea del turno.', 'La comparación de este archivo superó el límite de almacenamiento del turno.'],
  fr: ['Modifications de fichiers observées pendant le tour', 'L’instantané du tour a été supprimé ou est introuvable.', 'L’instantané du tour est corrompu et illisible.', 'L’instantané du tour n’a pas pu être enregistré.', 'La comparaison de ce fichier a dépassé la limite de stockage du tour.'],
  de: ['Während des Durchlaufs beobachtete Dateiänderungen', 'Die Momentaufnahme wurde entfernt oder fehlt.', 'Die Momentaufnahme ist beschädigt und kann nicht gelesen werden.', 'Die Momentaufnahme konnte nicht gespeichert werden.', 'Dieser Dateivergleich hat das Speicherlimit des Durchlaufs überschritten.'],
  ru: ['Изменения файлов, замеченные в ходе этого шага', 'Снимок этого шага удалён или отсутствует.', 'Снимок этого шага повреждён и не читается.', 'Не удалось сохранить снимок этого шага.', 'Сравнение этого файла превысило лимит хранилища для шага.'],
  pt: ['Alterações de arquivos observadas durante o turno', 'O instantâneo do turno foi removido ou não foi encontrado.', 'O instantâneo do turno está corrompido e não pode ser lido.', 'Não foi possível salvar o instantâneo do turno.', 'A comparação deste arquivo excedeu o limite de armazenamento do turno.'],
}
const keys = ['observed', 'snapshotMissing', 'snapshotCorrupt', 'writeFailed', 'storageLimit']
const statusImport = names => `import { ${names} } from ${JSON.stringify(input)}\n`

export const turnChangesHistoryOverlay = {
  input,
  targets: ['changes-summary.ts', 'changes-diff.ts', 'Deliverables.tsx', 'ReviewTab.tsx', 'FileDiff.tsx', 'locales.ts'].map(name => directory + name),
  moduleId: '@deepseek-ai/dsh-client-ui-deliverables',

  apply(file, source) {
    if (file === directory + 'changes-summary.ts' || file === directory + 'changes-diff.ts') {
      const summary = file.endsWith('summary.ts')
      let text = replaceOnce(source, summary ? "ChangesSummary | 'missing'" : "ChangesDiff | 'missing'",
        summary ? "ChangesSummary | TurnChangesUnavailableMessage | 'missing'" : "ChangesDiff | TurnChangesUnavailableMessage | 'missing'")
      text = replaceOnce(text, '      decode: async (response) => {', [
        '      decode: async (response) => {',
        '        const unavailable = turnChangesUnavailableMessage(response.status)',
        '        if (unavailable !== undefined) return unavailable',
      ].join('\n'))
      return statusImport('turnChangesUnavailableMessage, type TurnChangesUnavailableMessage') + text
    }
    if (file === directory + 'Deliverables.tsx') {
      const text = replaceOnce(source, '  return <>\n    {changes !== null && <ChangedFiles', `  return <>
    {isTurnChangesUnavailableMessage(summary) && <p className={css.hostStatus} role="status">{t(summary)}</p>}
    {changes !== null && <p className={css.hostStatus}>{t('history.observed')}</p>}
    {changes !== null && <ChangedFiles`)
      return statusImport('isTurnChangesUnavailableMessage') + text
    }
    if (file === directory + 'ReviewTab.tsx') {
      let text = replaceOnce(source, "summary === 'missing' ? 'missing' : 'ready'",
        "summary === 'missing' || isTurnChangesUnavailableMessage(summary) ? 'missing' : 'ready'")
      text = replaceOnce(text, "{summaryState === 'missing' && <p className={diffCss.status}>{t('diff.missing')}</p>}",
        "{summaryState === 'missing' && <p className={diffCss.status}>{t(isTurnChangesUnavailableMessage(summary) ? summary : 'diff.missing')}</p>}\n"
        + "      {summaryState === 'ready' && <p className={diffCss.status}>{t('history.observed')}</p>}")
      return statusImport('isTurnChangesUnavailableMessage') + text
    }
    if (file === directory + 'FileDiff.tsx') {
      const text = replaceOnce(source, "  if (state === 'missing')", "  if (isTurnChangesUnavailableMessage(state)) return <p className={css.status}>{t(state)}</p>\n  if (state === 'missing')")
      return statusImport('isTurnChangesUnavailableMessage') + text
    }
    if (file === directory + 'locales.ts') {
      let text = source
      for (const [locale, values] of Object.entries(messages)) {
        const declaration = locale === 'en' ? 'export const en: Record<DeliverablesKey, string> = {' : `export const ${locale} = {`
        const entries = values.map((value, index) => `  'history.${keys[index]}': ${JSON.stringify(value)},`)
        text = replaceOnce(text, declaration, [declaration, ...entries].join('\n'))
      }
      return text
    }
    throw new Error(`Unknown DSH turn history overlay input: ${file}`)
  },

  assertEmitted(files) {
    const chunks = files.filter(file => file.type === 'chunk')
    if (!chunks.some(file => Object.keys(file.modules).some(module => module.replaceAll('\\', '/') === input))
      || !chunks.some(file => file.code.includes('history.snapshotCorrupt'))) throw new Error('Missing DSH turn history adapter')
  },
}
