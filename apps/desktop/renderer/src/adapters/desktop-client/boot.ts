import { createDshTransport, type LocalDshBridge } from './transport'
import { createLiveCommandOutputSource, type LiveCommandOutputSource } from './live-command-output'
import { createLiveContextPressure, type LiveContextPressure } from './live-context-pressure'
import { createLiveSubagentStatusSource, type LiveSubagentStatusSource } from './live-subagent-status'
import { nativeOpenTransport } from './native-open'
import { createNotificationObserver } from './notifications'
import { createRecordContentController, mountRecordContentReader, presentMcuEvidence, recordContentOmitted, recordContentRef,
  subagentTaskContent, type McuEvidenceTranslate } from './record-content'
import { mountMcuEvidencePreview } from './mcu-evidence-preview'

const page = window as unknown as {
  localDshHost?: LocalDshBridge
  __DSH_TRANSPORT__?: { ownsHost: true; rpc: ReturnType<typeof createDshTransport>['rpc'] }
  __DSH_MODELS_ONBOARDING__?: { credentialOnboarding: false }
  __DSH_COMMAND_OUTPUT__?: LiveCommandOutputSource
  __DSH_CONTEXT_PRESSURE__?: LiveContextPressure
  __DSH_SUBAGENT_STATUS__?: LiveSubagentStatusSource
  __DSH_FILE_UPLOAD__?: { fetch: ReturnType<typeof createDshTransport>['uploadFetch'] }
  __DSH_NATIVE_OPEN__?: ReturnType<typeof nativeOpenTransport>
  __DSH_SESSION_EXPORT__?: { fetch: ReturnType<typeof createDshTransport>['exportFetch']; save: ReturnType<typeof createDshTransport>['saveExport'] }
  __DSH_RECORD_CONTENT__?: { visible(value: unknown): boolean; open(value: unknown, seq?: number): Promise<void>; subagentTask: typeof subagentTaskContent;
    mcuEvidence(value: unknown, translate: McuEvidenceTranslate): ReturnType<typeof presentMcuEvidence>; openMcuEvidence(sessionId: string, value: unknown): Promise<void>;
    previewMcuEvidence(sessionId: string, messageId: string, translate: McuEvidenceTranslate): void }
}
if (page.localDshHost === undefined) throw new Error('本地桌面 Host 桥未加载。')
const commandOutput = createLiveCommandOutputSource()
page.__DSH_COMMAND_OUTPUT__ = commandOutput
const contextPressure = createLiveContextPressure()
page.__DSH_CONTEXT_PRESSURE__ = contextPressure
const subagentStatus = createLiveSubagentStatusSource()
page.__DSH_SUBAGENT_STATUS__ = subagentStatus
let latestContext: import('@agent-desktop/desktop-protocol').CodingActionContext | undefined
let closeEvidencePreview: (() => void) | undefined
let permissionNoticeKey: string | undefined
let dismissedPermissionNoticeKey: string | undefined
let permissionNoticeElement: HTMLElement | undefined

function updatePermissionNotice(view: import('@agent-desktop/desktop-protocol').DesktopView): void {
  const coding = view.snapshot?.coding
  const text = view.connection === 'connected' ? coding?.permissionNotice : undefined
  const hostInstanceId = view.hostInstanceId
  if (text === undefined || coding === undefined || hostInstanceId === undefined) {
    permissionNoticeElement?.remove()
    permissionNoticeElement = undefined
    permissionNoticeKey = undefined
    return
  }
  const key = `${hostInstanceId}:${coding.workspaceId}:${coding.sessionId}:${text}`
  if (key === permissionNoticeKey || key === dismissedPermissionNoticeKey) return
  permissionNoticeElement?.remove()
  const notice = document.createElement('section')
  notice.dataset.permissionMigrationNotice = ''
  notice.setAttribute('role', 'status')
  notice.setAttribute('aria-live', 'polite')
  notice.style.cssText = 'position:fixed;z-index:10000;top:12px;left:50%;transform:translateX(-50%);display:flex;align-items:center;gap:16px;max-width:calc(100vw - 24px);padding:12px 14px;background:#fff8e8;color:#563b13;border:1px solid #d8b266;border-left:4px solid #b36a00;border-radius:4px;box-shadow:0 4px 16px #0002;font:13px/1.45 system-ui,sans-serif'
  const message = document.createElement('span')
  message.textContent = text
  const close = document.createElement('button')
  close.type = 'button'
  close.setAttribute('aria-label', '关闭权限迁移提示')
  close.textContent = '关闭'
  close.style.cssText = 'flex:none;border:0;background:transparent;color:inherit;padding:4px 6px;cursor:pointer;font:inherit'
  close.addEventListener('click', () => {
    dismissedPermissionNoticeKey = key
    notice.remove()
    permissionNoticeElement = undefined
  })
  notice.append(message, close)
  document.body.append(notice)
  permissionNoticeElement = notice
  permissionNoticeKey = key
}

page.__DSH_NATIVE_OPEN__ = nativeOpenTransport(page.localDshHost, () => latestContext)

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
  const previous = JSON.stringify(latestContext)
  const coding = view.snapshot?.coding
  latestContext = view.connection === 'connected' && view.hostInstanceId !== undefined && coding !== undefined
    ? { hostInstanceId: view.hostInstanceId, workspaceId: coding.workspaceId, sessionId: coding.sessionId } : undefined
  if (previous !== JSON.stringify(latestContext)) { closeEvidencePreview?.(); closeEvidencePreview = undefined }
  recordContent.setContext(latestContext === undefined ? undefined : JSON.stringify(latestContext))
  commandOutput.accept(view)
  contextPressure.accept(view)
  subagentStatus.accept(view)
  updatePermissionNotice(view)
  for (const event of notificationObserver.observe(view)) {
    void page.localDshHost?.notifications?.({ op: 'event', event })?.catch(() => undefined)
  }
})
page.__DSH_TRANSPORT__ = { ownsHost: true, rpc: transport.rpc }
page.__DSH_FILE_UPLOAD__ = { fetch: transport.uploadFetch }
page.__DSH_SESSION_EXPORT__ = { fetch: transport.exportFetch, save: transport.saveExport }
page.__DSH_MODELS_ONBOARDING__ = { credentialOnboarding: false }
page.__DSH_RECORD_CONTENT__ = {
  subagentTask: subagentTaskContent,
  mcuEvidence(value, translate) {
    return latestContext === undefined ? [] : presentMcuEvidence(value, latestContext.sessionId, translate)
  },
  async openMcuEvidence(sessionId, value) {
    if (latestContext?.sessionId === sessionId) await page.__DSH_RECORD_CONTENT__?.open(value)
  },
  previewMcuEvidence(sessionId, messageId, translate) {
    const context = latestContext
    const request = page.localDshHost?.mcuEvidence
    if (context?.sessionId !== sessionId || request === undefined) return
    closeEvidencePreview?.()
    const key = JSON.stringify(context)
    closeEvidencePreview = mountMcuEvidencePreview(request, context, messageId, () => key === JSON.stringify(latestContext), translate)
  },
  visible(value) {
    return recordContentOmitted(value)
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
window.addEventListener('pagehide', () => { recordContent.close(); unmountRecordContent(); transport.dispose() }, { once: true })
