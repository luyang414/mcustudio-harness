import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { expect, test } from '@playwright/test'
import { _electron as electron } from 'playwright'
import type { LocalDshBridge } from '../renderer/src/adapters/desktop-client/transport'
import { dshSessionId } from '../renderer/src/adapters/desktop-client/session-id'
import { stateRootFor } from './state-root'

const here = join(fileURLToPath(new URL('.', import.meta.url)))
const repo = join(here, '../../..')

test('DSH exposes workspace rename and delete for active and inactive workspaces while preserving sessions', async () => {
  const root = mkdtempSync(join(tmpdir(), 'mcu-workspace-actions-'))
  const first = join(root, 'active-workspace')
  const second = join(root, 'other-workspace')
  const profile = join(root, 'profile')
  mkdirSync(first)
  mkdirSync(second)
  mkdirSync(profile)
  const sessionAt = Date.now() - 60_000
  const seed = (path: string, id: string, name: string, text: string) => {
    const state = stateRootFor(profile, path)
    mkdirSync(join(state, 'agent', 'sessions'), { recursive: true })
    mkdirSync(join(state, 'config'), { recursive: true })
    writeFileSync(join(state, 'config', 'sessions.json'), JSON.stringify([{ id, name }]), 'utf8')
    const file = join(state, 'agent', 'sessions', `${createHash('sha256').update(id).digest('hex').slice(0, 16)}.jsonl`)
    const timestamp = new Date(sessionAt).toISOString()
    writeFileSync(file, [
      { type: 'session', version: 3, id, timestamp, cwd: path },
      { type: 'message', id: `u-${id}`, parentId: null, timestamp,
        message: { role: 'user', content: [{ type: 'text', text }], timestamp: sessionAt } },
    ].map(row => JSON.stringify(row)).join('\n') + '\n', 'utf8')
  }
  seed(first, 'active-session', 'Active session', 'Active workspace history')
  seed(second, 'desktop-session', 'Other session', 'Other workspace history')
  writeFileSync(join(profile, 'workspaces.json'), JSON.stringify([
    { path: first, title: 'Active workspace' },
    { path: second, title: 'Other workspace' },
  ]), 'utf8')
  const inherited = Object.fromEntries(Object.entries(process.env)
    .filter((entry): entry is [string, string] => entry[1] !== undefined && !/^(?:ELECTRON_RUN_AS_NODE|MCU_|MCUSTUDIO_HOME|COMMAND_GO_)/u.test(entry[0])))
  const app = await electron.launch({ args: [`--user-data-dir=${profile}`, join(repo, 'apps', 'desktop'), '--dsh-local-host'], cwd: repo,
    env: { ...inherited, MCU_DESKTOP_E2E: '1', MCU_WORKSPACE_ROOT: first, MCU_HOST_ENTRY: join(here, 'host-entry.mjs'), MCU_E2E_SCRIPT: '[]' } })
  try {
    const page = await app.firstWindow()
    const view = () => page.evaluate(() => (window as unknown as { localDshHost: LocalDshBridge }).localDshHost.getView())
    await expect.poll(async () => (await view()).snapshot?.session.status).toBe('ready')
    const workspace = (id: string) => page.locator(`[data-row-key="workspace:${id}"]`)
    const listed = await page.evaluate(async () => {
      const host = (window as unknown as { localDshHost: LocalDshBridge }).localDshHost
      const view = await host.getView()
      return (await host.listWorkspaces!()).map(item => ({ ...item, sessions: undefined }))
        .map(item => ({ ...item, active: item.workspaceId === view.snapshot?.coding?.workspaceId }))
    })
    const active = listed.find(item => item.active)!
    const inactive = listed.find(item => !item.active)!
    const openMenu = async (id: string) => {
      const row = workspace(id)
      await row.hover()
      await row.getByRole('button', { name: /工作区.*操作|Workspace actions/iu }).click()
    }

    // 活动工作区与其它工作区一样拥有完整的三个动作。
    await openMenu(active.workspaceId)
    await expect(page.getByRole('menuitem', { name: /重命名|Rename/iu })).toHaveCount(1)
    await expect(page.getByRole('menuitem', { name: /删除工作区|Delete workspace/iu })).toHaveCount(1)
    await expect(page.getByRole('menuitem', { name: /在文件夹|Show in folder/iu })).toHaveCount(1)
    await page.keyboard.press('Escape')

    await openMenu(inactive.workspaceId)
    await page.getByRole('menuitem', { name: /重命名|Rename/iu }).click()
    const renameDialog = page.getByRole('dialog')
    await renameDialog.getByRole('textbox').fill('Renamed MCU workspace')
    await renameDialog.getByRole('button', { name: /重命名|Rename/iu }).click()
    await expect(workspace(inactive.workspaceId)).toContainText('Renamed MCU workspace')
    expect(JSON.parse(readFileSync(join(profile, 'workspaces.json'), 'utf8')))
      .toContainEqual(expect.objectContaining({ path: inactive.path, title: 'Renamed MCU workspace' }))

    await openMenu(inactive.workspaceId)
    await page.getByRole('menuitem', { name: /删除工作区|Delete workspace/iu }).click()
    const deleteDialog = page.getByRole('dialog')
    await expect(deleteDialog).toContainText(/文件夹与会话记录会保留|folder and session logs will be kept/iu)
    await deleteDialog.getByRole('button', { name: /删除工作区|Delete workspace/iu }).click()
    await expect(workspace(inactive.workspaceId)).toHaveCount(0)
    expect(existsSync(inactive.path)).toBe(true)

    await openMenu(active.workspaceId)
    await page.getByRole('menuitem', { name: /删除工作区|Delete workspace/iu }).click()
    const activeDeleteDialog = page.getByRole('dialog')
    await expect(activeDeleteDialog).toContainText(/文件夹与会话记录会保留|folder and session logs will be kept/iu)
    await activeDeleteDialog.getByRole('button', { name: /删除工作区|Delete workspace/iu }).click()
    await expect(workspace(active.workspaceId)).toHaveCount(0)
    expect(existsSync(active.path)).toBe(true)

    await page.reload()
    await expect.poll(async () => (await view()).snapshot?.coding?.workspaceRoot).toBe(first)
    await expect(workspace(active.workspaceId)).toHaveCount(0)
    await expect(workspace(inactive.workspaceId)).toHaveCount(0)
    expect(await page.evaluate(async (workspaceIds) => {
      const host = (window as unknown as { localDshHost: LocalDshBridge }).localDshHost
      const rows = await host.listWorkspaces!()
      return workspaceIds.every(workspaceId => rows.some(item => item.workspaceId === workspaceId && item.detached === true))
    }, [active.workspaceId, inactive.workspaceId])).toBe(true)

    const ungrouped = page.locator('[data-row-key="workspace:"]')
    await expect(ungrouped).toBeVisible()
    await expect(ungrouped).toContainText(/未分组|Ungrouped/iu)
    expect(await page.evaluate(async () => {
      const transport = (window as unknown as { __DSH_TRANSPORT__?: { rpc: {
        call(...args: unknown[]): Promise<{ ok: boolean; value?: { items: { sessionId: string }[] } }>
      } } }).__DSH_TRANSPORT__
      if (transport === undefined) return []
      const result = await transport.rpc.call('/api', 'session/list', {})
      return result.value?.items.map(item => item.sessionId) ?? []
    })).toEqual(expect.arrayContaining([
      dshSessionId(active.workspaceId, 'active-session'),
      dshSessionId(inactive.workspaceId, 'desktop-session'),
    ]))
  } finally {
    await app.close()
    rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  }
})
