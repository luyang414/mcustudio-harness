import { expect, it } from 'vitest'
import { captionLabels, WINDOWS_TITLEBAR_HEIGHT, WINDOWS_MENU_CHANNEL, WINDOWS_APPEARANCE_CHANNEL } from '../src/windows-layout.js'

it('Windows caption geometry and channel names are stable', () => {
  expect(WINDOWS_TITLEBAR_HEIGHT).toBe(40)
  expect(WINDOWS_MENU_CHANNEL).toBe('mcu-desktop:windows-menu')
  expect(WINDOWS_APPEARANCE_CHANNEL).toBe('mcu-desktop:windows-appearance')
})

it('caption copy follows Chinese and falls back to English', () => {
  expect(captionLabels('zh-CN')).toMatchObject({ application: '应用', edit: '编辑', exit: '退出', selectAll: '全选' })
  expect(captionLabels('en-US')).toMatchObject({ application: 'Application', edit: 'Edit', exit: 'Exit', selectAll: 'Select All' })
  expect(captionLabels(undefined)).toMatchObject({ application: 'Application', edit: 'Edit' })
})
