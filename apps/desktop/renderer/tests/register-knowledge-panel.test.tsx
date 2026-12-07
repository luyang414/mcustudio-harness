import type { ComponentProps, ReactElement } from 'react'
import type { DesktopView } from '@mcustudio/desktop-protocol'
import { afterEach, expect, it, vi } from 'vitest'
import { KNOWLEDGE_PACKAGES_PANEL, openKnowledgePackages, type KnowledgePackagesPage } from '../src/mcu/KnowledgePackagesPage'
import { createProjectSessionEntry } from '../src/mcu/project-session-entry'
import { registerKnowledgePanel } from '../src/mcu/register-knowledge-panel'

type PanelProps = ComponentProps<typeof KnowledgePackagesPage>
const receipt: Parameters<NonNullable<PanelProps['openProject']>>[0] = {
  projectRoot: 'C:/projects/new',
  template: { templateId: 'puya', version: '0.1.0', contentFingerprint: 'sha256:template', skillName: 'mcu-project-puya' },
  knowledge: { skillId: 'puya.py32f072e', version: '0.1.0', contentFingerprint: 'sha256:knowledge', title: 'Puya', distribution: 'distributable' },
  sdk: { version: '1.1.2', root: 'C:/sdk' },
  part: 'PY32F072R1BT7-E', package: 'LQFP64', library: 'HAL', toolchain: 'MDK-ARM',
  planHash: `sha256:${'a'.repeat(64)}`, files: ['Core/main.c'], warnings: [], createdAt: '2026-12-01T00:00:00.000Z',
  buildAfterCreate: true,
}

afterEach(() => vi.unstubAllGlobals())

function installPanel(view: DesktopView) {
  vi.stubGlobal('window', new EventTarget())
  const register = vi.fn()
  const disposers: (() => void)[] = []
  const selectPanel = vi.fn()
  const notify = vi.fn()
  const pickDirectory = vi.fn(async () => 'C:/projects')
  const openSession = vi.fn()
  const openWorkspace = vi.fn(async (_workspaceId: string, prepare: (sessionId: string) => void) => { prepare('ws:new') })
  const openTab = vi.fn()
  const create = vi.fn(async () => ({ workspaceId: 'ws', sessionIds: ['ws:new'] }))
  const cancelEntry = vi.fn()
  const projectSessionEntry = createProjectSessionEntry()
  const prepare = vi.fn((...args: Parameters<typeof projectSessionEntry.prepare>) => {
    const cancel = projectSessionEntry.prepare(...args)
    return () => { cancelEntry(); cancel() }
  })
  const composer = { requestDraftInitialization: vi.fn(() => 'applied' as const), submit: vi.fn() }
  const input = vi.fn(() => composer)
  registerKnowledgePanel({
    slots: { inject: (_name, setup) => { setup() }, register },
    inject: (_names, setup) => setup({
      workspaces: { create }, layout: { selectPanel }, contextMenus: { notify },
      sidebarRight: { mounted: { getSnapshot: () => 'ws:new' }, openTab },
      effect: effect => { disposers.push(effect()) },
    }),
    sessions: { list: { getSnapshot: () => ({ byId: { 'ws:original': {} } }) } },
    uiWorkspace: { pickDirectory, openSession, openWorkspace },
  }, {
    host: { getView: async () => view }, icon: () => null, projectSessionEntry: { prepare }, input,
  })
  const render = register.mock.calls.find(([entry]) => entry.name === 'main')?.[1] as () => ReactElement<PanelProps>
  return { register, panel: render().props, disposers, selectPanel, notify, pickDirectory,
    openSession, openWorkspace, openTab, create, prepare, cancelEntry, projectSessionEntry, composer, input }
}

it('registers one sidebar item and main panel, and disposes knowledge navigation with its scope', async () => {
  const { register, panel, disposers, selectPanel, openSession, notify } = installPanel({ viewRevision: 1, connection: 'connected' })
  expect(register.mock.calls.map(([entry]) => entry)).toEqual([
    { name: 'sidebar.panellist', id: KNOWLEDGE_PACKAGES_PANEL, order: 29, label: '知识库' },
    { name: 'main', key: KNOWLEDGE_PACKAGES_PANEL },
  ])
  openKnowledgePackages({ part: 'PY32F072', sessionId: 'ws:original' })
  expect(selectPanel).toHaveBeenCalledExactlyOnceWith(KNOWLEDGE_PACKAGES_PANEL)
  disposers.forEach(dispose => dispose())
  openKnowledgePackages()
  expect(selectPanel).toHaveBeenCalledOnce()

  panel.returnToSession('ws:original')
  expect(openSession).toHaveBeenCalledExactlyOnceWith('ws:original')
  expect(() => panel.returnToSession('ws:gone')).toThrow('原会话已不可用')
  expect(await panel.pickDirectory?.()).toBe('C:/projects')
  panel.onProjectWarning?.('工程提示')
  expect(notify).toHaveBeenCalledExactlyOnceWith('工程提示')
})

it('uses the same project-session preparation and cancels it after an open failure', async () => {
  const { panel, disposers, create, openWorkspace, prepare, cancelEntry } =
    installPanel({ viewRevision: 1, connection: 'connected' })
  try {
    openWorkspace.mockImplementationOnce(async (_workspaceId, prepareSession) => {
      prepareSession('ws:new')
      throw new Error('switch failed')
    })
    await expect(panel.openProject?.(receipt)).rejects.toThrow('switch failed')
    expect(create).toHaveBeenCalledExactlyOnceWith({ path: 'C:/projects/new' })
    expect(openWorkspace).toHaveBeenCalledExactlyOnceWith('ws', expect.any(Function), { agentPreset: 'mcu' })
    expect(prepare).toHaveBeenCalledExactlyOnceWith('ws:new', expect.objectContaining({ buildAfterCreate: true }))
    expect(cancelEntry).toHaveBeenCalledOnce()
  } finally {
    disposers.forEach(dispose => dispose())
  }
})

it('reopens a created vendor workspace with the explicit knowledge preset and no MCU startup task', async () => {
  const { panel, disposers, create, openWorkspace, prepare, openSession } = installPanel({ viewRevision: 1, connection: 'connected' })
  const vendorReceipt = { projectRoot: 'C:/projects/brand', source: { version: '0.1.0', sourceRevision: 'revision', manifestSha256: 'digest' },
    git: { status: 'initialized' as const } }
  try {
    openWorkspace.mockImplementationOnce(async () => {})
    await expect(panel.openVendorWorkspace!(vendorReceipt)).rejects.toThrow('厂商会话打开已取消')
    await panel.openVendorWorkspace!(vendorReceipt)
    expect(create.mock.calls).toEqual([[{ path: vendorReceipt.projectRoot }], [{ path: vendorReceipt.projectRoot }]])
    expect(openWorkspace).toHaveBeenLastCalledWith('ws', expect.any(Function), { agentPreset: 'knowledge' })
    expect(prepare).not.toHaveBeenCalled()
    expect(openSession).not.toHaveBeenCalled()
  } finally { disposers.forEach(dispose => dispose()) }
})

it('keeps the prepared entry after a successful project open and consumes it once in the new session', async () => {
  const view: DesktopView = {
    viewRevision: 1, connection: 'connected', snapshot: {
      connected: true, session: { mode: 'coding', status: 'ready' }, runState: 'idle',
      enforcement: { mode: 'read-only', level: 'denied', reasons: [] },
      transcript: [], pending: [], changedFiles: [], mcp: [], recovery: { orphanRuns: [], unknownExecutions: [] },
      coding: { workspaceId: 'ws', workspaceRoot: receipt.projectRoot, sessionId: 'new', permissionMode: 'read-only', toolCalls: [], messages: [] },
    },
  }
  const { panel, disposers, create, openWorkspace, openTab, prepare, cancelEntry, projectSessionEntry, composer, input } = installPanel(view)
  try {
    await panel.openProject!(receipt)
    expect(create).toHaveBeenCalledExactlyOnceWith({ path: receipt.projectRoot })
    expect(openWorkspace).toHaveBeenCalledExactlyOnceWith('ws', expect.any(Function), { agentPreset: 'mcu' })
    expect(prepare).toHaveBeenCalledExactlyOnceWith('ws:new', expect.objectContaining({ buildAfterCreate: true }))
    expect(cancelEntry).not.toHaveBeenCalled()

    await projectSessionEntry.enter('ws:original')
    expect(openTab).not.toHaveBeenCalled()
    await projectSessionEntry.enter('ws:new')
    await projectSessionEntry.enter('ws:new')
    expect(openTab).toHaveBeenCalledExactlyOnceWith('files')
    expect(input).toHaveBeenCalledExactlyOnceWith('ws:new')
    expect(composer.requestDraftInitialization).toHaveBeenCalledExactlyOnceWith({ prompt: expect.any(String), whenDraftExists: 'keep' })
    expect(composer.submit).toHaveBeenCalledExactlyOnceWith('queue')
  } finally {
    disposers.forEach(dispose => dispose())
  }
})
