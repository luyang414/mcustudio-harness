import { resolve } from 'node:path'
import { replaceOnce } from '../../scripts/dsh-reference-preview.mjs'

const renderer = '../../apps/desktop/renderer/src/mcu/'
const input = resolve(import.meta.dirname, renderer + 'PromptTemplateEditor.tsx').replaceAll('\\', '/')
const styles = resolve(import.meta.dirname, renderer + 'PromptTemplateEditor.module.css')
const message = 'packages/client/ui-chat/src/client/chat/MessageItem.tsx'
const settings = 'packages/client/ui-settings-general/src/client/McuLocalSettings.tsx'
const chatModule = '@deepseek-ai/dsh-client-ui-chat'
const settingsModule = '@deepseek-ai/dsh-client-ui-settings-general'

function replaceSection(source, first, next, replacement) {
  const start = source.indexOf(first)
  const end = source.indexOf(next, start + first.length)
  if (start === -1 || end === -1) throw new Error(`Missing Prompt template overlay anchors: ${first} and ${next}`)
  return replaceOnce(source, source.slice(start, end), replacement)
}

export const promptTemplateSaveOverlay = {
  inputs: [input, styles],
  targets: [message, settings],
  modules: [chatModule, settingsModule],

  apply(file, source) {
    if (file === message) {
      let text = replaceOnce(source,
        '  node, renderFactorySlot, loadImage, renderSlotChain, t,',
        '  node, renderFactorySlot, loadImage, renderSlotChain, t, cwd, sessionId,')
      const first = '          time={data.time}\n          clock="start"'
      text = replaceOnce(text, first, `${first}
          extraActions={<SaveMessagePromptTemplateAction body={messageTextForPromptTemplate(data.content)} sessionId={sessionId} workspaceRoot={cwd} record={node} seq={node.anchorSeq}
            className={actionStyles.action} icon={<IconSaveOutlineRegular />} />}`)
      return `import { SaveMessagePromptTemplateAction, messageTextForPromptTemplate } from ${JSON.stringify(input)}
import { IconSaveOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives'
import actionStyles from './MessageIconActions.module.css'
${text}`
    }
    if (file === settings) {
      let text = replaceSection(source, 'interface PromptTemplateView {', 'interface DataStorageCategory',
        'type PromptTemplateView = PromptTemplateStatus["templates"][number]\n')
      text = replaceOnce(text, 'useState<PromptTemplatesStatus | undefined>(undefined)', 'useState<PromptTemplateStatus | undefined>(undefined)')
      text = text.replaceAll(' as PromptTemplatesStatus', ' as PromptTemplateStatus')
      text = replaceSection(text, '  const [templateEditing,', '  const load =', `  const [templateEditing, setTemplateEditing] = useState<{ draft: PromptTemplateDraft; target: PromptTemplateStatus } | null>(null)

`)
      text = replaceSection(text, '  const newTemplate =', '  const deleteTemplate =', `  const newTemplate = (scope: 'global' | 'project'): void => {
    if (templates !== undefined) setTemplateEditing({ draft: promptTemplateDraft(scope), target: templates })
  }

  const editTemplate = (template: PromptTemplateView): void => {
    if (templates !== undefined) setTemplateEditing({ draft: { ...template, editing: true }, target: templates })
  }

`)
      text = replaceOnce(text, "{ op: 'delete', scope: template.scope, name: template.name }",
        "{ op: 'delete', scope: template.scope, name: template.name, workspaceId: templates?.workspaceId }")
      text = replaceOnce(text, "{ op: 'install-starters', scope }", "{ op: 'install-starters', scope, workspaceId: templates?.workspaceId }")
      text = replaceOnce(text, 'disabled={busy} onClick={() => { newTemplate(scope) }}',
        "disabled={busy || templates === undefined || (scope === 'global' && templates.globalUnavailable !== undefined)} onClick={() => { newTemplate(scope) }}")
      text = replaceOnce(text, 'disabled={busy} onClick={() => { void installStarters(scope) }}',
        "disabled={busy || templates === undefined || (scope === 'global' && templates.globalUnavailable !== undefined)} onClick={() => { void installStarters(scope) }}")
      text = replaceOnce(text, "{templatesFor(scope).length === 0 ? <p className={css.empty}>还没有模板。</p> : (",
        "{scope === 'global' && templates?.globalUnavailable !== undefined ? <p className={css.empty}>{templates.globalUnavailable}</p>\n                : templatesFor(scope).length === 0 ? <p className={css.empty}>还没有模板。</p> : (")
      for (const op of ['delete', 'install-starters']) {
        const anchor = `op: '${op}',`
        const start = text.indexOf(anchor)
        const status = '      if (next !== undefined) setTemplates(next as PromptTemplateStatus)'
        const end = text.indexOf(status, start)
        if (start < 0 || end < 0) throw new Error(`Missing template status update after ${op}`)
        text = text.slice(0, end) + '      if (next !== undefined) { setTemplates(next as PromptTemplateStatus); notifyPromptTemplatesChanged() }' + text.slice(end + status.length)
      }
      text = replaceSection(text, '          {templateEditing === null ? null : (', '          {templates?.error', `          {templateEditing === null ? null : (
            <div className={css.form}>
              <span className={css.formTitle}>{templateEditing.draft.editing ? '编辑 /' + templateEditing.draft.name : '新建模板'}</span>
              <PromptTemplateEditor key={templateEditing.draft.scope + ':' + templateEditing.draft.name}
                initial={templateEditing.draft} target={templateEditing.target} onBusy={setBusy}
                onCancel={() => { setTemplateEditing(null) }}
                onSaved={status => { setTemplates(status); setTemplateEditing(null) }} />
            </div>
          )}
`)
      return `import { PromptTemplateEditor, notifyPromptTemplatesChanged, promptTemplateDraft, type PromptTemplateDraft, type PromptTemplateStatus } from ${JSON.stringify(input)}
${text}`
    }
    throw new Error(`Unknown DSH Prompt template overlay input: ${file}`)
  },

  assertEmitted(id, files) {
    const chunks = files.filter(file => file.type === 'chunk')
    if (!chunks.some(file => Object.keys(file.modules).some(module => module.replaceAll('\\', '/') === input))) {
      throw new Error(`Missing shared Prompt template editor in ${id}`)
    }
    if (id === chatModule && !chunks.some(file => file.code.includes('保存为 Prompt 模板'))) {
      throw new Error('Missing conversation Prompt template action')
    }
  },
}
