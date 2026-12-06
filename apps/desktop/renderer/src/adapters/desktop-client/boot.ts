import { createDshTransport, type LocalDshBridge } from './transport'
import { createLiveCommandOutputSource, type LiveCommandOutputSource } from './live-command-output'
import { createLiveContextPressure, type LiveContextPressure } from './live-context-pressure'
import { createLiveSubagentStatusSource, type LiveSubagentStatusSource } from './live-subagent-status'
import { nativeOpenTransport } from './native-open'
import { createNotificationObserver } from './notifications'
import { createRecordContentController, mountRecordContentReader, readPromptTemplateBody, recordContentOmitted, recordContentRef,
  subagentTaskContent } from './record-content'
import { createTurnChangesFetch } from './turn-changes-fetch'
import { createTerminalLocationResolver } from './terminal-diagnostics'
import { createPresentedFileAccess } from './presented-files'
import { dshSessionId } from './session-id'
import { createSessionNotices } from './session-notices'
import type { PromptTemplateMessageSource } from '../../mcu/PromptTemplateEditor'

const page = window as unknown as {
  localDshHost?: LocalDshBridge
  mcuDesktop?: { mcu?: { listFonts?: () => Promise<readonly string[]> } }
  __DSH_TRANSPORT__?: { ownsHost: true; rpc: ReturnType<typeof createDshTransport>['rpc'] }
  __DSH_MODELS_ONBOARDING__?: { credentialOnboarding: false }
  __DSH_COMMAND_OUTPUT__?: LiveCommandOutputSource
  __DSH_CONTEXT_PRESSURE__?: LiveContextPressure
  __DSH_SUBAGENT_STATUS__?: LiveSubagentStatusSource
  __DSH_FILE_UPLOAD__?: {
    fetch: ReturnType<typeof createDshTransport>['uploadFetch']
    draftScope: ReturnType<typeof createDshTransport>['attachmentDraftScope']
  }
  __DSH_NATIVE_OPEN__?: ReturnType<typeof nativeOpenTransport>
  __DSH_TERMINAL_LOCATION__?: ReturnType<typeof createTerminalLocationResolver>['run']
  __DSH_PRESENTED_FILE__?: ReturnType<typeof createPresentedFileAccess>
  __DSH_SESSION_EXPORT__?: { fetch: ReturnType<typeof createDshTransport>['exportFetch']; save: ReturnType<typeof createDshTransport>['saveExport'] }
  __DSH_RECORD_CONTENT__?: PromptTemplateMessageSource & { open(value: unknown, seq?: number): Promise<void>;
    subagentTask: typeof subagentTaskContent }
}
if (page.localDshHost === undefined) throw new Error('本地桌面 Host 桥未加载。')
const userTerminal = page.localDshHost.userTerminal
const terminalLocations = createTerminalLocationResolver(userTerminal === undefined ? undefined : request => userTerminal({ ...request }))
page.__DSH_TERMINAL_LOCATION__ = terminalLocations.run
page.__DSH_PRESENTED_FILE__ = createPresentedFileAccess(page.localDshHost)
// The changed-files card and review tab fetch `api/changes.*`; serve those
// reads from the authenticated local bridge before the page CSP sees a network
// request. Every other URL keeps the original fetch.
const nativeFetch = globalThis.fetch.bind(globalThis)
const turnChangesFetch = createTurnChangesFetch(page.localDshHost)
globalThis.fetch = async (input, init) => (await turnChangesFetch(input, init)) ?? nativeFetch(input, init)
const commandOutput = createLiveCommandOutputSource()
page.__DSH_COMMAND_OUTPUT__ = commandOutput
const contextPressure = createLiveContextPressure()
page.__DSH_CONTEXT_PRESSURE__ = contextPressure
const subagentStatus = createLiveSubagentStatusSource()
page.__DSH_SUBAGENT_STATUS__ = subagentStatus
let latestContext: import('@mcustudio/desktop-protocol').CodingActionContext | undefined
let contextRevision = 0
const contextListeners = new Set<() => void>()
const updateSessionNotices = createSessionNotices(document)

/** 输入框增长高度与 DSH 的 --dsh-composer-text-max-height 对齐。 */
const COMPOSER_HEIGHT: Record<'compact' | 'roomy' | 'half-chat', string> = {
  compact: '120px',
  roomy: '224px',
  'half-chat': '336px',
}

async function applyLocalPreferences(): Promise<void> {
  let preferences: Awaited<ReturnType<NonNullable<LocalDshBridge['getPreferences']>>> | undefined
  try {
    preferences = await page.localDshHost?.getPreferences?.()
  } catch {
    preferences = undefined
  }
  const size = preferences?.uiChat?.composerSize ?? 'half-chat'
  document.documentElement.style.setProperty('--dsh-composer-text-max-height', COMPOSER_HEIGHT[size])
}

void applyLocalPreferences()
window.addEventListener('mcu:preferences-changed', () => { void applyLocalPreferences() })

const notificationObserver = createNotificationObserver()
let recordContentRequest = 0
const recordContent = createRecordContentController((ref, offset, revision) => transport.readRecordContent(ref, offset, revision))
const unmountRecordContent = mountRecordContentReader(recordContent, async text => {
  if (!await page.localDshHost?.writeClipboard?.(text)) throw new Error('复制失败')
})

const transport = createDshTransport(page.localDshHost, (view) => {
  const before = JSON.stringify(latestContext)
  const coding = view.snapshot?.coding
  latestContext = view.connection === 'connected' && view.hostInstanceId !== undefined && coding !== undefined
    ? { hostInstanceId: view.hostInstanceId, workspaceId: coding.workspaceId, sessionId: coding.sessionId } : undefined
  if (before !== JSON.stringify(latestContext)) {
    contextRevision += 1
    for (const notify of contextListeners) notify()
  }
  terminalLocations.setContext(latestContext)
  recordContent.setContext(latestContext === undefined ? undefined : JSON.stringify(latestContext))
  commandOutput.accept(view)
  contextPressure.accept(view)
  subagentStatus.accept(view)
  updateSessionNotices(view)
  for (const event of notificationObserver.observe(view)) {
    void page.localDshHost?.notifications?.({ op: 'event', event })?.catch(() => undefined)
  }
})
page.__DSH_TRANSPORT__ = { ownsHost: true, rpc: transport.rpc }
page.__DSH_NATIVE_OPEN__ = nativeOpenTransport(page.localDshHost, () => latestContext, transport.rpc)
page.__DSH_FILE_UPLOAD__ = { fetch: transport.uploadFetch, draftScope: transport.attachmentDraftScope }
page.__DSH_SESSION_EXPORT__ = { fetch: transport.exportFetch, save: transport.saveExport }
page.__DSH_MODELS_ONBOARDING__ = { credentialOnboarding: false }
page.__DSH_RECORD_CONTENT__ = {
  subagentTask: subagentTaskContent,
  subscribeContext(listener) {
    contextListeners.add(listener)
    return () => { contextListeners.delete(listener) }
  },
  activeContext(sessionId) {
    if (latestContext !== undefined && dshSessionId(latestContext.workspaceId, latestContext.sessionId) === sessionId) return contextRevision
    return undefined
  },
  visible(value) {
    return recordContentOmitted(value)
  },
  async userText(value, seq, sessionId, context) {
    const requireActive = () => {
      if (latestContext === undefined || page.__DSH_RECORD_CONTENT__?.activeContext(sessionId) !== context) throw new Error('会话已切换。')
      return latestContext
    }
    const expected = requireActive()
    const ref = recordContentRef(value) ?? await transport.resolveRecordContentRef(seq, expected)
    if (ref === undefined || ref.seq !== seq) throw new Error('此消息没有可读取的完整正文。')
    const body = await readPromptTemplateBody(ref, (item, offset, revision) => {
      requireActive()
      return transport.readRecordContent(item, offset, revision, true, expected)
    })
    requireActive()
    return body
  },
  async open(value, seq) {
    const request = ++recordContentRequest
    const context = JSON.stringify(latestContext)
    try {
      let ref = recordContentRef(value)
      if (ref === undefined && Number.isSafeInteger(seq)) ref = await transport.resolveRecordContentRef(seq!)
      if (request !== recordContentRequest || context !== JSON.stringify(latestContext)) return
      if (ref === undefined) { recordContent.fail(new Error('此记录没有可读取的完整内容。')); return }
      await recordContent.open(ref)
    } catch (error) {
      if (request === recordContentRequest && context === JSON.stringify(latestContext)) recordContent.fail(error)
    }
  },
}
// 字体选择器：把本机字体族注入全局，供设置页字体输入的下拉建议（datalist）使用。
void (async () => {
  try {
    const fonts = await page.mcuDesktop?.mcu?.listFonts?.()
    if (Array.isArray(fonts) && fonts.length > 0) {
      (window as unknown as { __MCU_FONT_FAMILIES__?: readonly string[] }).__MCU_FONT_FAMILIES__ = fonts
    }
  } catch { /* 字体列表可选，失败不影响其它功能 */ }
})()

window.addEventListener('pagehide', () => { recordContent.close(); unmountRecordContent(); transport.dispose() }, { once: true })
