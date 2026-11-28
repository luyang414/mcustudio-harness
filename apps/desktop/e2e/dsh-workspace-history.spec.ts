import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { expect, test } from '@playwright/test'
import { _electron as electron } from 'playwright'
import { workspaceIdForRoot } from '@agent-desktop/agent-host/workspace-identity'
import type { LocalDshBridge } from '../renderer/src/adapters/desktop-client/transport'
import { dshSessionId } from '../renderer/src/adapters/desktop-client/session-id'
import { stateRootFor } from './state-root'

const here = dirname(fileURLToPath(import.meta.url))
const repo = resolve(here, '../../..')

test('冷启动与跨工程新建会话保留两边历史、顺序和真实时间，可直接打开非活动工程的历史', async () => {
  const root = mkdtempSync(join(tmpdir(), 'mcu-workspace-history-'))
  const a = join(root, 'mcustudio-harness')
  const b = join(root, 'chip-knowledge-research')
  const profile = join(root, 'profile')
  mkdirSync(a)
  mkdirSync(b)
  const time = Date.now() - 5 * 60_000
  const aId = workspaceIdForRoot(a)
  const bId = workspaceIdForRoot(b)
  function seed(path: string, sessions: { id: string; name: string; text: string }[]) {
    // 新布局直接写 stateRoot；E2E 的 profile 同时是 MCU 数据根。
    const state = stateRootFor(profile, path)
    mkdirSync(join(state, 'agent', 'sessions'), { recursive: true })
    mkdirSync(join(state, 'config'), { recursive: true })
    writeFileSync(join(state, 'config', 'sessions.json'), JSON.stringify(sessions.map(({ id, name }) => ({ id, name }))))
    for (const session of sessions) {
      const file = createHash('sha256').update(session.id).digest('hex').slice(0, 16) + '.jsonl'
      const timestamp = new Date(time).toISOString()
      writeFileSync(join(state, 'agent', 'sessions', file), [
        { type: 'session', version: 3, id: session.id, timestamp, cwd: path },
        { type: 'message', id: `u-${session.id}`, parentId: null, timestamp,
          message: { role: 'user', content: [{ type: 'text', text: session.text }], timestamp: time } },
      ].map(row => JSON.stringify(row)).join('\n') + '\n')
    }
  }
  seed(a, [{ id: 'desktop-session', name: 'A 当前会话', text: 'A private history' },
    { id: 'older', name: 'A 会话 2', text: 'A older history' }])
  seed(b, [{ id: 'desktop-session', name: 'B 当前会话', text: 'B private history' }])
  writeFileSync(join(profile, 'workspaces.json'), JSON.stringify([a, b]))
  const original = readFileSync(join(stateRootFor(profile, a), 'agent', 'sessions', createHash('sha256').update('older').digest('hex').slice(0, 16) + '.jsonl'))
  const inherited = Object.fromEntries(Object.entries(process.env).filter((entry): entry is [string, string] => entry[1] !== undefined && !/^(?:ELECTRON_RUN_AS_NODE|MCU_|MCUSTUDIO_HOME|COMMAND_GO_)/u.test(entry[0])))
  const app = await electron.launch({ args: [`--user-data-dir=${profile}`, join(repo, 'apps', 'desktop'), '--dsh-local-host'], cwd: repo,
    env: { ...inherited, MCU_DESKTOP_E2E: '1', MCUSTUDIO_HOME: profile, MCU_WORKSPACE_ROOT: a, MCU_HOST_ENTRY: join(here, 'host-entry.mjs'), MCU_E2E_SCRIPT: '[]' } })
  const page = await app.firstWindow()
  const view = () => page.evaluate(() => (window as unknown as { localDshHost: LocalDshBridge }).localDshHost.getView())
  const conversation = page.locator('[data-conversation-session]')
  const group = (workspaceId: string) => page.locator(`[data-row-key="workspace:${workspaceId}"]`)
  const row = (workspaceId: string, sessionId: string) => page.locator(`[data-row-key="session:${dshSessionId(workspaceId, sessionId)}"]`)
  async function expand(workspaceId: string) {
    if (await group(workspaceId).getAttribute('aria-expanded') === 'false') await group(workspaceId).click()
  }
  async function checkCatalog() {
    const items = await page.evaluate(async () => {
      const result = await (window as unknown as { __DSH_TRANSPORT__: { rpc: { call(...args: unknown[]): Promise<{ value: { items: { sessionId: string; updatedAt: number }[] } }> } } }).__DSH_TRANSPORT__.rpc.call('/api', 'session/list', {})
      return result.value.items
    })
    for (const [workspaceId, sessionId] of [[aId, 'desktop-session'], [aId, 'older'], [bId, 'desktop-session']]) {
      expect(items.find(row => row.sessionId === dshSessionId(workspaceId!, sessionId!))?.updatedAt).toBe(time)
    }
    expect(await page.locator('[data-row-key^="workspace:"]').evaluateAll(nodes => nodes.map(node => node.getAttribute('data-row-key'))))
      .toEqual([`workspace:${aId}`, `workspace:${bId}`])
    await expect(page.getByText('56年', { exact: true })).toHaveCount(0)
  }
  try {
    await expect.poll(async () => (await view()).snapshot?.session.status).toBe('ready')
    await expand(aId)
    await expand(bId)
    await expect(row(aId, 'older')).toContainText('A 会话 2')
    await expect(row(bId, 'desktop-session')).toContainText('B 当前会话')
    await checkCatalog()
    const olderLog = join(stateRootFor(profile, a), 'agent', 'sessions', createHash('sha256').update('older').digest('hex').slice(0, 16) + '.jsonl')
    expect(readFileSync(olderLog)).toEqual(original)
    await group(bId).hover()
    await group(bId).getByRole('button', { name: /新建会话|New session in/iu }).click()
    await expect.poll(async () => (await view()).snapshot?.coding?.workspaceRoot).toBe(b)
    await expect.poll(async () => (await view()).snapshot?.coding?.workspaceId).toBe(bId)
    await expect(conversation).toHaveAttribute('data-conversation-session', new RegExp(`^${bId}:session-`, 'u'))
    await expect(row(aId, 'older')).toBeVisible()
    await checkCatalog()
    await row(aId, 'older').click()
    await expect.poll(async () => (await view()).snapshot?.coding?.workspaceRoot).toBe(a)
    await expect(conversation.getByText('A older history', { exact: true })).toBeVisible()
    await expect(conversation.getByText('B private history', { exact: true })).toHaveCount(0)
    await checkCatalog()
    await page.reload()
    await expect(conversation.getByText('A older history', { exact: true })).toBeVisible()
    await expand(aId)
    await expand(bId)
    await checkCatalog()
    await row(bId, 'desktop-session').click()
    await expect(conversation.getByText('B private history', { exact: true })).toBeVisible()
    await expect(row(aId, 'older')).toBeVisible()
    await checkCatalog()
    // Explicitly opening a Pi session may append its thinking setting; existing
    // headers and messages must remain intact and no model turn may be replayed.
    const durable = (text: string) => text.trim().split('\n').map(line => JSON.parse(line) as { type: string })
      .filter(row => row.type === 'session' || row.type === 'message')
    expect(durable(readFileSync(olderLog, 'utf8'))).toEqual(durable(original.toString('utf8')))
    await page.screenshot({ path: test.info().outputPath('workspace-history.png'), scale: 'css' })
  } finally {
    await app.close()
    rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  }
})
