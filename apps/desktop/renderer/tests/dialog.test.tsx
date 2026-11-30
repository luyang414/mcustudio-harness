import { renderToStaticMarkup } from 'react-dom/server'
import { expect, it } from 'vitest'
import { DialogSurface } from '../src/components/dialog/Dialog'

it('确认弹窗渲染标题、说明与取消/确认按钮', () => {
  const html = renderToStaticMarkup(
    <DialogSurface
      kind="confirm"
      options={{ title: '移除会话', message: '移除该会话？', detail: '会话记录会一并删除。' }}
      onConfirm={() => {}}
      onCancel={() => {}}
    />,
  )
  expect(html).toContain('role="dialog"')
  expect(html).toContain('aria-modal="true"')
  expect(html).toContain('移除会话')
  expect(html).toContain('移除该会话？')
  expect(html).toContain('会话记录会一并删除。')
  expect(html).toContain('取消')
  expect(html).toContain('确定')
})

it('输入框弹窗带默认值，危险弹窗使用危险确认文案', () => {
  const prompt = renderToStaticMarkup(
    <DialogSurface
      kind="prompt"
      options={{ title: '重命名会话', message: '会话名称' }}
      value="旧名称"
      onValueChange={() => {}}
      onConfirm={() => {}}
      onCancel={() => {}}
    />,
  )
  expect(prompt).toContain('<input')
  expect(prompt).toContain('value="旧名称"')

  const danger = renderToStaticMarkup(
    <DialogSurface
      kind="confirm"
      options={{ title: '移除会话', message: '移除该会话？', tone: 'danger', confirmText: '移除' }}
      onConfirm={() => {}}
      onCancel={() => {}}
    />,
  )
  expect(danger).toContain('危险操作')
  expect(danger).toContain('>移除</button>')
})

it('提示弹窗只有确认按钮', () => {
  const html = renderToStaticMarkup(
    <DialogSurface
      kind="alert"
      options={{ title: '系统提示', message: '操作已完成', confirmText: '知道了' }}
      onConfirm={() => {}}
      onCancel={() => {}}
    />,
  )
  expect(html).toContain('知道了')
  expect(html).not.toContain('取消')
})
