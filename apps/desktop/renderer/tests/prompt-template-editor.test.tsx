import { renderToStaticMarkup } from 'react-dom/server'
import { expect, it, vi } from 'vitest'
import { PromptTemplateEditor, SaveMessagePromptTemplateAction, promptTemplateDestination, promptTemplateDraft, promptTemplateSaveRequest } from '../src/mcu/PromptTemplateEditor'

const target = { workspaceId: 'workspace-original', projectDir: 'C:\\original\\.pi\\prompts',
  globalDir: 'C:\\private\\agent\\prompts', templates: [] }

it('prefills editable conversation text and shows the pinned destination and explicit controls', () => {
  const body = '审查 $1。\n列出结果。'
  const html = renderToStaticMarkup(<PromptTemplateEditor initial={promptTemplateDraft('project', body)} target={target} chooseScope
    onSaved={() => {}} onCancel={() => {}} />)
  expect(html).toContain('<option value="project" selected="">项目</option>')
  expect(html).toContain('<option value="global">全局</option>')
  expect(html).toMatch(/<textarea[^>]+>审查 \$1。\n列出结果。<\/textarea>/u)
  expect(html).toContain(target.projectDir)
  expect(html).toMatch(/<button[^>]+type="submit"[^>]*>保存<\/button>/u)
  expect(html).toMatch(/<button[^>]+type="button"[^>]*>取消<\/button>/u)
})

it('keeps the original project and publishes edited fields for the chosen scope', () => {
  const edited = { ...promptTemplateDraft('project', '旧正文'), name: ' review ', body: '新正文 $1' }
  expect(promptTemplateSaveRequest(target, edited)).toEqual({
    op: 'save', scope: 'project', name: 'review', workspaceId: 'workspace-original', directory: target.projectDir,
    replaceExisting: false, description: '', argumentHint: '', body: '新正文 $1',
  })
  expect(promptTemplateDestination(target, 'global', edited.name).displayPath).toBe('C:\\private\\agent\\prompts\\review.md')
  expect(promptTemplateSaveRequest(target, { ...edited, scope: 'global' })).toMatchObject({ scope: 'global', directory: target.globalDir })
  expect(promptTemplateSaveRequest(target, { ...edited, editing: true, revision: 'opened-revision' }))
    .toMatchObject({ replaceExisting: true, revision: 'opened-revision' })
})

it('only exposes the conversation action when desktop owns a user row with nonempty text and a project root', () => {
  const render = (body: string, workspaceRoot: string | undefined, sessionId = 'w:active') => renderToStaticMarkup(
    <SaveMessagePromptTemplateAction body={body} sessionId={sessionId} workspaceRoot={workspaceRoot} icon={<span>icon</span>} />,
  )
  try {
    expect(render('body', 'C:/workspace')).toBe('')
    vi.stubGlobal('localDshHost', { studioDesktop: true })
    vi.stubGlobal('__DSH_RECORD_CONTENT__', { subscribeContext: () => () => {}, visible: () => false,
      activeContext: (sessionId: string) => sessionId === 'w:active' ? 1 : undefined })
    expect(render(' \n', 'C:/workspace')).toBe('')
    expect(render('body', undefined)).toBe('')
    expect(render('body', 'C:/workspace')).toContain('aria-label="保存为 Prompt 模板"')
    expect(render('body', 'C:/workspace', 'w:preview')).toBe('')
    expect(render('head\n[… omitted …]\nend', 'C:/workspace')).toBe('')
  } finally { vi.unstubAllGlobals() }
})
