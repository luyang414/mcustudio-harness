import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { expect, it } from 'vitest'

const root = resolve('vendor/dsh-frontend')
const readSource = (file: string): string => readFileSync(resolve(root, 'source', file), 'utf8').replaceAll('\r\n', '\n')

it('只读预览历史使用时钟图标，删除会话复用垃圾桶图标', () => {
  const index = readSource('packages/client/ui-workspace/src/client/index.ts')
  const menus = readSource('packages/client/ui-workspace/src/client/session-actions/context-menus.tsx')
  expect(index).toContain('IconClockOutlineRegular, IconEditOutlineRegular,')
  expect(index).toContain("'workspace.history': IconClockOutlineRegular,")
  expect(menus).toContain("id: 'history', label: t('menu.previewHistory'), icon: { key: 'workspace.history' },")
  const deleteAction = readFileSync(resolve('apps/desktop/renderer/src/mcu/SessionDeleteAction.tsx'), 'utf8')
  expect(deleteAction).toContain('<svg width="14" height="14" aria-hidden="true"><use href="#dsw-icon-trash-outline-regular" /></svg>')
})
