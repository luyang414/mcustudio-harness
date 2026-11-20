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
const buildDock = resolve(root, '../../apps/desktop/renderer/src/adapters/desktop-client/build-dock.tsx')
const platformPage = resolve(root, '../../apps/desktop/renderer/src/platform/PlatformHomePage.tsx')
const studioDesktopPage = resolve(root, '../../apps/desktop/renderer/src/platform/StudioDesktopPage.tsx')
const platformPanel = 'mcu-studio-platform'
const buildDetailKind = 'local-build-detail'
const buildDetailAddress = 'dsh-resource://mcu-build/'
const buildDetailMainWidth = 1100
const firstPartyInputs = new Set([liveCommandHook, liveContextHook, liveSubagentHook, liveSubagentSource, buildDock,
  platformPage, studioDesktopPage,
  resolve(root, '../../apps/desktop/renderer/src/platform/StudioDesktopPage.module.css'),
  resolve(root, '../../apps/desktop/renderer/src/platform/studio-sessions.ts'),
  resolve(root, '../../apps/desktop/renderer/src/build/BuildPage.tsx'),
  resolve(root, '../../apps/desktop/renderer/src/build/confirm-receipt.ts'),
  resolve(root, '../../packages/desktop-protocol/lib/mcu-build.js'),
  resolve(root, '../../apps/desktop/renderer/src/platform/PlatformHomePage.module.css'),
  resolve(root, '../../apps/desktop/renderer/src/platform/PlatformQuitReview.tsx'),
  resolve(root, '../../apps/desktop/renderer/src/platform/PlatformKnowledgePage.tsx'),
  resolve(root, '../../apps/desktop/renderer/src/platform/PlatformKnowledgePage.module.css'),
  resolve(root, '../../apps/desktop/src/project-details.ts'),
  resolve(root, '../../apps/desktop/renderer/src/adapters/desktop-client/session-id.ts')].map(normalize))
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
      if (file === 'packages/client/ui-settings-shell/src/client/index.ts') return shellRegistration(readFileSync(id, 'utf8'))
      if (file === 'packages/client/ui-workspace/src/client/index.ts') {
        const text = replaceOnce(readFileSync(id, 'utf8'), '  const shortcutControls = createWorkspaceShortcutControls()', `  const platformHost = window.localDshHost
  if (platformHost?.studioDesktop) {
    const key = ${JSON.stringify(platformPanel)}
    ctx.slots.inject('main', () => {
      const show = () => ctx.layout.selectPanel(key)
      const subscribeWorkspaces = listener => workspaces.list.subscribe(listener)
      const getWorkspaces = () => workspaces.list.getSnapshot()
      const dispose = ctx.slots.register({ name: 'main', key }, function StudioPlatform({ studioPanel, studioConversation }) {
        const workspaceList = platformUseStore(subscribeWorkspaces, getWorkspaces)
        const sessionList = platformUseStore(sessions.list.subscribe, sessions.list.getSnapshot)
        return platformJsx(PlatformHomePage, {
          studio: {
            workspaces: workspaceList.items,
            archivedIds: workspaceList.archivedSessionIds,
            catalog: sessionList,
            loading: workspaceList.phase === 'pending' || sessionList.phase === 'pending',
            unavailable: workspaceList.state === 'error' && workspaceList.phase === 'pending',
            panel: studioPanel,
            conversation: studioConversation,
            showPlatform: show,
            openSession: (root, id) => {
              const current = workspaces.list.getSnapshot()
              const workspace = studioWorkspace(current.items, root)
              const { rows } = studioSessionList(workspace, sessions.list.getSnapshot(), current.archivedSessionIds)
              const target = workspace?.sessionIds.find(sessionId => sessionId === id)
              if (target === undefined || !rows.some(row => row.id === target)) throw new Error('此会话已不在当前工程的会话列表中。')
              uiWorkspace.openSession(target)
            },
            newSession: async root => {
              const workspace = studioWorkspace(workspaces.list.getSnapshot().items, root)
              if (workspace === undefined) throw new Error('当前工程尚未载入，请稍后重试。')
              await uiWorkspace.openWorkspace(workspace.workspaceId)
            },
          },
        })
      })
      show()
      const unbindShow = platformHost.onShowPlatform(show)
      const unbindQuit = window.mcuDesktop.mcu.platform.onQuitView(view => {
        if (view?.phase === 'confirm') show()
      })
      return () => {
        unbindShow()
        unbindQuit()
        dispose()
      }
    })
  }
  const shortcutControls = createWorkspaceShortcutControls()`)
        const sessionsSource = resolve(root, '../../apps/desktop/renderer/src/platform/studio-sessions.ts')
        return `import { jsx as platformJsx } from 'react/jsx-runtime'\nimport { useSyncExternalStore as platformUseStore } from 'react'\nimport { PlatformHomePage } from ${JSON.stringify(normalize(platformPage))}\nimport { studioWorkspace, studioSessionList } from ${JSON.stringify(normalize(sessionsSource))}\n${text}`
      }
      if (file === 'packages/client/ui-workspace/src/client/navigation.ts') {
        // A window opened from the platform must start in the project selected there.
        let text = replaceOnce(readFileSync(id, 'utf8'), '    const saved = this.selection.getSnapshot()', `    const platformWorkspaceId = (globalThis as typeof globalThis & {
      localDshHost?: { platformWorkspaceId?: string }
    }).localDshHost?.platformWorkspaceId
    const stored = this.selection.getSnapshot()
    const saved = platformWorkspaceId === undefined || stored.sessionId?.startsWith(platformWorkspaceId + ':') === true
      ? stored : {}
    if (platformWorkspaceId !== undefined) {
      workspaces = { ...workspaces, items: workspaces.items.filter(item => item.workspaceId === platformWorkspaceId) }
    }`)
        return replaceOnce(text, '    if (target === undefined && workspaces.items.length === 0 && sessions.ids.length === 0) {',
          '    if (platformWorkspaceId === undefined && target === undefined && workspaces.items.length === 0 && sessions.ids.length === 0) {')
      }
      if (file === 'packages/client/ui-conversation/src/client/skeleton/EmptyHero.tsx') {
        return replaceOnce(readFileSync(id, 'utf8'), '<div className={css.headline}>',
          `<div className={css.headline} {...('localDshHost' in globalThis ? { 'data-local-hero-placeholder': '', 'aria-hidden': true, style: { visibility: 'hidden', pointerEvents: 'none' } } : {})}>`)
      }
      if (file === 'packages/client/ui-conversation/src/client/apply.ts') {
        let text = replaceOnce(readFileSync(id, 'utf8'), "if (!ctx.configForms.developerTools.enabled.getSnapshot() && entry.options.id === TRAJECTORY_VIEW_ID) continue",
          "if (!('localDshHost' in globalThis) && !ctx.configForms.developerTools.enabled.getSnapshot() && entry.options.id === TRAJECTORY_VIEW_ID) continue")
        text = replaceOnce(text, 'export function apply(ctx: Context, config: Config = Config({})): void {', `export function apply(ctx: Context, config: Config = Config({})): void {
  let buildSidebar
  if ('localDshHost' in globalThis) ctx.inject(['sidebarRight'], scope => {
    buildSidebar = scope.sidebarRight
    scope.effect(() => () => { buildSidebar = undefined }, 'session build sidebar')
  })`)
        return replaceOnce(text, '      selectWorkspace: workspaceId => workspaceNavigation.openWorkspace', `      openLocalBuildDetails: (operationId, restoreBuildFocus) => {
        const sidebar = buildSidebar
        if (sidebar?.mounted.getSnapshot() !== sessionId) return
        sidebar.openResource(${JSON.stringify(buildDetailAddress)} + encodeURIComponent(operationId), {
          kind: ${JSON.stringify(buildDetailKind)}, destination: 'sidebar', params: { restoreBuildFocus },
        })
      },
      selectWorkspace: workspaceId => workspaceNavigation.openWorkspace`)
      }
      if (file === 'packages/client/ui-sidebar-right/src/client/index.ts') {
        let text = `import { jsx as buildJsx } from 'react/jsx-runtime'\nimport { BuildDetailPanel } from ${JSON.stringify(normalize(buildDock))}\n${readFileSync(id, 'utf8')}`
        text = replaceOnce(text, '    const disposeTypes = [tabs.register(guideDefinition(t))]', `    const disposeTypes = [tabs.register(guideDefinition(t))]
    if ('localDshHost' in globalThis) disposeTypes.push(tabs.register({
      id: ${JSON.stringify(buildDetailKind)}, kind: ${JSON.stringify(buildDetailKind)}, keepMounted: true,
      patterns: [${JSON.stringify(`${buildDetailAddress}*`)}], title: () => '构建详情',
    }))`)
        text = replaceOnce(text, '    const disposeExpand =', `    const disposeBuildDetails = 'localDshHost' in globalThis ? [
      ctx.slots.inject('sidebar.right.pane.tab', () => ctx.slots.register({
        name: 'sidebar.right.pane.tab', key: ${JSON.stringify(buildDetailKind)},
      }, function BuildDetailsTab({ sessionId, useTabInfo }) {
        const { tab } = useTabInfo()
        const operationId = decodeURIComponent(tab.contentId.slice(${buildDetailAddress.length}))
        return buildJsx(BuildDetailPanel, {
          sessionId, operationId, visible: tab.visible, close: tab.actions.close,
          openRevision: tab.navigation.revision,
        }, operationId)
      })),
      controller.registerCloseHandler(${JSON.stringify(buildDetailKind)}, (sessionId, tab) => {
        const { params } = controller.tabDomain.occurrence(sessionId, tab).navigation.getSnapshot()
        if (params?.restoreBuildFocus === undefined) return
        requestAnimationFrame(() => {
          if (controller.mounted.getSnapshot() === sessionId) params.restoreBuildFocus()
        })
      }),
    ] : []
    const disposeExpand =`)
        return replaceOnce(text, '      disposeExpand()', '      for (const dispose of disposeBuildDetails) dispose()\n      disposeExpand()')
      }
      if (file === 'packages/client/ui-sidebar-right/src/client/shell/SidebarRight.tsx') {
        let text = readFileSync(id, 'utf8')
        text = replaceOnce(text, "  const fullscreen = autoFullscreen || surface?.layout.mode === 'fullscreen'", `  const buildDetailShown = shown && dockPaneIds(surface.layout).some(paneId => {
    const pane = surface.layout.nodes[paneId]
    return pane?.kind === 'pane' && surface.layout.tabs[pane.activeTabId]?.kind === ${JSON.stringify(buildDetailKind)}
  })
  const buildDetailInMain = buildDetailShown && viewportWidth <= ${buildDetailMainWidth}
  const fullscreen = !buildDetailShown && (autoFullscreen || surface?.layout.mode === 'fullscreen')`)
        text = replaceOnce(text, 'const track = shown && !autoFullscreen', 'const track = shown && !autoFullscreen && !buildDetailInMain')
        text = replaceOnce(text, 'if (shown && !fullscreen && !canShow) actions.setExpanded(sessionId, false)\n  }, [actions, sessionId, shown, fullscreen, canShow])',
          'if (shown && !fullscreen && !canShow && !buildDetailInMain) actions.setExpanded(sessionId, false)\n  }, [actions, sessionId, shown, fullscreen, canShow, buildDetailInMain])')
        text = replaceOnce(text, 'width: number; panelRef: RefObject<HTMLDivElement>', 'width: number; panelRef: RefObject<HTMLDivElement>; buildDetailInMain: boolean; buildDetailShown: boolean')
        text = replaceOnce(text, '      data-sidebar-right-open={expanded || undefined}', `      data-build-detail-shown={panel.buildDetailShown || undefined}
      data-build-detail-in-main={panel.buildDetailInMain || undefined}
      data-sidebar-right-open={expanded || undefined}`)
        return replaceOnce(text, '<SidebarPanel {...panel} width={width} panelRef={panelRef} />',
          '<SidebarPanel {...panel} width={width} panelRef={panelRef} buildDetailInMain={buildDetailInMain} buildDetailShown={buildDetailShown} />')
      }
      if (file === 'packages/client/ui-layout/src/client/columns.ts') {
        return replaceOnce(readFileSync(id, 'utf8'), 'SIDEBAR_AUTO_COLLAPSE = 1024', "SIDEBAR_AUTO_COLLAPSE = 'localDshHost' in globalThis ? 1025 : 1024")
      }
      if (file === 'packages/client/ui-layout/src/client/AppFrame.tsx') {
        let text = replaceOnce(readFileSync(id, 'utf8'), '  const layoutInfo = useStore(state => state.layoutInfo)', `  const studioDesktop = window.localDshHost?.studioDesktop === true
  const studioConversation = usePanelInfo(info => info.activePanelId === null)
  const platformActive = usePanelInfo(info => info.activePanelId === ${JSON.stringify(platformPanel)})
  const layoutInfo = useStore(state => state.layoutInfo)`)
        text = replaceOnce(text, "left: number; onStart: () => void;", "left: number | string; onStart: () => void;")
        text = replaceOnce(text, '      data-sidebar-collapsed={sidebarCollapsed || undefined}', `      data-studio-frame={studioDesktop || undefined}
      data-sidebar-collapsed={sidebarCollapsed || undefined}`)
        text = replaceOnce(text, '        gridTemplateColumns:', `        '--local-build-navigation-width': drawer ? '0px' : Math.max(SIDEBAR_COLLAPSED, cols.sidebar) + 'px',
        gridTemplateColumns:`)
        // A selected Build tab takes the center track at narrow widths without unmounting its conversation.
        text = replaceOnce(text, '      <DocumentTitle', `      {'localDshHost' in globalThis && <style>{[
        '.' + css.frame + ':not([data-studio-frame]):has([data-build-detail-in-main]){grid-template-columns:var(--local-build-navigation-width) minmax(0,1fr) 0px!important;transition:none}',
        '.' + css.frame + ':not([data-studio-frame]):has([data-build-detail-in-main]) .' + css.centerCol + '{visibility:hidden;interactivity:inert}',
        '.' + css.frame + ':not([data-studio-frame]):has([data-build-detail-in-main]) .' + css.rightbarCol + '{grid-column:2 / 4}',
        '[data-build-detail-in-main]{width:100%!important;--dsh-sidebar-width:100%!important}',
        '[data-build-detail-in-main] [data-build-close-label], [data-build-detail-shown] [data-sidebar-right-mode]{display:none}',
        '[data-build-detail-in-main] [data-build-back-label]{display:inline!important}',
      ].join('\\n')}</style>}
      <DocumentTitle`)
        // Give the platform the session seats while keeping its navigation mounted.
        const seatStart = '      {drawer && <div className={css.drawerMask}'
        const frameEnd = '    </div>\n  )\n}'
        const start = text.indexOf(seatStart)
        const end = text.lastIndexOf(frameEnd)
        if (start < 0 || end <= start) throw new Error('DSH desktop layout seats not found')
        const original = text.slice(start, end).trimEnd()
        return `import { StudioDesktopPage, StudioSessionPane } from ${JSON.stringify(normalize(studioDesktopPage))}\n${text.slice(0, start)}      {studioDesktop
        ? <StudioDesktopPage page={renderSlot('main', {
            studioConversation,
            studioPanel: platformActive ? null : <StudioSessionPane
            inspectorWidth={rightbarMax}
            conversation={main}
            inspector={<RightbarColumn inert={false}>
              {renderSlot('rightbar', { width: normal.rightbar, viewportWidth: viewport, canShow: normal.rightbar > 0 })}
            </RightbarColumn>}
            bottom={<div className={css.bottomRow} data-shell-bottom>
              {renderSlot('shell.bottom', {})}
            </div>}
            controls={layoutInfo.rightbarShown && !layoutInfo.rightbarFullscreen && rightbarMax > 0 && (
              <DragHandle side="rightbar" left={'calc(100% - ' + rightbarMax + 'px)'} onStart={onRightbarStart} onDrag={onRightbarDrag} onEnd={onDragEnd} />
            )}
          /> }, { entryKey: ${JSON.stringify(platformPanel)} })}
          overlays={<div className={css.overlayLayer} data-shell-overlay>{overlays}</div>} />
        : <>\n${original}\n        </>}
${text.slice(end)}`
      }
      if (file === 'packages/client/ui-sidebar/src/client/SidebarRoot.tsx') {
        // Windows normally uses only its caption controls when collapsed. Expose the existing panel rail in this layout.
        return replaceOnce(readFileSync(id, 'utf8'), '      {darwinDesktop && <div className={css.topStrip}', `      {windowsTitlebar && 'localDshHost' in globalThis && <style>{[
        css.panelList, css.regionArea, css.footArea,
      ].map(group => 'html[data-windows-titlebar]:has([data-build-detail-in-main]) .' + css.root + '.' + css.collapsed + ' .' + group).join(',') + '{display:flex}'}</style>}
      {darwinDesktop && <div className={css.topStrip}`)
      }
      if (file === 'packages/client/ui-entry-customization/src/client/EntryMenuContent.tsx') {
        let text = readFileSync(id, 'utf8')
        text = replaceOnce(text, '<MenuItemButton icon={<IconPlusOutlineRegular size={16} />} separatorBefore={!browsable && moreEntries.length > 0}',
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
        return replaceOnce(readFileSync(id, 'utf8'), 'entries={moreTabs.map(viewTab => ({', "entries={('localDshHost' in globalThis && moreTabs.length === 0 ? tabs : moreTabs).map(viewTab => ({")
      }
      if (file === 'packages/client/ui-permission-presets/src/client/PermissionSelect.tsx') {
        return replaceOnce(readFileSync(id, 'utf8'), ": t('confirm.description')", ": 'localDshHost' in globalThis ? '命令将以当前用户权限直接运行，无需逐次审批；无 OS 文件隔离，可修改工作区外文件。文件编辑工具仍限制在当前工作区；回复期间切换将在下一轮应用。' : t('confirm.description')")
      }
      if (file === 'packages/experimental/client-ui-stats/src/client/stats-fold.ts') return localStatsSource(readFileSync(id, 'utf8'))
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
        return replaceOnce(readFileSync(id, 'utf8'), 'export function apply(ctx: ClientContext): void {', `export function apply(ctx: ClientContext): void {
  if ('localDshHost' in globalThis) return`)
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
        const text = replaceOnce(readFileSync(id, 'utf8'), 'iconUrl: appId => `${OPEN_IN_APP_ICON_PREFIX_ROUTE}/${appId}`',
          'iconUrl: appId => (globalThis as any).__DSH_NATIVE_OPEN__?.icon(appId) ?? `${OPEN_IN_APP_ICON_PREFIX_ROUTE}/${appId}`')
        return replaceOnce(text, "  ctx.slots.inject('sidebar.right.tab.files.actions'", `  if ('localDshHost' in globalThis) ctx.slots.inject('conversation.session.header.utilities', () => ctx.slots.register({
    name: 'conversation.session.header.utilities', id: 'open-in-app', order: -10, locale: NS,
    inject: (sessionId) => ({ ...directoryInjected(), absolutePath: ctx.sessions.list.getSnapshot().byId[sessionId]?.cwd ?? '' }),
  }, OpenInAppAction))
  ctx.slots.inject('sidebar.right.tab.files.actions'`)
      }
      if (file === 'packages/client/ui-workspace/src/client/rows/Rows.tsx') {
        let text = readFileSync(id, 'utf8')
        for (const name of ['timeLabel', 'hoverTimeLabel']) text = replaceOnce(text,
          `function ${name}(updatedAt: number, now: number, t: RowTranslate): string {`,
          `function ${name}(updatedAt: number, now: number, t: RowTranslate): string {\n  if (!Number.isFinite(updatedAt) || updatedAt <= 0) return ''`)
        return replaceOnce(text, 'function createdLabel(createdAt: number, t: RowTranslate): string {',
          "function createdLabel(createdAt: number, t: RowTranslate): string {\n  if (!Number.isFinite(createdAt) || createdAt <= 0) return ''")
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
      if (file === 'packages/client/ui-conversation/src/client/skeleton/ConversationContent.tsx') {
        let text = replaceOnce(readFileSync(id, 'utf8'), 'function ConversationContent(props: ConversationContentProps)',
          'function ConversationContent(props: ConversationContentProps & { openLocalBuildDetails?: OpenBuildDetails })')
        text = replaceOnce(text, '      {/* The frame wraps the scroll body', `      {props.variant === 'main' && sessionId !== undefined && props.openLocalBuildDetails !== undefined && 'localDshHost' in globalThis
        ? <BuildDock key={sessionId} sessionId={sessionId} openDetails={props.openLocalBuildDetails} /> : null}
      {/* The frame wraps the scroll body`)
        return `import { BuildDock, type OpenBuildDetails } from ${JSON.stringify(normalize(buildDock))}\n${text}`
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
        if (!sourcePaths.has(path) && !path.includes('/node_modules/') && !firstPartyInputs.has(normalize(id))) throw new Error(`Unlisted DSH build input ${path}`)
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
