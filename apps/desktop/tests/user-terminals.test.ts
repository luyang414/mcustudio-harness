import { expect, it } from 'vitest'
import { UserTerminals } from '../src/user-terminals.js'

it('终端环境读取偏好回滚，并按 Windows 偏好排列 shell', async () => {
  const terminals = new UserTerminals(() => ({ developerToolsEnabled: true, uiTerminal: { shell: 'pwsh', scrollbackLines: 4000 } }))
  const environment = await terminals.invoke(process.cwd(), 'session-a', { kind: 'environment', sessionId: 'session-a' }) as { scrollback: number }
  expect(environment.scrollback).toBe(4000)
  const shells = await terminals.invoke(process.cwd(), 'session-a', { kind: 'shells', sessionId: 'session-a' }) as { name: string }[]
  if (process.platform === 'win32') expect(shells[0]?.name).toBe('pwsh')
  else expect(shells.length).toBeGreaterThan(0)
  terminals.dispose()
})
