import type { ComponentProps, ReactElement } from 'react'
import type { DesktopView } from '@agent-desktop/desktop-protocol'
import { afterEach, expect, it, vi } from 'vitest'
import { KNOWLEDGE_PACKAGES_PANEL, openKnowledgePackages, type KnowledgePackagesPage } from '../src/mcu/KnowledgePackagesPage'
import { registerKnowledgePanel } from '../src/mcu/register-knowledge-panel'

type PanelProps = ComponentProps<typeof KnowledgePackagesPage>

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
  const prepare = vi.fn(() => cancelEntry)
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
    host: { getView: async () => view }, icon: () => null, projectSessionEntry: { prepare }, input: vi.fn(),
  })
  const render = register.mock.calls.find(([entry]) => entry.name === 'main')?.[1] as () => ReactElement<PanelProps>
  return { register, panel: render().props, disposers, selectPanel, notify, pickDirectory,
    openSession, openWorkspace, openTab, create, prepare, cancelEntry }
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
  const receipt = { projectRoot: 'C:/projects/new', buildAfterCreate: true } as Parameters<NonNullable<PanelProps['openProject']>>[0]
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
