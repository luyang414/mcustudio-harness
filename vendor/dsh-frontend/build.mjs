import { createHash } from 'node:crypto'
import { copyFileSync, existsSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { isBuiltin } from 'node:module'
import { isAbsolute, join, relative, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { Rolldown } from 'tsdown'
import { build } from 'vite'
import { build as bundleBrowser } from 'esbuild'
import { prepareLocalReferenceAssets, fixtureBundle, removeUpstreamIcons, replaceOnce, selectModules, shellRegistration } from '../../scripts/dsh-reference-preview.mjs'
import { katexWoff2Fonts } from './source/apps/web/katex-fonts.ts'
import { PLATFORM_MODULES } from './source/packages/client/web/src/platform.ts'
import { isProductLocale, productLocale } from './branding.mjs'
import { localStatsSource } from './stats.mjs'
import { localRetrySource, localRetryDefinitionSource } from './retry.mjs'
import { localRecordContentChatSource, localRecordContentTrajectorySource } from './record-content.mjs'
import { localHistoryScrollSource } from './history-scroll.mjs'
import { alignStandardPresetGuide } from './agent-preset-guide.mjs'

const root = import.meta.dirname
const source = join(root, 'source')
const output = resolve(root, '../../.dsh-reference/local-dist')
const json = path => JSON.parse(readFileSync(path, 'utf8'))
const manifest = json(join(root, 'manifest.json'))
const aliases = Object.fromEntries(Object.entries(manifest.aliases).map(([name, path]) => [name, join(source, path)]))
const modules = selectModules(manifest)
const sourcePaths = new Set(manifest.files.map(({ path }) => path))
const normalize = path => path.replaceAll('\\', '/')
const liveCommandHook = resolve(root, '../../apps/desktop/renderer/src/adapters/desktop-client/use-live-command-output.ts')
const liveContextHook = resolve(root, '../../apps/desktop/renderer/src/adapters/desktop-client/live-context-pressure.ts')
const liveSubagentHook = resolve(root, '../../apps/desktop/renderer/src/adapters/desktop-client/use-live-subagent-status.ts')
const liveSubagentSource = resolve(root, '../../apps/desktop/renderer/src/adapters/desktop-client/live-subagent-status.ts')
const projectView = resolve(root, '../../apps/desktop/renderer/src/mcu/ProjectWorkspaceView.tsx')
const sessionBoardImport = resolve(root, '../../apps/desktop/renderer/src/mcu/SessionBoardImport.tsx')
const sessionKnowledgeEvidence = resolve(root, '../../apps/desktop/renderer/src/mcu/SessionKnowledgeEvidence.tsx')
const hardwareView = resolve(root, '../../apps/desktop/renderer/src/mcu/HardwareView.tsx')
const knowledgePackages = resolve(root, '../../apps/desktop/renderer/src/mcu/KnowledgePackagesPage.tsx')
const projectCreationDialog = resolve(root, '../../apps/desktop/renderer/src/mcu/ProjectCreationDialog.tsx')
const projectCreationDialogCss = resolve(root, '../../apps/desktop/renderer/src/mcu/ProjectCreationDialog.module.css')
const projectSessionEntry = resolve(root, '../../apps/desktop/renderer/src/mcu/project-session-entry.ts')
const sessionIdSource = resolve(root, '../../apps/desktop/renderer/src/adapters/desktop-client/session-id.ts')
const accountSettings = resolve(root, '../../apps/desktop/renderer/src/account/AccountSettings.tsx')
const fontFamilyPicker = resolve(root, '../../apps/desktop/renderer/src/ui/FontFamilyPicker.tsx')
const changesReviewPage = resolve(root, '../../apps/desktop/renderer/src/mcu/ChangesReviewPage.tsx')
const changesReviewAction = resolve(root, '../../apps/desktop/renderer/src/mcu/ChangesReviewAction.tsx')
const localGitChangesPanel = resolve(root, '../../apps/desktop/renderer/src/mcu/GitChangesPanel.tsx')
const localGitChangesSource = resolve(root, '../../apps/desktop/renderer/src/mcu/git-changes.ts')
const firstPartyInputs = new Set([liveCommandHook, liveContextHook, liveSubagentHook, liveSubagentSource,
  projectView, sessionBoardImport,
  resolve(root, '../../apps/desktop/renderer/src/adapters/desktop-client/binding.ts'),
  resolve(root, '../../apps/desktop/renderer/src/mcu/BoardImportDialog.tsx'),
  resolve(root, '../../apps/desktop/renderer/src/mcu/project-store.ts'),
  resolve(root, '../../apps/desktop/renderer/src/mcu/hardware-project-store.ts'),
  hardwareView,
  resolve(root, '../../apps/desktop/renderer/src/mcu/HardwarePage.tsx'),
  resolve(root, '../../apps/desktop/renderer/src/mcu/HardwarePage.module.css'),
  resolve(root, '../../apps/desktop/renderer/src/mcu/HardwareStateView.tsx'),
  resolve(root, '../../apps/desktop/renderer/src/mcu/HardwareStateView.module.css'),
  resolve(root, '../../apps/desktop/renderer/src/mcu/PeripheralView.tsx'),
  resolve(root, '../../apps/desktop/renderer/src/mcu/PeripheralView.module.css'),
  resolve(root, '../../apps/desktop/renderer/src/mcu/ClockView.tsx'),
  resolve(root, '../../apps/desktop/renderer/src/mcu/ClockView.module.css'),
  resolve(root, '../../apps/desktop/renderer/src/mcu/model/hardware-page-model.ts'),
  resolve(root, '../../apps/desktop/renderer/src/mcu/model/hardware-view-adapter.ts'),
  accountSettings,
  resolve(root, '../../apps/desktop/renderer/src/account/AccountView.tsx'),
  resolve(root, '../../apps/desktop/renderer/src/account/AccountView.module.css'),
  resolve(root, '../../apps/desktop/renderer/src/ui/index.ts'),
  resolve(root, '../../apps/desktop/renderer/src/ui/cx.ts'),
  resolve(root, '../../apps/desktop/renderer/src/ui/Button.tsx'),
  resolve(root, '../../apps/desktop/renderer/src/ui/IconButton.tsx'),
  resolve(root, '../../apps/desktop/renderer/src/ui/Badge.tsx'),
  resolve(root, '../../apps/desktop/renderer/src/ui/TabBar.tsx'),
  resolve(root, '../../apps/desktop/renderer/src/ui/Field.tsx'),
  resolve(root, '../../apps/desktop/renderer/src/ui/StatusPage.tsx'),
  resolve(root, '../../apps/desktop/renderer/src/ui/Disclosure.tsx'),
  resolve(root, '../../apps/desktop/renderer/src/ui/primitives.module.css'),
  resolve(root, '../../apps/desktop/renderer/src/ui/FontFamilyPicker.tsx'),
  resolve(root, '../../apps/desktop/renderer/src/ui/FontFamilyPicker.module.css'),
  resolve(root, '../../apps/desktop/src/account-contract.ts'),
  resolve(root, '../../apps/desktop/renderer/src/mcu/ProjectWorkspaceView.module.css'),
  resolve(root, '../../apps/desktop/renderer/src/styles/mcu-theme.css'),
  resolve(root, '../../apps/desktop/renderer/src/mcu/HardwareView.module.css'),
  resolve(root, '../../apps/desktop/renderer/src/mcu/WorkspacePanels.module.css'),
  resolve(root, '../../apps/desktop/renderer/src/mcu/KnowledgeInstallDialog.tsx'),
  resolve(root, '../../apps/desktop/renderer/src/mcu/KnowledgeEvidenceView.tsx'),
  sessionKnowledgeEvidence,
  knowledgePackages,
  projectCreationDialog,
  projectCreationDialogCss,
  changesReviewPage,
  changesReviewAction,
  resolve(root, '../../apps/desktop/renderer/src/mcu/ChangesReviewPage.module.css'),
  localGitChangesPanel,
  localGitChangesSource,
  resolve(root, '../../apps/desktop/renderer/src/mcu/GitChangesPanel.module.css'),
  projectSessionEntry,
  sessionIdSource,
  resolve(root, '../../apps/desktop/renderer/src/mcu/KnowledgePackagesPage.module.css'),
  resolve(root, '../../apps/desktop/src/project-details.ts'),
  resolve(root, '../../apps/desktop/src/knowledge-skills-contract.ts'),
  resolve(root, '../../apps/desktop/src/project-creation-ui.ts'),
  resolve(root, '../../apps/desktop/src/hardware-views-contract.ts'),
  resolve(root, '../../apps/desktop/renderer/src/adapters/desktop-client/session-id.ts')].map(normalize))
const firstPartySourceRoots = [normalize(resolve(root, '../../packages/desktop-protocol/src'))]
const nodeSeams = new Set(['node:fs', 'node:fs/promises', 'node:path', 'node:url', 'node:module'])
const defines = {
  'process.versions.node': '"0.0.0"', 'process.execArgv': '[]', 'process.env.CORDIS_SHARED': 'undefined',
  'process.env.DSH_CLIENT_TITLE': '"McuStudio Harness"',
  'process.env.DSH_CLIENT_COMMIT_HASH': JSON.stringify(manifest.commit.slice(0, 7)),
}

function browserInputs({ shell = false } = {}) {
  return {
    name: 'local-dsh-browser-inputs',
    resolveId(id, importer) {
      if (id === '@agent-desktop/desktop-protocol') return resolve(root, '../../packages/desktop-protocol/src/index.ts')
      if (id.startsWith('@deepseek-ai/')) {
        if (!Object.hasOwn(aliases, id)) throw new Error(`No local browser source for ${id} (${importer})`)
        return aliases[id]
      }
      if (!isBuiltin(id)) return null
      if (shell && nodeSeams.has(id) && normalize(importer ?? '').includes('/source/vendor/loader/src/')) return `\0dsh-browser-stub:${id}`
      throw new Error(`Node module ${id} is not available to DSH browser code (${importer})`)
    },
    load(id) {
      if (id.startsWith('\0dsh-browser-stub:')) {
        if (id.endsWith(':module')) return 'export function createRequire() { throw new Error("Browser has no Node loader") }'
        return 'export default new Proxy({}, { get() { throw new Error("Browser has no Node loader") } })'
      }
      const file = normalize(relative(source, id))
      if (file === 'vendor/loader/src/config/utils.ts') {
        // The product graph contains data only; keep executable config out of the shell.
        const text = readFileSync(id, 'utf8').replaceAll('\r\n', '\n')
        return replaceOnce(text, "new Function('ctx', 'expr', `\n  with (ctx) {\n    return eval(expr)\n  }\n`) as ((ctx: object, expr: string) => any)",
          '(() => { throw new Error("Config expressions are disabled") }) as ((ctx: object, expr: string) => never)')
      }
      if (file === 'packages/client/ui-workspace/src/client/navigation.ts') {
        // Regular new-session requests must reach the Host entry; only an explicit
        // restore request may name a saved blank.
        return replaceOnce(readFileSync(id, 'utf8').replaceAll('\r\n', '\n'), `  /** Name the first reusable member blank; a requested preset also skips blanks listing another preset. */
  private createInWorkspace(workspace: WorkspaceView, options: Pick<StartSessionOptions, 'agentPreset'>): Promise<SessionId> {
    const archived = this.workspaces.list.getSnapshot().archivedSessionIds
    const sessions = this.sessions.list.getSnapshot()
    const blank = sessions.ids.find((id) => {
      const summary = sessions.byId[id]
      const listed = summary?.projectionValues?.agentPreset
      return summary !== undefined && summary.blank && summary.cwd === workspace.path
        && workspace.sessionIds.includes(id) && !archived.includes(id)
        && (options.agentPreset === undefined || typeof listed !== 'string' || listed === options.agentPreset)
    })
    return this.createNamed({
      workspaceId: workspace.workspaceId,
      ...(blank === undefined ? {} : { sessionId: blank }),
      ...(options.agentPreset === undefined ? {} : { agentPreset: options.agentPreset }),
    })
  }`, `  /** Regular new sessions go through the Host entry; only restore requests name a saved blank. */
  private createInWorkspace(workspace: WorkspaceView, options: Pick<StartSessionOptions, 'agentPreset'>): Promise<SessionId> {
    return this.createNamed({
      workspaceId: workspace.workspaceId,
      ...(options.agentPreset === undefined ? {} : { agentPreset: options.agentPreset }),
    })
  }`)
      }
      if (file === 'packages/client/ui-settings-general/src/client/index.ts') {
        let text = readFileSync(id, 'utf8')
        text = replaceOnce(text, "import { McuNotificationsSettings } from './McuNotificationsSettings.tsx'",
          `import { McuNotificationsSettings } from './McuNotificationsSettings.tsx'\nimport { AccountSettings } from ${JSON.stringify(normalize(accountSettings))}`)
        return replaceOnce(text, "    { id: 'mcu-data', order: 100, label: '数据与存储', component: McuDataSettings },",
          `    { id: 'mcu-data', order: 100, label: '数据与存储', component: McuDataSettings },
    { id: 'mcu-account', order: 110, label: '账号', component: AccountSettings },`)
      }
      if (file === 'packages/client/ui-settings-shell/src/client/index.ts') return shellRegistration(readFileSync(id, 'utf8'))
      if (file === 'packages/client/ui-conversation/src/client/skeleton/ConversationHeader.tsx') {
        return replaceOnce(readFileSync(id, 'utf8'), '{ hideChrome: blank }',
          '{ hideChrome: blank && !globalThis.localDshHost?.studioDesktop }')
      }
      if (file === 'packages/client/ui-conversation/src/client/skeleton/EmptyHero.tsx') {
        return replaceOnce(readFileSync(id, 'utf8'), '<div className={css.headline}>',
          `<div className={css.headline} {...('localDshHost' in globalThis ? { 'data-local-hero-placeholder': '', 'aria-hidden': true, style: { visibility: 'hidden', pointerEvents: 'none' } } : {})}>`)
      }
      if (file === 'packages/client/ui-conversation/src/client/apply.ts') {
        let text = replaceOnce(readFileSync(id, 'utf8'), "if (!ctx.configForms.developerTools.enabled.getSnapshot() && entry.options.id === TRAJECTORY_VIEW_ID) continue",
          "if (!('localDshHost' in globalThis) && !ctx.configForms.developerTools.enabled.getSnapshot() && entry.options.id === TRAJECTORY_VIEW_ID) continue")
        text = replaceOnce(text, '  const viewTabs =', `  if (globalThis.localDshHost?.studioDesktop) {
    ctx.slots.inject('conversation.composer.dock', () => ctx.slots.register({
      name: 'conversation.composer.dock', id: 'mcu-board-import', order: -1,
      inject: sessionId => ({ sessionId }),
    }, SessionBoardImport))
    function McuProjectTabTitle({ useTabInfo }: any) {
      const { tab } = useTabInfo()
      return createElement(Fragment, null, createElement(IconWorkspaceTreeOutlineRegular, { size: 16 }), tab.title)
    }
    ctx.inject(['sidebarRightTabs'], scope => {
      scope.effect(() => scope.sidebarRightTabs.register({
        id: 'mcu-project', kind: 'mcu-project', priority: 'builtin',
        title: () => '项目',
        guide: [{ id: 'project', order: 10, title: () => '项目', description: () => '工程与硬件' }],
      }), 'mcu-project: right sidebar type')
      scope.slots.inject('sidebar.right.pane.tab', () => scope.slots.register({
        name: 'sidebar.right.pane.tab', key: 'mcu-project',
        inject: sessionId => ({ sessionId }),
      }, ProjectPanelView))
      scope.slots.inject('sidebar.right.pane.tab.title', () => scope.slots.register({
        name: 'sidebar.right.pane.tab.title', key: 'mcu-project',
      }, McuProjectTabTitle))
    })
  }
  const viewTabs =`)
        text = replaceOnce(text, '  const viewTabs =', `  if ('localDshHost' in globalThis) {
    ctx.inject(['sidebarRightTabs'], scope => {
      scope.effect(() => scope.sidebarRightTabs.register({
        id: 'mcu-changes', kind: 'mcu-changes', priority: 'builtin',
        title: () => '代码审查和变更',
        guide: [{ id: 'changes', order: 20, title: () => '代码审查和变更', description: () => '查看本会话每轮改动', icon: ChangesReviewGuideIcon }],
      }), 'mcu-changes: right sidebar type')
      scope.slots.inject('sidebar.right.pane.tab', () => scope.slots.register({
        name: 'sidebar.right.pane.tab', key: 'mcu-changes',
        inject: sessionId => ({ sessionId }),
      }, ChangesReviewPage))
    })
  }
  const projectSessionEntry = createProjectSessionEntry()
  function ProjectConversationSession(props: Parameters<typeof ConversationSession>[0]) {
    const { sessionId } = props
    useEffect(() => {
      void projectSessionEntry.enter(sessionId).catch(error => console.warn('New project session setup failed:', error))
    }, [sessionId])
    return createElement(ConversationSession, props)
  }
  if (globalThis.localDshHost?.studioDesktop) {
    const panelId = KNOWLEDGE_PACKAGES_PANEL
    slots.inject('sidebar.panellist', () => slots.register({ name: 'sidebar.panellist', id: panelId, order: 29, label: '知识库' },
      ({ size }) => createElement(IconBrowseOutlineRegular, { size })))
    ctx.inject(['workspaces', 'layout', 'sidebarRight', 'contextMenus'], scope => {
      slots.inject('main', () => slots.register({ name: 'main', key: panelId }, () => createElement(KnowledgePackagesPage, {
        returnToSession: sessionId => {
          if (ctx.sessions.list.getSnapshot().byId[sessionId] === undefined) throw new Error('原会话已不可用，请打开对应工程后继续。')
          ctx.uiWorkspace.openSession(sessionId)
        },
        pickDirectory: () => ctx.uiWorkspace.pickDirectory(),
        onProjectWarning: message => scope.contextMenus.notify(message),
        openProject: async receipt => {
          const host = globalThis.localDshHost
          const workspace = await scope.workspaces.create({ path: receipt.projectRoot })
          const snapshot = (await host.getView()).snapshot
          const session = snapshot?.session
          const coding = snapshot?.coding
          let cancelEntry: (() => void) | undefined
          const prepare = (sessionId: SessionId) => {
            cancelEntry = projectSessionEntry.prepare(sessionId, {
              buildAfterCreate: receipt.buildAfterCreate === true,
              isCurrent: () => scope.sidebarRight.mounted.getSnapshot() === sessionId,
              openFiles: () => scope.sidebarRight.openTab('files'),
              input: () => inputHub.shell(sessionId),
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
        },
      })))
      scope.effect(() => listenForKnowledgePackagesOpen(() => scope.layout.selectPanel(panelId)), 'MCU knowledge package navigation')
    })
  }
  const viewTabs =`)
        text = replaceOnce(text, '  }, ConversationSession)', '  }, globalThis.localDshHost?.studioDesktop ? ProjectConversationSession : ConversationSession)')
        return `import { createElement, Fragment, useEffect } from 'react'\nimport { ProjectPanelView } from ${JSON.stringify(normalize(projectView))}\nimport { SessionBoardImport } from ${JSON.stringify(normalize(sessionBoardImport))}\nimport { IconBrowseOutlineRegular, IconWorkspaceTreeOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives'\nimport { KnowledgePackagesPage, KNOWLEDGE_PACKAGES_PANEL, listenForKnowledgePackagesOpen } from ${JSON.stringify(normalize(knowledgePackages))}
import { ChangesReviewPage } from ${JSON.stringify(normalize(changesReviewPage))}
import { ChangesReviewIcon as ChangesReviewGuideIcon } from ${JSON.stringify(normalize(changesReviewAction))}\nimport { createProjectSessionEntry } from ${JSON.stringify(normalize(projectSessionEntry))}\nimport { dshSessionId } from ${JSON.stringify(normalize(sessionIdSource))}\n${text}`
      }
      if (file === 'packages/client/ui-layout/src/client/columns.ts') {
        return replaceOnce(readFileSync(id, 'utf8'), 'SIDEBAR_AUTO_COLLAPSE = 1024', "SIDEBAR_AUTO_COLLAPSE = 'localDshHost' in globalThis ? 1025 : 1024")
      }
      if (file === 'packages/client/ui-sidebar/src/client/SidebarRoot.tsx') {
        let text = replaceOnce(readFileSync(id, 'utf8'), "  const canStartSession = useRemoteAccess('session/create')",
          "  const studio = 'localDshHost' in globalThis\n  const canStartSession = useRemoteAccess('session/create')")
        text = replaceOnce(text, '  const openNewSession = (): void => {',
          '  const openNewSession = (): void => {\n    if (studio) { requestProjectCreation(); return }')
        text = replaceOnce(text, 'return darwinDesktop || !canStartSession', 'return studio || darwinDesktop || !canStartSession')
        text = replaceOnce(text, '{canStartSession && (', '{(studio || canStartSession) && (')
        text = replaceOnce(text, 'FishLogo, IconAppsAddOutlineRegular,', 'FishLogo, IconAppsAddOutlineRegular, IconPlusOutlineRegular,')
        text = replaceOnce(text, '{wide\n                ? <IconNewChatOutlineMedium', '{studio ? <IconPlusOutlineRegular size={16} /> : wide\n                ? <IconNewChatOutlineMedium')
        // Desktop suppresses the entry-customization "create/install" rows, leaving the
        // panel-list "more" chip empty unless there are unpinned panels to list. Hide it then.
        text = replaceOnce(text, '{hasEntryActions && (',
          "{hasEntryActions && (!('localDshHost' in globalThis) || unpinned.some(id => id !== FIXED_PANEL_ID)) && (")
        text = text.replaceAll("t('session.new.label')", "(studio ? '新建工程' : t('session.new.label'))")
        text = replaceOnce(text, "{t('session.new')}", "{studio ? '新建工程' : t('session.new')}")
        return `import { requestProjectCreation } from ${JSON.stringify(normalize(knowledgePackages))}\n${text}`
      }
      if (file === 'packages/client/ui-sidebar/src/client/HeaderLeadingControls.tsx') {
        let text = replaceOnce(readFileSync(id, 'utf8'), "  const canStartSession = useRemoteAccess('session/create')",
          "  const studio = 'localDshHost' in globalThis\n  const canStartSession = useRemoteAccess('session/create')")
        text = replaceOnce(text, '{desktop && canStartSession && (', '{desktop && (studio || canStartSession) && (')
        text = replaceOnce(text, "              trackEntryClick({ menu_name: 'new_session'",
          "              if (studio) { requestProjectCreation(); return }\n              trackEntryClick({ menu_name: 'new_session'")
        text = replaceOnce(text, 'IconNewChatOutlineRegular, IconPanelLeftOutlineRegular, Tooltip,',
          'IconNewChatOutlineRegular, IconPanelLeftOutlineRegular, IconPlusOutlineRegular, Tooltip,')
        text = replaceOnce(text, '<IconNewChatOutlineRegular size={16} />',
          '{studio ? <IconPlusOutlineRegular size={16} /> : <IconNewChatOutlineRegular size={16} />}')
        text = text.replaceAll("t('session.new.label')", "(studio ? '新建工程' : t('session.new.label'))")
        return `import { requestProjectCreation } from ${JSON.stringify(normalize(knowledgePackages))}\n${text}`
      }
      if (file === 'packages/client/ui-workspace/src/client/shortcuts.ts') {
        let text = replaceOnce(readFileSync(id, 'utf8'), "  register('session.new', () => t('session.new'), ['new session', 'new chat']",
          "  const studio = 'localDshHost' in globalThis\n  register('session.new', () => studio ? '新建工程' : t('session.new'), studio ? ['new project'] : ['new session', 'new chat']")
        text = replaceOnce(text, "run: () => { navigation.startSession() }", "run: () => { if (studio) requestProjectCreation(); else navigation.startSession() }")
        return `import { requestProjectCreation } from ${JSON.stringify(normalize(knowledgePackages))}\n${text}`
      }
      if (file === 'packages/client/ui-workspace/src/client/rows/WorkspaceBrowser.tsx') {
        return replaceOnce(readFileSync(id, 'utf8'), "newShortcut={shortcuts.find(row => row.id === 'session.new')}",
          "newShortcut={'localDshHost' in globalThis ? undefined : shortcuts.find(row => row.id === 'session.new')}")
      }
      if (file === 'packages/client/ui-entry-customization/src/client/EntryMenuContent.tsx') {
        const text = replaceOnce(readFileSync(id, 'utf8'), '<MenuItemButton icon={<IconPlusOutlineRegular size={16} />} separatorBefore={!browsable && moreEntries.length > 0}',
          "{!('localDshHost' in globalThis) && <MenuItemButton icon={<IconPlusOutlineRegular size={16} />} separatorBefore={!browsable && moreEntries.length > 0}")
        return replaceOnce(text, "{t('create')}\n    </MenuItemButton>", "{t('create')}\n    </MenuItemButton>}")
      }
      if (file === 'packages/client/ui-message-feedback/src/client/locales.ts') {
        const hints = [
          '反馈仅保存在本机当前会话，不发送至任何服务商。',
          'Feedback stays in this conversation on this device. It is not sent to any provider.',
          'フィードバックはこの端末の会話にのみ保存され、プロバイダーには送信されません。',
          'Los comentarios se guardan en esta conversación en este dispositivo y no se envían a ningún proveedor.',
          'Les commentaires restent dans cette conversation sur cet appareil et ne sont envoyés à aucun fournisseur.',
          'Feedback bleibt in diesem Gespräch auf diesem Gerät und wird an keinen Anbieter gesendet.',
          'Отзывы сохраняются в этом разговоре на этом устройстве и не отправляются провайдерам.',
          'O feedback fica nesta conversa neste dispositivo e não é enviado a nenhum provedor.',
        ]
        let index = 0
        const text = readFileSync(id, 'utf8').replace(/^  'dialog.hint':.*$/gm, () => `  'dialog.hint': ${JSON.stringify(hints[index++])},`)
        if (index !== hints.length) throw new Error('Feedback locale overlay no longer matches')
        return text
      }
      if (file === 'packages/client/ui-agent-preset/src/client/locales.ts') {
        let text = readFileSync(id, 'utf8')
        const intros = [
          ["sectionIntro: 'Choose the agent’s tools and how it works. Use Standard mode for everyday tasks, or Creator mode to add capabilities to DSH.',",
            "sectionIntro: 'Choose the new-session Agent preset and default. Standard is for general coding; MCU development is for firmware projects.',"],
          ["sectionIntro: '选择 Agent 的工具和工作方式。日常任务用「标准模式」，扩展 DSH 的能力用「创造模式」。',",
            "sectionIntro: '选择新会话的 Agent 预设与默认项。标准模式用于通用 Coding，MCU 开发用于固件工程。',"],
          ["'sectionIntro': 'エージェントのツールと動作を選択します。日々のタスクには標準モードを、DSH に機能を追加するにはクリエイターモードを使用してください。',",
            "'sectionIntro': '新しいセッションの Agent プリセットと既定値を選びます。標準モードは一般コーディング、MCU 開発はファームウェア向けです。',"],
          ["sectionIntro: 'Elija las herramientas del agente y cómo funciona. Utilice el modo Estándar para las tareas diarias o el modo Creador para agregar capacidades a DSH.',",
            "sectionIntro: 'Elija el preset de Agent y el valor predeterminado para sesiones nuevas. Estándar es para coding general; MCU para proyectos de firmware.',"],
          ["sectionIntro: 'Choisissez les outils de l’agent et son fonctionnement. Utilisez le mode Standard pour les tâches quotidiennes ou le mode Créateur pour ajouter des fonctionnalités à DSH.',",
            "sectionIntro: 'Choisissez le preset Agent et le paramètre par défaut des nouvelles sessions. Standard sert au coding général ; MCU aux projets firmware.',"],
          ["sectionIntro: 'Wählen Sie die Tools des Agenten und deren Funktionsweise aus. Verwenden Sie den Standardmodus für alltägliche Aufgaben oder den Creator-Modus, um DSH Funktionen hinzuzufügen.',",
            "sectionIntro: 'Wählen Sie das Agent-Preset und den Standard für neue Sitzungen. Standard ist für allgemeines Coding, MCU für Firmware-Projekte.',"],
          ["sectionIntro: 'Выбирайте инструменты агента и то, как они работают. Используйте стандартный режим для повседневных задач или режим Creator, чтобы расширить возможности DSH.',",
            "sectionIntro: 'Выберите Agent-пресет и значение по умолчанию для новых сеансов. Standard — для общего кодинга, MCU — для прошивок.',"],
          ["sectionIntro: 'Escolha as ferramentas do agente e como funciona. Use o modo Padrão para tarefas diárias ou o modo Criador para adicionar recursos ao DSH.',",
            "sectionIntro: 'Escolha o preset de Agent e o padrão para novas sessões. Standard é para coding geral; MCU para projetos de firmware.',"],
        ]
        for (const [before, after] of intros) text = replaceOnce(text, before, after)
        return productLocale(file, text)
      }
      if (file === 'packages/client/ui-agent-preset/src/client/guide-locales.ts') {
        return productLocale(file, alignStandardPresetGuide(readFileSync(id, 'utf8')))
      }
      if (file === 'packages/client/ui-open-in-app/src/client/applications.ts') {
        return replaceOnce(readFileSync(id, 'utf8'), "  cursor: 'app.cursor',\n",
          "  cursor: 'app.cursor',\n  keil: 'app.keil',\n  iar: 'app.iar',\n")
      }
      if (file === 'packages/client/ui-open-in-app/src/client/locales.ts') {
        return replaceOnce(readFileSync(id, 'utf8'), "  'app.cursor': 'Cursor',\n",
          "  'app.cursor': 'Cursor',\n  'app.keil': 'Keil uVision',\n  'app.iar': 'IAR EWARM',\n")
      }
      if (isProductLocale(file)) return productLocale(file, readFileSync(id, 'utf8'))
      if (file === 'packages/client/ui-chat/src/client/conversation-nodes/turn-error.ts') {
        const text = replaceOnce(readFileSync(id, 'utf8'), 'Stopped because you signed out of DeepSeek.', 'Check the configured model provider and credentials.')
        return replaceOnce(text, 'The DSH process exited before this turn finished.', 'The McuStudio Harness process exited before this turn finished.')
      }
      if (file === 'packages/client/ui-primitives/src/clipboard.ts') {
        return replaceOnce(readFileSync(id, 'utf8'), 'export async function writeClipboard(text: string): Promise<boolean> {', `export async function writeClipboard(text: string): Promise<boolean> {
  const local = (globalThis as any).localDshHost
  if (local?.writeClipboard !== undefined) return await local.writeClipboard(text)`)
      }
      if (file === 'packages/client/ui-conversation/src/client/skeleton/ConversationSession.tsx') {
        let text = readFileSync(id, 'utf8')
        text = replaceOnce(text,
          '  const tabs = useConversationViews(value => value)\n  const selectedId = useStore(s => s.view)',
          `  const allTabs = useConversationViews(value => value)
  const agentPreset = useSessions(value => (value.byId[sessionId]?.projections?.values as { agentPreset?: string } | undefined)?.agentPreset)
  const tabs = agentPreset === 'standard' ? allTabs.filter(tab => tab.id !== 'mcu-hardware') : allTabs
  const selectedId = useStore(s => s.view)`)
        return replaceOnce(text, 'entries={moreTabs.map(viewTab => ({', "entries={('localDshHost' in globalThis && moreTabs.length === 0 ? tabs : moreTabs).map(viewTab => ({")
      }
      if (file === 'packages/client/ui-permission-presets/src/client/PermissionSelect.tsx') {
        return replaceOnce(readFileSync(id, 'utf8'), ": t('confirm.description')", ": 'localDshHost' in globalThis ? '命令将以当前用户权限直接运行，无需逐次审批；无 OS 文件隔离，可修改工作区外文件。文件编辑工具仍限制在当前工作区；回复期间切换将在下一轮应用。' : t('confirm.description')")
      }
      if (file === 'packages/experimental/client-ui-stats/src/client/stats-fold.ts') return localStatsSource(readFileSync(id, 'utf8'))
      if (file === 'packages/client/ui-chat/src/client/chat/use-chat-scroll.ts') return localHistoryScrollSource(readFileSync(id, 'utf8'))
      if (file === 'packages/client/ui-chat/src/client/chat/ChatNodeSeat.tsx') return localRecordContentChatSource(readFileSync(id, 'utf8'))
      if (file === 'packages/client/ui-trajectory/src/client/TrajectoryTable.tsx') return localRecordContentTrajectorySource(readFileSync(id, 'utf8'))
      if (file === 'packages/client/ui-chat/src/client/chat/MessageItem.tsx') return localRetrySource(readFileSync(id, 'utf8'))
      if (file === 'packages/client/ui-chat/src/client/conversation-nodes/retry.ts') return localRetryDefinitionSource(readFileSync(id, 'utf8'))
      if (file === 'packages/experimental/client-ui-stats/src/client/StatsView.tsx') {
        const text = readFileSync(id, 'utf8')
        // Keep the upstream table and CSS module; reserve readable columns in the existing scrollport.
        return replaceOnce(text, '<div className={css.root} data-conversation-composer-overlay="">', `<div className={css.root} data-conversation-composer-overlay="">
      {'localDshHost' in globalThis && <style>{[
        '.' + css.scroll + '{overflow:auto;min-width:0}',
        '.' + css.table + '{min-width:1160px}',
        ...[145,150,165,78,70,80,72,72,82,72,144].map((width, index) =>
          '.' + css.table + ' col:nth-child(' + (index + 1) + '){width:' + width + 'px}'),
        '.' + css.thLeft + ',.' + css.th + '{white-space:nowrap}',
        '.' + css.stepCell + '{overflow:hidden;white-space:normal;overflow-wrap:anywhere}',
        '.' + css.numDelta + '{display:block;min-width:0}',
        '.' + css.toolbar + '{flex-wrap:wrap}',
        '.' + css.summary + '{flex:none;white-space:nowrap}',
        '.' + css.controls + '{flex:1 1 380px}',
      ].join('\\n')}</style>}`)
      }
      if (file === 'packages/client/ui-agent-preset/src/client/index.ts') {
        let text = readFileSync(id, 'utf8')
        // The local product keeps the built-in preset settings section, chip and
        // header label. Creator/plugin authoring stays outside the single-agent
        // Coding scope, and the settings action only changes the global default.
        text = replaceOnce(text, "makeDefault: (id: string) => section.makeDefault(id, captureBlankSessionSync()),",
          "makeDefault: (id: string) => section.makeDefault(id),")
        return replaceOnce(text, "scope.slots.inject('plugins.add.actions', () => scope.slots.register({",
          "if (!('localDshHost' in globalThis)) scope.slots.inject('plugins.add.actions', () => scope.slots.register({")
      }
      if (file === 'packages/preset/agent-preset-registry/src/display.ts') {
        return replaceOnce(readFileSync(id, 'utf8'),
          "return preset.name === undefined && BUILT_IN_PRESET_KEYS[preset.id] !== undefined",
          "return preset.id === 'mcu' || (preset.name === undefined && BUILT_IN_PRESET_KEYS[preset.id] !== undefined)")
      }
      if (file === 'packages/client/ui-open-in-app/src/client/controller.ts') {
        return replaceOnce(readFileSync(id, 'utf8'), '=> fetch(input, init)',
          "=> (globalThis as any).__DSH_NATIVE_OPEN__?.fetch(input, init) ?? fetch(input, init)")
      }
      if (file === 'packages/session-query/session-log-export/src/client/controller.ts') {
        let text = readFileSync(id, 'utf8')
        text = replaceOnce(text, 'type Save = (url: string, filename: string) => void',
          'type Save = (url: string, filename: string) => void | boolean | Promise<void | boolean>')
        text = replaceOnce(text, '=> fetch(input, init)',
          '=> (globalThis as any).__DSH_SESSION_EXPORT__?.fetch(input, init) ?? fetch(input, init)')
        text = replaceOnce(text, 'private readonly save: Save = downloadUrl',
          'private readonly save: Save = (url, filename) => (globalThis as any).__DSH_SESSION_EXPORT__?.save(url) ?? downloadUrl(url, filename)')
        text = replaceOnce(text, 'this.save(route, sessionLogZipFilename(sessionId))',
          `const saved = await this.save(route, sessionLogZipFilename(sessionId))
      if (signal.aborted) return
      if (saved === false) {
        this.publish(sessionId, { order, open: false, status: 'success', error: null })
        return
      }`)
        return replaceOnce(text, '`dsh-session-', '`mcustudio-session-')
      }
      if (file === 'packages/session-query/session-log-export/src/client/copy-controller.ts') {
        let text = replaceOnce(readFileSync(id, 'utf8'), '=> fetch(input, init)',
          '=> (globalThis as any).__DSH_SESSION_EXPORT__?.fetch(input, init) ?? fetch(input, init)')
        return replaceOnce(text, '  supportsDeferredWrite() {', '  supportsDeferredWrite() {\n    if (\'localDshHost\' in globalThis) return false')
      }
      if (file === 'packages/client/ui-open-in-app/src/client/session-open-with.ts') {
        const text = replaceOnce(readFileSync(id, 'utf8'), 'src: `${OPEN_IN_APP_ICON_PREFIX_ROUTE}/${id}`', 'src: (globalThis as any).__DSH_NATIVE_OPEN__?.icon(id) ?? `${OPEN_IN_APP_ICON_PREFIX_ROUTE}/${id}`')
        return replaceOnce(text, "  for (const target of ['session', 'sessionHeader'] as const) {", `  for (const target of ['session', 'sessionHeader'] as const) {
    ctx.effect(() => ctx.contextMenus.register({
      id: 'open-in-app.reveal', target, order: 480,
      observe: () => [ctx.sessions.list, ctx.locale],
      resolve: ({ sessionId }) => {
        if (!('localDshHost' in globalThis)) return []
        const directory = ctx.sessions.list.getSnapshot().byId[sessionId]?.cwd
        if (!directory) return []
        return [{ id: 'reveal', label: t('menu.reveal'), icon: { key: 'open-in-app.reveal' }, run: () => {
          void ctx.remote.session.openWorkspacePath({ path: directory, action: 'reveal' }).catch(() => undefined)
        } }]
      },
    }), 'open-in-app: reveal menu')
  }
  for (const target of ['session', 'sessionHeader'] as const) {`)
      }
      if (file === 'packages/client/ui-open-in-app/src/client/index.ts') {
        let text = replaceOnce(readFileSync(id, 'utf8'), 'iconUrl: appId => `${OPEN_IN_APP_ICON_PREFIX_ROUTE}/${appId}`',
          'iconUrl: appId => (globalThis as any).__DSH_NATIVE_OPEN__?.icon(appId) ?? `${OPEN_IN_APP_ICON_PREFIX_ROUTE}/${appId}`')
        text = replaceOnce(text, "  ctx.slots.inject('sidebar.right.tab.files.actions'", `  if ('localDshHost' in globalThis) {
    ctx.slots.inject('conversation.session.header.utilities', () => ctx.slots.register({
      name: 'conversation.session.header.utilities', id: 'open-in-app', order: -10, locale: NS,
      inject: (sessionId) => ({ ...directoryInjected(), absolutePath: ctx.sessions.list.getSnapshot().byId[sessionId]?.cwd ?? '' }),
    }, OpenInAppAction))
    ctx.slots.inject('conversation.session.header.utilities', () => ctx.slots.register({
      name: 'conversation.session.header.utilities', id: 'mcu-changes', order: -20,
      inject: () => ({ open: () => ctx.sidebarRight.openTab('mcu-changes') }),
    }, ChangesReviewAction))
  }
  ctx.slots.inject('sidebar.right.tab.files.actions'`)
        return `import { ChangesReviewAction } from ${JSON.stringify(normalize(changesReviewAction))}\n${text}`
      }
      if (file === 'packages/client/ui-theme/src/client/FontFamilyRow.tsx') {
        // Replace the free-text field with the first-party font combobox: consistent
        // chevron, the complete installed-font list, and a scrollable listbox.
        let text = replaceOnce(readFileSync(id, 'utf8'),
          "import { Input } from '@deepseek-ai/dsh-client-ui-primitives'\n", '')
        text = replaceOnce(text,
          '  const commit = (input: HTMLInputElement): void => {\n    input.value = normalizeFontFamily(input.value)\n    setFontFamily(input.value)\n  }',
          '  const commit = (next: string): void => {\n    setFontFamily(normalizeFontFamily(next))\n  }')
        text = replaceOnce(text, `      <Input
        key={value}
        className={css.field as string}
        defaultValue={value}
        placeholder={t('fontFamily.placeholder')}
        aria-label={title}
        spellCheck={false}
        autoComplete="off"
        onBlur={(event) => { commit(event.currentTarget) }}
        maxLength={200}
        onKeyDown={(event) => {
          // oxlint-disable-next-line typescript/no-deprecated -- Some IMEs report composition only through keyCode 229.
          if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return
          if (event.key === 'Enter') event.currentTarget.blur()
        }}
      />`, `      <McuFontFamilyPicker
        key={value}
        className={css.field as string}
        defaultValue={value}
        placeholder={t('fontFamily.placeholder')}
        ariaLabel={title}
        onCommit={commit}
      />`)
        return `import { FontFamilyPicker as McuFontFamilyPicker } from ${JSON.stringify(normalize(fontFamilyPicker))}\n${text}`
      }
      if (file === 'packages/client/ui-sidebar-files/src/client/FilesTitle.tsx') {
        // Unify the Files chip glyph with the MCU project tab: draw a monochrome folder
        // in the chip's own text color instead of the amber file-type tint.
        const text = replaceOnce(readFileSync(id, 'utf8'),
          "import { FileTypeIcon } from '@deepseek-ai/dsh-client-ui-primitives'",
          "import { IconFolderCloseRegular } from '@deepseek-ai/dsh-client-ui-primitives'")
        return replaceOnce(text, '<FileTypeIcon kind="folder" size={16} className={css.titleIcon} />',
          '<IconFolderCloseRegular size={16} className={css.titleIcon} />')
      }
      if (file === 'packages/client/ui-workspace/src/client/rows/Rows.tsx') {
        let text = readFileSync(id, 'utf8')
        for (const name of ['timeLabel', 'hoverTimeLabel']) text = replaceOnce(text,
          `function ${name}(updatedAt: number, now: number, t: RowTranslate): string {`,
          `function ${name}(updatedAt: number, now: number, t: RowTranslate): string {\n  if (!Number.isFinite(updatedAt) || updatedAt <= 0) return ''`)
        return replaceOnce(text, 'function createdLabel(createdAt: number, t: RowTranslate): string {',
          "function createdLabel(createdAt: number, t: RowTranslate): string {\n  if (!Number.isFinite(createdAt) || createdAt <= 0) return ''")
      }
      if (file === 'packages/client/ui-tool/src/client/tool/ToolCallTree.tsx') {
        const text = replaceOnce(readFileSync(id, 'utf8'),
          '<GenericToolCard {...owner} t={t} getFileTriggerProps={getFileTriggerProps} />, [t, getFileTriggerProps])',
          `<>
      <GenericToolCard {...owner} t={t} getFileTriggerProps={getFileTriggerProps} />
      {owner.phase === 'result' && owner.toolName === 'knowledge_query' && <SessionKnowledgeEvidence sessionId={sessionId} meta={owner.block.meta} />}
    </>, [t, getFileTriggerProps, sessionId])`)
        return `import { SessionKnowledgeEvidence } from ${JSON.stringify(normalize(sessionKnowledgeEvidence))}\n${text}`
      }
      if (file === 'packages/client/ui-tool/src/client/tool/ToolCallTree.tsx') {
        const text = replaceOnce(readFileSync(id, 'utf8'),
          '<GenericToolCard {...owner} t={t} getFileTriggerProps={getFileTriggerProps} />, [t, getFileTriggerProps])',
          `<>
      <GenericToolCard {...owner} t={t} getFileTriggerProps={getFileTriggerProps} />
      {owner.phase === 'result' && owner.toolName === 'mcu_project' && <ProjectKnowledgePackageLink sessionId={sessionId} meta={owner.block.meta} />}
    </>, [t, getFileTriggerProps, sessionId])`)
        return `import { ProjectKnowledgePackageLink } from ${JSON.stringify(normalize(knowledgePackages))}\n${text}`
      }
      if (file === 'packages/client/ui-tool/src/client/tool/toolviews/bash-sample.tsx') {
        const text = replaceOnce(readFileSync(id, 'utf8'),
          'const terminalModel = useMemo(() => terminalCardModel(block, cwd), [block, cwd])',
          `const liveOutput = useLiveCommandOutput(sessionId, block.callId)
  const terminalModel = useMemo(() => {
    const model = terminalCardModel(block, cwd)
    return liveOutput === undefined || model === null || 'kind' in block ? model
      : { ...model, card: { ...model.card, output: liveOutput.output, cwd: liveOutput.cwd } }
  }, [block, cwd, liveOutput])`)
        return `import { useLiveCommandOutput } from ${JSON.stringify(liveCommandHook)}\n${text}`
      }
      if (file === 'packages/client/ui-tool/src/client/tool/toolviews/details-row.tsx') {
        let text = replaceOnce(readFileSync(id, 'utf8'), 'toolName, block, cwd, home, openFile, inspect, useDisclosure, t',
          'toolName, block, sessionId, cwd, home, openFile, inspect, useDisclosure, t')
        text = replaceOnce(text, "const taskSummary = toolName === 'subagent' || toolName === 'subagent_fork' ? subagentSummary(block) : undefined",
          `const localRole = toolName === 'subagent' ? block.args.text('localSubagentRole') : undefined
  const settled = 'kind' in block
  const liveStatus = useLiveSubagentStatus(sessionId, block.callId, localRole !== undefined && !settled)
  const recordedStatus = settled ? recordedSubagentStatus(block.meta) : undefined
  const status = settled ? recordedStatus : liveStatus
  const task = toolName === 'subagent' || toolName === 'subagent_fork' ? subagentSummary(block) : undefined
  const taskSummary = localRole === undefined ? task : localRole + (status === undefined ? '' : ' · ' + status) + (task ? ': ' + task : '')`)
        text = replaceOnce(text, 'const result = detailsCardModel(block, t, locale)',
          'const result = detailsCardModel(settled && recordedStatus !== undefined ? { ...block, meta: undefined } : block, t, locale)')
        text = replaceOnce(text, '[block, t, locale, taskSummary]', '[block, t, locale, taskSummary, settled, recordedStatus]')
        text = replaceOnce(text, 'errorSummary={model.errorSummary}',
          "errorSummary={localRole !== undefined && taskSummary !== undefined && model.errorSummary ? taskSummary + ' — ' + model.errorSummary : model.errorSummary}")
        text = replaceOnce(text, 'state={model.state}', "state={settled && status === 'aborted' ? 'stopped' : model.state}")
        return `import { useLiveSubagentStatus } from ${JSON.stringify(liveSubagentHook)}\nimport { recordedSubagentStatus } from ${JSON.stringify(liveSubagentSource)}\n${text}`
      }
      if (file === 'packages/client/ui-conversation/src/client/skeleton/InputBar.tsx') {
        return replaceOnce(readFileSync(id, 'utf8'), '<ContextMeter useProjection={useProjection} t={t} />',
          '<ContextMeter useProjection={useProjection} t={t} localSessionId={sessionId} />')
      }
      if (file === 'packages/client/ui-conversation/src/client/skeleton/ContextMeter.tsx') {
        let text = replaceOnce(readFileSync(id, 'utf8'), 'export function ContextMeter({ useProjection, t }: ContextMeterProps) {\n  const pressure = useProjection(\'contextPressure\')',
          'export function ContextMeter({ useProjection, t, localSessionId }: ContextMeterProps & { localSessionId?: string }) {\n  const pressure = useLiveContextPressure(localSessionId, useProjection(\'contextPressure\'))')
        text = replaceOnce(text, "const breakdown = useProjection('contextBreakdown')", "const breakdown = useLiveContextBreakdown(localSessionId, useProjection('contextBreakdown'))")
        return `import { useLiveContextPressure, useLiveContextBreakdown } from ${JSON.stringify(liveContextHook)}\n${text}`
      }
      if (file === 'packages/client/ui-commands/src/client/service.ts') {
        return replaceOnce(readFileSync(id, 'utf8'), '    this.notifyExecuted(session.sessionId, submittedCommandName(line), result.value.result)',
          `    this.notifyExecuted(session.sessionId, submittedCommandName(line), result.value.result)
    if ('localDshHost' in globalThis && line === '/compact' && result.value.result.kind === 'success' && result.value.result.text !== undefined) {
      this.noticeFor(session.sessionId, 'info', result.value.result.text)
    }`)
      }
      if (file === 'packages/client/ui-settings-models/src/client/index.ts') {
        return replaceOnce(readFileSync(id, 'utf8'), "if (!('dshDesktop' in globalThis)) ctx.slots.inject('settings.onboarding'",
          "if (!('dshDesktop' in globalThis) && !('localDshHost' in globalThis)) ctx.slots.inject('settings.onboarding'")
      }
      if (file === 'packages/client/modules/src/client/system.ts') {
        // Shared CJS chunks are registered before their owner executes. Resolve them within that owner.
        return replaceOnce(readFileSync(id, 'utf8'), '      edges.add(spec)\n      if (this.seed.has(spec))',
          "      if (spec.startsWith('./') && CLIENT_CHUNK.test(spec.slice(2))) {\n        const id = chunkId(ownerId, spec.slice(2))\n        edges.add(id)\n        return this.materialize(id, ownerId).exports\n      }\n      edges.add(spec)\n      if (this.seed.has(spec))")
      }
      if (file === 'packages/client/shortcuts/src/client/dom.ts') {
        return replaceOnce(readFileSync(id, 'utf8'), "runtime: desktop === undefined ? 'web' : 'desktop',", "runtime: 'web',")
      }
      return null
    },
    generateBundle() {
      for (const id of this.getModuleIds()) {
        if (!isAbsolute(id) || !existsSync(id)) continue
        const path = normalize(relative(source, realpathSync(id)))
        const absolute = normalize(realpathSync(id))
        if (!sourcePaths.has(path) && !path.includes('/node_modules/') && !firstPartyInputs.has(normalize(id))
          && !firstPartyInputs.has(absolute)
          && !firstPartySourceRoots.some(root => absolute === root || absolute.startsWith(`${root}/`))) {
          throw new Error(`Unlisted DSH build input ${path}`)
        }
      }
    },
  }
}

function verifySources() {
  for (const { path, sha256, localSha256 = sha256 } of manifest.files) {
    const bytes = readFileSync(join(source, path))
    if (createHash('sha256').update(bytes).digest('hex') !== localSha256) throw new Error(`DSH source hash mismatch: ${path}`)
  }
}

async function buildShell() {
  await build({
    root: join(source, 'apps/web'), configFile: false, base: './', publicDir: false,
    plugins: [katexWoff2Fonts(), { ...browserInputs({ shell: true }), enforce: 'pre' }, {
      name: 'desktop-html',
      transformIndexHtml: { order: 'pre', handler: html => removeUpstreamIcons(html.replaceAll('\r\n', '\n'), '/') },
    }],
    esbuild: { jsx: 'automatic' }, resolve: { dedupe: ['react', 'react-dom'] }, define: defines,
    build: {
      target: 'es2022', outDir: join(output, 'web'), emptyOutDir: true, reportCompressedSize: false,
      chunkSizeWarningLimit: 1100,
      rollupOptions: { output: {
        assetFileNames: asset => /\.(woff2|woff|ttf)$/.test(asset.names[0] ?? '') ? 'assets/fonts/[name]-[hash][extname]' : 'assets/[name]-[hash][extname]',
        manualChunks(id) {
          const pkg = id.split('/node_modules/').at(-1)
          if (pkg !== id && /^(?:katex|shiki|@shikijs\/core|mdast-[^/]+|micromark[^/]*)\//.test(pkg)) return 'formatting'
          if (/^@shikijs\/langs\/dist\/(?:typescript|shellscript|json)\.mjs$/.test(pkg)) return 'formatting'
        },
      } },
    },
  })
}

async function buildModule({ id, package: dir, external = [] }) {
  const cwd = join(source, dir)
  const { default: configure } = await import(pathToFileURL(join(cwd, 'tsdown.config.ts')).href)
  const config = configure({}).find(row => row.name === `${id}/client`)
  if (!config) throw new Error(`Missing DSH browser build for ${id}`)
  const bundle = await Rolldown.rolldown({
    cwd, input: config.entry, platform: 'browser', resolve: config.inputOptions.resolve,
    external: [...PLATFORM_MODULES, ...external],
    transform: { define: { ...config.define, ...defines }, jsx: { runtime: 'automatic' } },
    plugins: [...config.plugins, browserInputs()],
    onwarn(warning, report) {
      if (warning.code === 'UNRESOLVED_IMPORT') throw new Error(warning.message)
      report(warning)
    },
  })
  try {
    const { output: files } = await bundle.write({ ...config.outputOptions, dir: join(output, 'plugins', id), format: 'cjs', dynamicImportInCjs: false })
    const entry = files.find(row => row.type === 'chunk' && row.isEntry)
    if (!entry) throw new Error(`No entry emitted for ${id}`)
    if (id.endsWith('-client-modules') && entry.imports.length) throw new Error('Bootstrap must not require other modules')
    const chunks = new Set(files.filter(row => row.type === 'chunk' && !row.isEntry).map(row => row.fileName))
    const shared = [...new Set(files.flatMap(row => row.type === 'chunk' ? row.imports : [])
      .map(path => path.replace(/^\.\//, '')).filter(path => chunks.has(path)))].sort()
    return [id, { entry: entry.fileName, shared }]
  } finally { await bundle.close() }
}

if (process.argv.includes('--verify')) {
  verifySources()
  console.log(`Verified ${manifest.files.length} local DSH inputs at ${manifest.commit}`)
} else {
  // Validate before touching the last successful build, including ordinary builds.
  verifySources()
  // Only explicit product metadata may reach compiled browser code.
  for (const key of Object.keys(process.env)) if (key.startsWith('DSH_CLIENT_')) delete process.env[key]
  process.env.NODE_ENV = 'production'
  mkdirSync(output, { recursive: true })
  rmSync(join(output, 'build.json'), { force: true })
  const fixture = await fixtureBundle(source, source, aliases)
  await bundleBrowser({
    entryPoints: [resolve(root, '../../apps/desktop/renderer/src/adapters/desktop-client/boot.ts')],
    outfile: join(output, 'host-transport.js'), bundle: true, format: 'iife', platform: 'browser', target: 'chrome120',
    alias: { '@agent-desktop/desktop-protocol': resolve(root, '../../packages/desktop-protocol/src/index.ts') },
  })
  await buildShell()
  const entries = []
  for (const module of modules) entries.push(await buildModule(module))
  const licenseDir = join(output, 'licenses')
  mkdirSync(licenseDir, { recursive: true })
  for (const [from, to] of [
    ['LICENSE', 'DSH.txt'], ['THIRD_PARTY_NOTICES.md', 'DSH-THIRD-PARTY-NOTICES.md'],
    ['packages/client/ui-theme/src/styles/Montserrat-OFL.txt', 'Montserrat-OFL.txt'],
    ...['cordis', 'cosmokit', 'loader', 'schemastery', 'timer'].map(name => [`vendor/${name}/LICENSE`, `${name}.txt`]),
  ]) copyFileSync(join(source, from), join(licenseDir, to))
  writeFileSync(join(output, 'fixture.js'), fixture)
  writeFileSync(join(output, 'build.json'), `${JSON.stringify({ commit: manifest.commit, modules: Object.fromEntries(entries) }, null, 2)}\n`)
  const desktop = await prepareLocalReferenceAssets({ localHost: true })
  await desktop.writeDesktopAssets(join(output, 'desktop'))
  console.log(`Built ${entries.length} DSH modules from repository sources → ${output}`)
}
