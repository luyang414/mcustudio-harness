import { expect, it } from 'vitest'
import { settingsNavGroups } from '../../../../vendor/dsh-frontend/source/packages/client/ui-settings-general/src/client/settings-nav.ts'

it('groups the McuStudio settings sections in ThinkRail order and keeps ledger order', () => {
  const rows = [
    { id: 'general', order: 0 },
    { id: 'providers', order: 20 },
    { id: 'mcu-models', order: 30 },
    { id: 'shell', order: 40 },
    { id: 'mcu-chat', order: 40 },
    { id: 'mcu-terminal', order: 50 },
    { id: 'mcu-environment', order: 60 },
    { id: 'mcu-data', order: 100 },
  ]

  const groups = settingsNavGroups(rows)

  expect(groups.map(group => group.id)).toEqual(['agent', 'interface', 'system'])
  expect(groups.map(group => group.labelKey)).toEqual([
    'navGroup.agent', 'navGroup.interface', 'navGroup.system',
  ])
  expect(groups[0]?.rows.map(row => row.id)).toEqual(['providers', 'mcu-models'])
  expect(groups[1]?.rows.map(row => row.id)).toEqual(['general', 'shell', 'mcu-chat', 'mcu-terminal'])
  expect(groups[2]?.rows.map(row => row.id)).toEqual(['mcu-environment', 'mcu-data'])
})

it('keeps unknown sections visible in a trailing other group', () => {
  const groups = settingsNavGroups([
    { id: 'general', order: 0 },
    { id: 'future-section', order: 999 },
  ])

  expect(groups.map(group => group.id)).toEqual(['interface', 'other'])
  expect(groups[1]?.labelKey).toBe('navGroup.other')
  expect(groups[1]?.rows.map(row => row.id)).toEqual(['future-section'])
})
