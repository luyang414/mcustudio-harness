import { createElement, type ComponentType } from 'react'
import type { DesktopView } from '@mcustudio/desktop-protocol'
import type { ProjectCreationReceipt } from '../../../src/project-creation-ui'
import type { VendorWorkspaceReceipt } from '../../../src/vendor-workspace-contract'
import { dshSessionId } from '../adapters/desktop-client/session-id'
import { KnowledgePackagesPage, KNOWLEDGE_PACKAGES_PANEL, listenForKnowledgePackagesOpen } from './KnowledgePackagesPage'
import type { createProjectSessionEntry } from './project-session-entry'

type ProjectSessionEntry = Parameters<ReturnType<typeof createProjectSessionEntry>['prepare']>[1]

interface KnowledgePanelServices {
  workspaces: { create(input: { path: string }): Promise<{ workspaceId: string; sessionIds: readonly string[] }> }
  layout: { selectPanel(panelId: string): void }
  sidebarRight: { mounted: { getSnapshot(): string | null | undefined }; openTab(id: 'files'): void }
  contextMenus: { notify(message: string): void }
  effect(setup: () => () => void, label: string): void
}

interface KnowledgePanelContext {
  slots: {
    inject(name: 'sidebar.panellist' | 'main', setup: () => unknown): void
    register(entry: { name: 'sidebar.panellist'; id: string; order: number; label: string }, component: ComponentType<{ size: number }>): unknown
    register(entry: { name: 'main'; key: string }, component: ComponentType): unknown
  }
  inject(services: readonly ['workspaces', 'layout', 'sidebarRight', 'contextMenus'], setup: (scope: KnowledgePanelServices) => void): void
  sessions: { list: { getSnapshot(): { byId: Readonly<Record<string, unknown>> } } }
  uiWorkspace: {
    pickDirectory(): Promise<string | null>
    openSession(sessionId: string): void
    openWorkspace(workspaceId: string, beforeOpen: (sessionId: string) => void, options: { agentPreset: 'mcu' | 'knowledge' }): Promise<void>
  }
}

interface KnowledgePanelOptions {
  host: { getView(): Promise<DesktopView> }
  icon: ComponentType<{ size: number }>
  projectSessionEntry: Pick<ReturnType<typeof createProjectSessionEntry>, 'prepare'>
  input(sessionId: string): ReturnType<ProjectSessionEntry['input']>
}

export function registerKnowledgePanel(ctx: KnowledgePanelContext, { host, icon, projectSessionEntry, input }: KnowledgePanelOptions): void {
  const panelId = KNOWLEDGE_PACKAGES_PANEL
  const { slots } = ctx
  slots.inject('sidebar.panellist', () => slots.register({ name: 'sidebar.panellist', id: panelId, order: 29, label: '知识库' },
    ({ size }) => createElement(icon, { size })))
  ctx.inject(['workspaces', 'layout', 'sidebarRight', 'contextMenus'], scope => {
    async function openProject(receipt: ProjectCreationReceipt): Promise<void> {
      const workspace = await scope.workspaces.create({ path: receipt.projectRoot })
      const snapshot = (await host.getView()).snapshot
      const session = snapshot?.session
      const coding = snapshot?.coding
      let cancelEntry: (() => void) | undefined
      const prepare = (sessionId: string) => {
        cancelEntry = projectSessionEntry.prepare(sessionId, {
          buildAfterCreate: receipt.buildAfterCreate === true,
          isCurrent: () => scope.sidebarRight.mounted.getSnapshot() === sessionId,
          openFiles: () => scope.sidebarRight.openTab('files'),
          input: () => input(sessionId),
          modelReady: async () => {
            const view = await host.getView()
            const active = view.snapshot?.coding
            return view.connection === 'connected' && view.snapshot?.session.status === 'ready'
              && active !== undefined && dshSessionId(active.workspaceId, active.sessionId) === sessionId
          },
        })
      }
      try {
        if (session?.status === 'idle' && (session.reason === 'model-not-configured' || session.reason === 'model-credential-missing')
          && coding?.workspaceId === workspace.workspaceId) {
          // The Host has a workspace session to display before the user connects a model.
          const sessionId = dshSessionId(coding.workspaceId, coding.sessionId)
          if (workspace.sessionIds.includes(sessionId)) {
            prepare(sessionId)
            ctx.uiWorkspace.openSession(sessionId)
            return
          }
        }
        await ctx.uiWorkspace.openWorkspace(workspace.workspaceId, prepare, { agentPreset: 'mcu' })
        if (cancelEntry === undefined) throw new Error('工程会话打开已取消，请重试打开。')
      } catch (error) {
        cancelEntry?.()
        throw error
      }
    }

    async function openVendorWorkspace(receipt: VendorWorkspaceReceipt): Promise<void> {
      const workspace = await scope.workspaces.create({ path: receipt.projectRoot })
      let opened = false
      await ctx.uiWorkspace.openWorkspace(workspace.workspaceId, () => { opened = true }, { agentPreset: 'knowledge' })
      if (!opened) throw new Error('厂商会话打开已取消，请重试打开。')
    }

    slots.inject('main', () => slots.register({ name: 'main', key: panelId }, () => createElement(KnowledgePackagesPage, {
      returnToSession: sessionId => {
        if (ctx.sessions.list.getSnapshot().byId[sessionId] === undefined) throw new Error('原会话已不可用，请打开对应工程后继续。')
        ctx.uiWorkspace.openSession(sessionId)
      },
      pickDirectory: () => ctx.uiWorkspace.pickDirectory(),
      onProjectWarning: message => scope.contextMenus.notify(message),
      openProject,
      openVendorWorkspace,
    })))
    scope.effect(() => listenForKnowledgePackagesOpen(() => scope.layout.selectPanel(panelId)), 'MCU knowledge package navigation')
  })
}
