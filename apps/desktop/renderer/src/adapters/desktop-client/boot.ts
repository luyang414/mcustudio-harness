import { createDshTransport, type LocalDshBridge } from './transport'
import { createLiveCommandOutputSource, type LiveCommandOutputSource } from './live-command-output'
import { createLiveContextPressure, type LiveContextPressure } from './live-context-pressure'
import { nativeOpenTransport } from './native-open'

const page = window as unknown as {
  localDshHost?: LocalDshBridge
  __DSH_TRANSPORT__?: { ownsHost: true; rpc: ReturnType<typeof createDshTransport>['rpc'] }
  __DSH_MODELS_ONBOARDING__?: { credentialOnboarding: false }
  __DSH_COMMAND_OUTPUT__?: LiveCommandOutputSource
  __DSH_CONTEXT_PRESSURE__?: LiveContextPressure
  __DSH_FILE_UPLOAD__?: { fetch: ReturnType<typeof createDshTransport>['uploadFetch'] }
  __DSH_NATIVE_OPEN__?: ReturnType<typeof nativeOpenTransport>
}
if (page.localDshHost === undefined) throw new Error('本地 DSH Host 桥未加载。')
const commandOutput = createLiveCommandOutputSource()
page.__DSH_COMMAND_OUTPUT__ = commandOutput
const contextPressure = createLiveContextPressure()
page.__DSH_CONTEXT_PRESSURE__ = contextPressure
let latestContext: import('@agent-desktop/desktop-protocol').CodingActionContext | undefined
page.__DSH_NATIVE_OPEN__ = nativeOpenTransport(page.localDshHost, () => latestContext)

const transport = createDshTransport(page.localDshHost, (view) => {
  const coding = view.snapshot?.coding
  latestContext = view.connection === 'connected' && view.hostInstanceId !== undefined && coding !== undefined
    ? { hostInstanceId: view.hostInstanceId, workspaceId: coding.workspaceId, sessionId: coding.sessionId } : undefined
  commandOutput.accept(view)
  contextPressure.accept(view)
})
page.__DSH_TRANSPORT__ = { ownsHost: true, rpc: transport.rpc }
page.__DSH_FILE_UPLOAD__ = { fetch: transport.uploadFetch }
page.__DSH_MODELS_ONBOARDING__ = { credentialOnboarding: false }
window.addEventListener('pagehide', () => transport.dispose(), { once: true })
