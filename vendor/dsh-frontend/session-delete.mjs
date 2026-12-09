import { resolve } from 'node:path'
import { replaceOnce } from '../../scripts/dsh-reference-preview.mjs'

const component = resolve(import.meta.dirname, '../../apps/desktop/renderer/src/mcu/SessionDeleteAction.tsx')
const indexTarget = 'packages/client/ui-workspace/src/client/index.ts'
const localeTarget = 'packages/client/ui-workspace/src/client/locales.ts'
const translations = [
  ['删除会话', '将永久删除“{name}”及其记录，无法撤销。'],
  ['Delete session', 'This permanently deletes “{name}” and its records. This cannot be undone.'],
  ['セッションを削除', '「{name}」とその記録を完全に削除します。元に戻せません。'],
  ['Eliminar sesión', 'Esto elimina permanentemente «{name}» y sus registros. No se puede deshacer.'],
  ['Supprimer la session', 'Cela supprime définitivement « {name} » et ses enregistrements. Cette action est irréversible.'],
  ['Sitzung löschen', 'Dadurch werden „{name}“ und die zugehörigen Aufzeichnungen dauerhaft gelöscht. Dies kann nicht rückgängig gemacht werden.'],
  ['Удалить сеанс', 'Это навсегда удалит «{name}» и его записи. Отменить это действие нельзя.'],
  ['Excluir sessão', 'Isso exclui permanentemente “{name}” e seus registros. Não é possível desfazer.'],
]

function addLocales(source) {
  let index = 0
  const text = source.replace(/^  'delete\.workspace':[^\n]*\n/gmu, (line) => {
    const entry = translations[index++]
    if (entry === undefined) throw new Error('ui-workspace locales contain more delete.workspace entries than expected')
    return `${line}  'delete.session': ${JSON.stringify(entry[0])},\n  'delete.session.desc': ${JSON.stringify(entry[1])},\n`
  })
  if (index !== translations.length) throw new Error(`ui-workspace locales expected ${translations.length} delete.workspace entries, found ${index}`)
  return text
}

/** Add the first-party Session delete row without changing DSH's built-in menu registration. */
export const sessionDeleteOverlay = {
  targets: [indexTarget, localeTarget],
  input: component,

  apply(file, source) {
    if (file === localeTarget) return addLocales(source)
    if (file !== indexTarget) return source
    const anchor = '  registerSessionMenus(ctx, {'
    const text = replaceOnce(source, anchor, `  ctx.slots.inject('sidebar.workspaces.session.menu.item', () => ctx.slots.register({
    name: 'sidebar.workspaces.session.menu.item', id: 'mcu-session-delete', order: 500,
    inject: () => ({ t: ctx.locale.bind(NS) }),
  }, SessionDeleteMenuItem))
  ctx.slots.inject('shell.overlay', () => ctx.slots.register({
    name: 'shell.overlay', id: 'mcu-session-delete-dialog', locale: NS,
    inject: () => ({ t: ctx.locale.bind(NS) }),
  }, SessionDeleteDialog))
${anchor}`)
    return `import { SessionDeleteDialog, SessionDeleteMenuItem } from ${JSON.stringify(component.replaceAll('\\', '/'))}\n${text}`
  },
}
