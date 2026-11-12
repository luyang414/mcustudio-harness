import { ATTACHMENT_LIMITS, MAX_WORKSPACE_LINES, commandGoModel, matchesCodingContext, parseHostParams, type CodingAction, type CodingActionContext,
  type CodingActionResult, type CodingAttachmentError, type CodingAttachmentRequest, type CodingAttachmentResult,
  type CodingView, type CodingWorkspaceSummary, type DesktopView, type WorkspaceFileRequest, type WorkspaceFileResult } from '@agent-desktop/desktop-protocol'
import { bindDesktopView } from './binding'
import { SessionJournal, sessionProjection, forkSourceAt } from './projection'
import { dshSessionId } from './session-id'
import { terminalCall, terminalGrants, terminalStream } from './terminal'
import { commandLabel } from './tool-presentation'
import { permissionOptions } from './permissions'

export interface LocalDshBridge {
  writeClipboard?(text: string): Promise<boolean>
  nativeOpen?(input: Record<string, unknown>): Promise<unknown>
  setCommandGoCredential?(value: string, context: CodingActionContext): Promise<boolean>
  userTerminal?(request: Record<string, unknown>): Promise<unknown>
  getView(): Promise<DesktopView>
  onView(listener: (view: DesktopView) => void): () => void
  codingAction(action: CodingAction): Promise<CodingActionResult>
  codingAttachment?(input: CodingAttachmentRequest): Promise<CodingAttachmentResult>
  workspaceFiles?(input: WorkspaceFileRequest): Promise<WorkspaceFileResult>
  listWorkspaces?(): Promise<readonly CodingWorkspaceSummary[]>
  pickWorkspace?(context: CodingActionContext): Promise<string | null>
  openWorkspace?(input: { context: CodingActionContext; path?: string; workspaceId?: string }): Promise<{ workspaceId: string }>
}

type RecordValue = Record<string, unknown>
type LiveView = { view: DesktopView; coding: CodingView; context: CodingActionContext; sessionId: string }
const record = (value: unknown): RecordValue | undefined => typeof value === 'object' && value !== null && !Array.isArray(value) ? value as RecordValue : undefined
const success = (value: unknown) => ({ ok: true as const, value })
const failure = (message: string) => ({ ok: false as const, error: { code: 'gateway/internal', message, details: {} } })
const unavailable = () => failure('此功能尚未接入本地 Host。')
const attachmentFailure = (reason: CodingAttachmentError) => {
  if (reason === 'TEXT_ATTACHMENT_INVALID') return failure('仅支持有效的 UTF-8 文本文件。')
  if (reason === 'TEXT_ATTACHMENT_TOO_LARGE') return failure('文本附件每个最多 32 KiB，每条消息合计最多 64 KiB。')
  if (reason === 'TOO_MANY_ATTACHMENTS') return failure('每条消息最多 4 个附件。')
  return { ok: false as const, error: { code: 'session/attachment-invalid', message: '附件未被 Host 接受。', details: { reason } } }
}
const streamLost = () => Object.assign(new Error('本地 Host 已断开。'), { dshRemoteStreamFailure: { kind: 'carrier' } })
const streamDenied = () => Object.assign(new Error('当前会话不可用。'), { dshRemoteStreamFailure: { kind: 'remote', code: 'gateway/internal', details: {} } })

function pollDelay(signal: AbortSignal): Promise<void> {
  return new Promise(resolve => {
    if (signal.aborted) { resolve(); return }
    const done = () => { clearTimeout(timer); signal.removeEventListener('abort', done); resolve() }
    const timer = setTimeout(done, 1_000)
    signal.addEventListener('abort', done, { once: true })
  })
}

function requestOf(payload: unknown): RecordValue {
  const args = record(payload)?.['args']
  if (Array.isArray(args)) return record(args[0]) ?? {}
  return record(record(args)?.['request']) ?? record(args) ?? {}
}

function liveView(view: DesktopView | undefined): LiveView | undefined {
  const coding = view?.snapshot?.coding
  const hostInstanceId = view?.hostInstanceId
  if (view?.connection !== 'connected' || coding === undefined || hostInstanceId === undefined) return undefined
  return { view, coding, context: { hostInstanceId, workspaceId: coding.workspaceId, sessionId: coding.sessionId },
    sessionId: dshSessionId(coding.workspaceId, coding.sessionId) }
}

function sessionRows(coding: CodingView) {
  const active = coding.sessionId
  return (coding.sessions ?? [{ id: active, name: '当前会话' }]).map(({ id, name, blank, createdAt, updatedAt }) => ({
    sessionId: dshSessionId(coding.workspaceId, id), cwd: coding.workspaceRoot, blank: id === active && coding.messages.length === 0,
    updatedAt: Math.max(updatedAt ?? createdAt ?? 0, id === active ? coding.messages.at(-1)?.timestamp ?? 0 : 0),
    ...(id === active ? {} : { blank: blank ?? false }),
    running: id === active && coding.activeTurnId !== undefined,
    projections: id === active
      ? { kind: 'sequenced', ...sessionProjection(coding) }
      : { kind: 'cached', values: { title: name } },
  }))
}

function workspace(coding: CodingView) {
  const path = coding.workspaceRoot
  const createdAt = Math.min(...(coding.sessions ?? []).flatMap(row => row.createdAt === undefined ? [] : [row.createdAt]))
  const updatedAt = Math.max(...sessionRows(coding).map(row => row.updatedAt))
  return { workspaceId: coding.workspaceId, path, title: path.split(/[\\/]/u).filter(Boolean).at(-1) ?? path,
    sessionIds: sessionRows(coding).map(({ sessionId }) => sessionId),
    createdAt: new Date(Number.isFinite(createdAt) ? createdAt : updatedAt).toISOString(), updatedAt: new Date(updatedAt).toISOString() }
}

function modelCatalog(coding: CodingView) {
  const model = coding.model
  if (model?.configured !== true) return { default: { provider: 'local-unconfigured', model: 'unconfigured' }, routableProviders: [], groups: [], failures: [] }
  return { default: { provider: model.providerId, model: model.modelId }, routableProviders: [model.providerId],
    groups: [{ id: model.providerId, name: model.providerId === commandGoModel.providerId ? commandGoModel.displayName : model.providerId,
      models: [{ id: model.modelId, name: model.displayName ?? model.modelId,
        reasoning: { efforts: (model.reasoningEfforts ?? []).map(id => ({ id, name: id })) } }] }], failures: [] }
}

const modelSettingsNamespace = 'local-coding-model'

function canEditDefaultModel(coding: CodingView, api: LocalDshBridge): boolean {
  const model = coding.model
  return api.setCommandGoCredential !== undefined && (model === undefined || (model.providerId === commandGoModel.providerId
    && model.modelId === commandGoModel.modelId && model.baseUrl === commandGoModel.baseUrl))
}

function modelSettings(coding: CodingView, writable: boolean) {
  const value = writable ? { apiKeyEnv: commandGoModel.credentialRef, baseURL: commandGoModel.baseUrl } : {}
  return { writable, hasDocument: false, namespaces: !writable && coding.model?.configured !== true ? [] : [{
    autoGenerate: false,
    ns: writable ? 'llm-pi-ai' : modelSettingsNamespace,
    schema: { type: 'object', dict: {} },
    value,
    base: value,
    applies: 'live',
    secrets: [],
    revision: 0,
  }] }
}

function actionsOf(live: LiveView | undefined): readonly string[] {
  if (live === undefined || live.view.snapshot?.session.status !== 'ready') return []
  return ['session/prompt', 'session/cancel', 'session/rename', 'session/selectModel', 'session/fork', 'session/attachment', 'fileUploads/upload',
    'messageFeedback/list', 'messageFeedback/put', 'messageFeedback/delete', 'sessionFeedback/record']
}

export function createDshTransport(api: LocalDshBridge, onView?: (view: DesktopView) => void) {
  let current: DesktopView | undefined
  let initialError = false
  const lifetime = new AbortController()
  const listeners = new Set<() => void>()
  const requestIds = new Map<string, string>()
  const sent = new Set<string>()
  let attachmentScope = 0
  let eventClientId: string | undefined
  const approvalEvents = new Map<string, { clientId: string; action: Extract<CodingAction, { kind: 'decide' }>; signal: AbortSignal }>()
  let pendingPrompt: { scope: CodingActionContext; requestId: string; priorUser: string | undefined; started: boolean } | undefined
  const lastUser = (coding: CodingView) => coding.messages.filter((message) => message.role === 'user').at(-1)?.id
  const notify = () => { for (const listener of listeners) listener() }
  const binding = bindDesktopView(api, {
    accept(next) {
      const before = liveView(current)
      current = next
      const after = liveView(next)
      if (before === undefined ? after !== undefined : after === undefined
        || !matchesCodingContext(after.context.hostInstanceId, after.coding, before.context)) attachmentScope += 1
      if (before !== undefined && (after === undefined || before.context.hostInstanceId !== after.context.hostInstanceId
        || before.context.workspaceId !== after.context.workspaceId)) {
        requestIds.clear()
        sent.clear()
      }
      if (pendingPrompt !== undefined) {
        if (after === undefined || !matchesCodingContext(next.hostInstanceId, after.coding, pendingPrompt.scope)) {
          pendingPrompt = undefined
        } else {
          const user = lastUser(after.coding)
          if (user !== undefined && user !== pendingPrompt.priorUser) {
            requestIds.set(user, pendingPrompt.requestId)
            pendingPrompt = undefined
          } else if (after.coding.activeTurnId !== undefined) {
            pendingPrompt.started = true
          } else if (pendingPrompt.started || next.snapshot?.runState === 'failed' || next.snapshot?.session.status !== 'ready') {
            pendingPrompt = undefined
          }
        }
      }
      onView?.(next)
      notify()
    },
    reportError() {
      initialError = true
      onView?.({ viewRevision: 0, connection: 'disconnected' })
      notify()
    },
  })

  async function* views(signal: AbortSignal): AsyncGenerator<DesktopView> {
    let delivered: number | undefined
    while (!signal.aborted) {
      if (initialError && current === undefined) throw streamLost()
      if (current !== undefined && current.viewRevision !== delivered) {
        delivered = current.viewRevision
        yield current
        continue
      }
      await new Promise<void>(resolve => {
        const wake = () => { listeners.delete(wake); signal.removeEventListener('abort', wake); resolve() }
        listeners.add(wake)
        signal.addEventListener('abort', wake, { once: true })
      })
    }
  }

  async function opening(signal: AbortSignal): Promise<LiveView> {
    for await (const view of views(signal)) {
      const live = liveView(view)
      const session = view.snapshot?.session
      // DSH caches the initial model catalog for a Host generation. A connected
      // transport can precede Host initialization, so wait for its settled view.
      if (live !== undefined && session !== undefined && (session.status === 'ready' || session.status === 'failed'
        || (session.status === 'idle' && session.reason !== undefined))) return live
      if (view.connection === 'disconnected') throw streamLost()
    }
    signal.throwIfAborted()
    throw streamLost()
  }

  async function action(input: CodingAction, signal: AbortSignal) {
    signal.throwIfAborted()
    const result = await api.codingAction(input)
    if (result.attachmentError !== undefined) {
      signal.throwIfAborted()
      if (!active(input.context)) throw streamDenied()
      return result
    }
    // The invoke result and the subscribed view use different Electron delivery paths.
    // DSH may follow the returned Session immediately, so wait for that view before handing it over.
    const visible = AbortSignal.any([signal, AbortSignal.timeout(5_000)])
    for await (const view of views(visible)) {
      const now = liveView(view)
      if (now === undefined || now.context.hostInstanceId !== input.context.hostInstanceId || now.context.workspaceId !== input.context.workspaceId) break
      if (now.context.sessionId === result.sessionId) return result
      if (now.context.sessionId !== input.context.sessionId) break
    }
    throw streamLost()
  }

  const active = (context: CodingActionContext) => {
    const live = liveView(current)
    return live !== undefined && matchesCodingContext(live.context.hostInstanceId, live.coding, context)
  }

  function approvalActive(entry: { action: Extract<CodingAction, { kind: 'decide' }>; signal: AbortSignal }) {
    const live = liveView(current)
    const input = entry.action
    return !entry.signal.aborted && active(input.context) && live?.coding.activeTurnId === input.turnId
      && live.view.snapshot?.pending.some(pending => pending.id === input.approvalId && pending.runId === input.runId) === true
  }

  async function* remoteEvents(start: LiveView, signal: AbortSignal): AsyncGenerator<unknown> {
    const clientId = crypto.randomUUID()
    eventClientId = clientId
    approvalEvents.clear()
    const emitted = new Set<string>()
    const known = new Map(sessionRows(start.coding).map(row => [row.sessionId, { running: row.running, updatedAt: row.updatedAt }]))
    let modelReady = start.coding.model?.configured === true
    const cleanup = () => { for (const [id, entry] of approvalEvents) if (entry.clientId === clientId) approvalEvents.delete(id) }
    signal.addEventListener('abort', cleanup, { once: true })
    try {
      yield { type: 'ready', clientId, host: { home: '' } }
      for await (const view of views(signal)) {
        const live = liveView(view)
        if (eventClientId !== clientId || live === undefined || live.context.hostInstanceId !== start.context.hostInstanceId
          || live.context.workspaceId !== start.context.workspaceId) throw streamLost()
        const nextModelReady = live.coding.model?.configured === true
        if (modelReady !== nextModelReady) {
          modelReady = nextModelReady
          yield { type: 'emit', event: 'llm/models-updated', args: [] }
        }
        for (const [id, entry] of approvalEvents) {
          if (entry.clientId === clientId && !approvalActive(entry)) {
            approvalEvents.delete(id)
            yield { type: 'cancel', eventId: id }
          }
        }
        for (const pending of view.snapshot?.pending ?? []) {
          const key = JSON.stringify([live.coding.sessionId, live.coding.activeTurnId, pending.id, pending.requestedAt])
          if (live.coding.activeTurnId === undefined || emitted.has(key)) continue
          emitted.add(key)
          const eventId = crypto.randomUUID()
          const action: Extract<CodingAction, { kind: 'decide' }> = { kind: 'decide', context: live.context, turnId: live.coding.activeTurnId,
            runId: pending.runId, approvalId: pending.id, decision: 'denied' }
          approvalEvents.set(eventId, { clientId, action, signal })
          const tool = live.coding.messages.flatMap(message => message.blocks).find(block => block.type === 'tool-call' && block.toolCallId === pending.toolCallId)
          const reason = [`Host 工具：${pending.toolName}`, `命令：${commandLabel(pending.command ?? '', pending.args)}`,
            `参数：${JSON.stringify(pending.args)}`, `可执行文件：${pending.executable ?? '未解析'}`, `工作目录：${pending.cwd ?? live.coding.workspaceRoot}`,
            pending.sandboxMode === 'danger-full-access'
              ? '本次权限：当前用户权限；无 OS 文件隔离，可修改工作区外文件。仅允许本次命令。'
              : '本次权限：工作区写隔离（partial）；执行后报告实际隔离等级。',
            ...(pending.justification === undefined ? [] : [`申请原因：${pending.justification}`])].join('\n')
          yield { type: 'waterfall', event: 'approval/request', eventId, agentId: live.sessionId,
            request: { toolName: pending.toolName === 'exec_command' ? 'bash' : pending.toolName, ...(tool === undefined ? {} : { callId: tool.id }), reason } }
        }
        for (const row of sessionRows(live.coding)) {
          const previous = known.get(row.sessionId)
          if (previous === undefined) yield { type: 'emit', event: 'api-session/added', args: [row] }
          else {
            if (previous.running !== row.running) yield { type: 'emit', event: 'api-session/status', args: [row.sessionId, row.running] }
            if (row.updatedAt > previous.updatedAt) yield { type: 'emit', event: 'api-session/activity', args: [row.sessionId, row.updatedAt] }
          }
          known.set(row.sessionId, { running: row.running, updatedAt: Math.max(row.updatedAt, previous?.updatedAt ?? 0) })
        }
      }
    } finally { signal.removeEventListener('abort', cleanup); cleanup() }
  }

  async function fileRead(input: WorkspaceFileRequest, signal: AbortSignal) {
    signal.throwIfAborted()
    if (!active(input.context) || api.workspaceFiles === undefined) throw streamDenied()
    const result = await api.workspaceFiles(input)
    signal.throwIfAborted()
    if (!active(input.context) || result.kind !== input.kind) throw streamDenied()
    return result
  }

  async function attachmentRequest(params: unknown, signal: AbortSignal, scope = attachmentScope) {
    signal.throwIfAborted()
    const input = parseHostParams('codingAttachment', params)
    if (!input.ok || scope !== attachmentScope || !active(input.value.context) || api.codingAttachment === undefined) throw streamDenied()
    const result = await api.codingAttachment(input.value)
    signal.throwIfAborted()
    if (scope !== attachmentScope || !active(input.value.context)) throw streamDenied()
    return result
  }

  async function stageAttachment(live: LiveView, upload: unknown, signal: AbortSignal, scope = attachmentScope) {
    const result = await attachmentRequest({ kind: 'stage', context: live.context, upload }, signal, scope)
    if (result.kind === 'error') return attachmentFailure(result.reason)
    if (result.kind === 'imageBytes') return unavailable()
    const { receiptId, attachment } = result
    return success(result.kind === 'file' ? { receiptId, file: attachment } : { receiptId, image: attachment })
  }

  async function uploadFetch(input: string | URL, init: RequestInit): Promise<Response> {
    const route = new URL(input, 'dsh-local://app/index.html')
    if (route.protocol !== 'dsh-local:' || route.host !== 'app'
      || route.pathname !== '/api/session/uploadFileBinary' || route.username !== '' || route.password !== ''
      || init.method !== 'POST' || !(init.body instanceof Blob)) return new Response(null, { status: 404 })
    const live = liveView(current)
    const scope = attachmentScope
    const name = route.searchParams.get('name')?.slice(0, 200)
    const mediaType = route.searchParams.get('mediaType') ?? undefined
    const signal = init.signal == null ? lifetime.signal : AbortSignal.any([lifetime.signal, init.signal])
    if (live === undefined || route.searchParams.get('sessionId') !== live.sessionId) {
      return Response.json(attachmentFailure('FILE_NOT_STAGED'))
    }
    const limit = mediaType === undefined ? ATTACHMENT_LIMITS.textBytes : ATTACHMENT_LIMITS.maxImageBytes
    if (init.body.size > limit) return Response.json(attachmentFailure(mediaType === undefined ? 'TEXT_ATTACHMENT_TOO_LARGE' : 'IMAGE_TOO_LARGE'))
    if (init.body.size === 0) return Response.json(attachmentFailure(mediaType === undefined ? 'TEXT_ATTACHMENT_INVALID' : 'INVALID_IMAGE'))
    signal.throwIfAborted()
    const bytes = new Uint8Array(await init.body.arrayBuffer())
    let binary = ''
    for (let offset = 0; offset < bytes.length; offset += 32_768) binary += String.fromCharCode(...bytes.subarray(offset, offset + 32_768))
    try { return Response.json(await stageAttachment(live, { data: btoa(binary), name, mediaType }, signal, scope)) }
    catch { return Response.json(failure('本地 Host 未能接收此附件。')) }
  }

  async function workspaceCatalog(coding: CodingView) {
    const recent = await api.listWorkspaces?.() ?? []
    const items = [...recent]
    if (!items.some(item => item.workspaceId === coding.workspaceId)) items.push({ workspaceId: coding.workspaceId, path: coding.workspaceRoot,
      title: workspace(coding).title, ...(coding.sessions === undefined ? {} : { sessions: coding.sessions }) })
    return items
  }

  function cachedRows(item: CodingWorkspaceSummary) {
    return (item.sessions ?? []).map(row => ({ sessionId: dshSessionId(item.workspaceId, row.id), cwd: item.path,
      blank: row.blank ?? false, updatedAt: row.updatedAt ?? row.createdAt ?? item.updatedAt ?? 0,
      running: false, projections: { kind: 'cached', values: { title: row.name } } }))
  }

  function activeCoding(coding: CodingView, item: CodingWorkspaceSummary): CodingView {
    const metadata = new Map(item.sessions?.map(row => [row.id, row]))
    return { ...coding, sessions: (coding.sessions ?? [{ id: coding.sessionId, name: '当前会话' }])
      .map(row => ({ ...metadata.get(row.id), ...row })) }
  }

  async function sessionList(coding: CodingView) {
    return (await workspaceCatalog(coding)).flatMap(item => item.workspaceId === coding.workspaceId
      ? sessionRows(activeCoding(coding, item)) : cachedRows(item))
  }

  async function workspaceList(coding: CodingView) {
    return (await workspaceCatalog(coding)).map(item => {
      if (item.workspaceId === coding.workspaceId) return { ...workspace(activeCoding(coding, item)), title: item.title }
      const rows = cachedRows(item)
      const createdAt = item.createdAt ?? Math.min(...(item.sessions ?? []).flatMap(row => row.createdAt === undefined ? [] : [row.createdAt]))
      const updatedAt = item.updatedAt ?? Math.max(0, ...rows.map(row => row.updatedAt))
      return { workspaceId: item.workspaceId, path: item.path, title: item.title, sessionIds: rows.map(row => row.sessionId),
        createdAt: new Date(Number.isFinite(createdAt) ? createdAt : updatedAt).toISOString(), updatedAt: new Date(updatedAt).toISOString() }
    })
  }

  async function changeWorkspace(input: { path?: string; workspaceId?: string }, signal: AbortSignal) {
    const live = liveView(current)
    if (live === undefined || api.openWorkspace === undefined) throw streamDenied()
    const result = await api.openWorkspace({ context: live.context, ...input })
    for await (const view of views(signal)) {
      const next = liveView(view)
      if (next?.coding.workspaceId === result.workspaceId && (view.snapshot?.session.status === 'ready'
        || view.snapshot?.session.status === 'failed' || (view.snapshot?.session.status === 'idle' && view.snapshot.session.reason !== undefined))) return next
    }
    throw streamLost()
  }

  function terminalInvoke() {
    const live = liveView(current)
    if (live === undefined || api.userTerminal === undefined) return undefined
    return async (request: RecordValue) => {
      if (request['sessionId'] !== live.sessionId) throw streamDenied()
      return api.userTerminal!({ ...request, workspaceId: live.context.workspaceId, sessionId: live.context.sessionId })
    }
  }

  async function call(channel: string, endpoint: string, payload: unknown, caller?: AbortSignal) {
    const signal = caller === undefined ? lifetime.signal : AbortSignal.any([lifetime.signal, caller])
    signal.throwIfAborted()
    if (channel !== '/api') return unavailable()
    if (endpoint.startsWith('terminal/')) return terminalCall(terminalInvoke(), endpoint, payload)
    const request = requestOf(payload)
    try {
      switch (endpoint) {
        case '$events/result': {
          const id = request['eventId']
          const entry = typeof id === 'string' ? approvalEvents.get(id) : undefined
          const outcome = record(request['outcome'])
          if (entry === undefined || entry.clientId !== eventClientId || request['clientId'] !== entry.clientId || !approvalActive(entry)) return failure('确认已过期。')
          const kind = outcome?.['kind']
          if (kind !== 'result' && kind !== 'next' && kind !== 'rejected') return failure('确认结果无效。')
          if (kind === 'result' && outcome?.['value'] !== 'allowed-once' && outcome?.['value'] !== 'rejected') return failure('确认结果无效。')
          approvalEvents.delete(id as string)
          await action({ ...entry.action, decision: kind === 'result' && outcome?.['value'] === 'allowed-once' ? 'approved' : 'denied' }, signal)
          return success(undefined)
        }
        case 'directoryPicker/pick': {
          const live = liveView(current)
          if (live === undefined || api.pickWorkspace === undefined) return unavailable()
          const selected = await api.pickWorkspace(live.context)
          return active(live.context) ? success(selected) : unavailable()
        }
        case 'workspace/create': {
          if (typeof request['path'] !== 'string') return unavailable()
          const next = await changeWorkspace({ path: request['path'] }, signal)
          return success({ workspace: workspace(next.coding), created: true })
        }
        case 'fileReferences/list': {
          const live = liveView(current)
          if (live === undefined || request['agentId'] !== live.sessionId) return failure('引用请求不属于当前会话。')
          const input = parseHostParams('workspaceFiles', { kind: 'references', context: live.context, path: request['query'] })
          if (!input.ok) return failure('文件引用参数无效。')
          try {
            const result = await fileRead(input.value, signal)
            return result.kind === 'references' ? success(result.items) : unavailable()
          } catch { return failure('无法查询此工作区的文件引用。') }
        }
        case 'fileUploads/upload': {
          const live = liveView(current)
          const args = record(record(payload)?.['args'])
          const upload = record(args?.['request'])
          if (live === undefined || args?.['agentId'] !== live.sessionId || upload === undefined) return attachmentFailure('FILE_NOT_STAGED')
          return await stageAttachment(live, { name: upload['name'], data: upload['data'] }, signal)
        }
        case 'session/attachment': {
          const live = liveView(current)
          const ref = record(request['attachment'])
          if (live === undefined || request['sessionId'] !== live.sessionId || ref === undefined) return attachmentFailure('FILE_NOT_STAGED')
          const result = await attachmentRequest({ kind: 'readImage', context: live.context, attachmentId: ref['attachmentId'] }, signal)
          if (result.kind !== 'imageBytes') return attachmentFailure('FILE_NOT_STAGED')
          const { attachment, data } = result
          if (attachment.mediaType !== ref['mediaType'] || attachment.bytes !== ref['bytes']
            || attachment.width !== ref['width'] || attachment.height !== ref['height']) return attachmentFailure('FILE_NOT_STAGED')
          return success({ attachment, data })
        }
        case 'workspaceFiles/list':
        case 'workspaceFiles/stat':
        case 'workspaceFiles/read':
        case 'workspaceFiles/readBytes': {
          const live = liveView(current)
          if (live === undefined || request['workspaceFileScopeId'] !== live.sessionId) return failure('文件请求不属于当前会话。')
          const kind = endpoint.slice('workspaceFiles/'.length)
          const range = record(request['range'])
          const options = record(request['options'])
          const bytes = record(options?.['range'])
          const input = parseHostParams('workspaceFiles', { kind, context: live.context, path: request['path'],
            offset: kind === 'read' ? range?.['offset'] ?? 1 : bytes?.['offset'] ?? 0,
            limit: range?.['limit'] ?? MAX_WORKSPACE_LINES, length: bytes?.['length'], baseFile: options?.['baseFile'],
          })
          if (!input.ok) return failure('文件读取参数无效。')
          try {
            const result = await fileRead(input.value, signal)
            if (result.kind === 'readBytes') {
              const { kind: _kind, base64, ...window } = result
              return success({ ...window, data: Uint8Array.from(atob(base64), c => c.charCodeAt(0)) })
            }
            const { kind: _kind, ...value } = result
            return success(value)
          } catch { return failure('无法预览此工作区路径。') }
        }
        case 'settings/describe': {
          const { coding } = await opening(signal)
          return success(modelSettings(coding, canEditDefaultModel(coding, api)))
        }
        case 'credentials/describe': {
          const { coding } = await opening(signal)
          const refs = record(record(payload)?.['args'])?.['refs']
          return success(canEditDefaultModel(coding, api) && Array.isArray(refs) && refs.includes(commandGoModel.credentialRef)
            ? { [commandGoModel.credentialRef]: { configured: coding.model?.configured === true, writable: true } } : {})
        }
        case 'credentials/set': {
          const { context, coding } = await opening(signal)
          const args = record(record(payload)?.['args'])
          if (api.setCommandGoCredential === undefined || !canEditDefaultModel(coding, api)
            || args?.['ref'] !== commandGoModel.credentialRef || typeof args['value'] !== 'string') return unavailable()
          const ok = await api.setCommandGoCredential(args['value'], context)
          return ok && active(context) ? success(undefined) : failure('无法保存 Command Go 密钥，请确认系统加密存储可用且当前会话空闲。')
        }
        case 'messageFeedback/list':
        case 'messageFeedback/put':
        case 'messageFeedback/delete':
        case 'sessionFeedback/record': {
          const live = await opening(signal)
          if (request['sessionId'] !== live.sessionId) return failure('当前会话不可用。')
          const kind = endpoint === 'sessionFeedback/record' ? 'session' : endpoint.slice('messageFeedback/'.length)
          const input = parseHostParams('codingAction', { kind: 'feedback', context: live.context, request: { ...request, kind,
            ...(kind !== 'session' || request['text'] === undefined ? {} : { note: request['text'] }) } })
          if (!input.ok) return failure('反馈参数无效。')
          const result = await action(input.value, signal)
          if (!active(live.context) || result.feedback === undefined) return failure('当前会话不可用。')
          if (result.feedback.conflict === true) return success({ ok: false, error: { code: 'version-conflict', current: result.feedback.item ?? null } })
          const value = kind === 'list' ? { items: result.feedback.items ?? [] } : kind === 'put' ? result.feedback.item : kind === 'delete' ? { absent: true } : { recorded: true }
          return success({ ok: true, value })
        }
        case 'agentPresets/list': return success({ presets: [{ id: 'local-coding', name: '标准模式', description: '单 Agent Coding：使用当前模型和工作区工具。' }] })
        case 'session/canOpenWorkspacePath': await opening(signal); return success(api.nativeOpen !== undefined)
        case 'session/workspacePathApplications':
        case 'session/openWorkspacePath': {
          const live = await opening(signal)
          if (api.nativeOpen === undefined || typeof request['path'] !== 'string') return unavailable()
          const value = await api.nativeOpen({ kind: endpoint === 'session/workspacePathApplications' ? 'applications' : 'open', context: live.context,
            path: request['path'], ...(request['action'] === undefined ? {} : { action: request['action'] }),
            ...(request['application'] === undefined ? {} : { app: request['application'] }) })
          signal.throwIfAborted()
          if (!active(live.context)) return failure('工作区已切换。')
          return success(endpoint === 'session/workspacePathApplications' ? value : { opened: true })
        }
        case 'permissionPresets/catalog': return success({ options: permissionOptions((await opening(signal)).coding) })
        case 'commands/list': {
          const live = await opening(signal)
          return success(request['agentId'] === live.sessionId && actionsOf(live).length !== 0
            ? [{ name: 'compact', description: '压缩较早的上下文，保留原始会话历史。' }, { name: 'permission', description: '切换当前工作区的工具权限。' }] : [])
        }
        case 'commands/execute': {
          const live = liveView(current)
          if (live === undefined || actionsOf(live).length === 0 || request['agentId'] !== live.sessionId
            || !Array.isArray(request['submittedAttachments']) || request['submittedAttachments'].length !== 0) return unavailable()
          const mode = typeof request['line'] === 'string' ? /^\/permission (read-only|workspace-write|danger-full-access)$/u.exec(request['line'])?.[1] : undefined
          if (mode !== undefined) {
            if (!permissionOptions(live.coding).some(option => option.value === mode) || live.coding.activeTurnId !== undefined || live.coding.compacting === true || pendingPrompt !== undefined) return failure('当前无法切换此权限。')
            await action({ kind: 'setPermissionMode', context: live.context, mode: mode as 'read-only' | 'workspace-write' | 'danger-full-access' }, signal)
            return success({ commandId: crypto.randomUUID(), result: { kind: 'success' } })
          }
          if (request['line'] !== '/compact') return unavailable()
          if (live.coding.activeTurnId !== undefined || live.coding.compacting === true || pendingPrompt !== undefined) return failure('会话正忙，空闲后才能压缩上下文。')
          try { await action({ kind: 'compact', context: live.context }, signal) }
          catch { return failure('未能确认压缩完成。历史太短、会话切换或模型请求失败时，可以稍后查看用量。') }
          return success({ commandId: crypto.randomUUID(), result: { kind: 'success', text: '已压缩上下文，原始会话历史保留。' } })
        }
        case 'session/list': return success({ items: await sessionList((await opening(signal)).coding) })
        case 'session/rename': {
          const live = liveView(current)
          if (live === undefined || request['sessionId'] !== live.sessionId || typeof request['title'] !== 'string') return failure('只能重命名当前打开的会话。')
          const name = request['title'].replace(/\s+/gu, ' ').trim()
          const input = parseHostParams('codingAction', { kind: 'renameSession', context: live.context, name })
          if (!input.ok) return failure('标题不能为空且最多 256 个字符。')
          await action(input.value, signal)
          return success({ title: name, seq: current?.viewRevision ?? 0 })
        }
        case 'session/fork': {
          const live = liveView(current)
          if (live === undefined || request['sessionId'] !== live.sessionId || live.coding.activeTurnId !== undefined
            || live.coding.compacting === true || request['allowMigration'] === true || pendingPrompt !== undefined) return unavailable()
          const seq = request['atSeq']
          if (seq !== undefined && (typeof seq !== 'number' || !Number.isSafeInteger(seq))) return unavailable()
          const sourceMessageId = forkSourceAt(live.coding, seq as number | undefined)
          if (sourceMessageId === undefined) return failure('只能从已完成的轮次创建分支。')
          const result = await action({ kind: 'forkSession', context: live.context, sourceMessageId }, signal)
          return success({ sessionId: dshSessionId(live.coding.workspaceId, result.sessionId) })
        }
        case 'session/selectModel': {
          const live = liveView(current)
          if (live === undefined || request['sessionId'] !== live.sessionId || request['provider'] !== live.coding.model?.providerId
            || request['model'] !== live.coding.model?.modelId || live.coding.model?.configured !== true) return failure('当前仅可使用已在 Host 配置的模型，请在模型设置中配置。')
          const effort = request['reasoningEffort']
          if (effort !== undefined && (typeof effort !== 'string' || !live.coding.model.reasoningEfforts?.includes(effort))) return failure('当前模型未提供此推理等级。')
          await action({ kind: 'selectModel', context: live.context, providerId: live.coding.model.providerId, modelId: live.coding.model.modelId,
            ...(typeof effort === 'string' ? { reasoningEffort: effort } : {}) }, signal)
          return success({ selected: { provider: request['provider'], model: request['model'], ...(effort === undefined ? {} : { reasoningEffort: effort }) } })
        }
        case 'session/modelCatalog': return success(modelCatalog((await opening(signal)).coding))
        case 'llm/listProviders': {
          const catalog = modelCatalog((await opening(signal)).coding)
          return success(catalog.groups.map(({ id, name }) => ({ id, name })))
        }
        case 'llm/listConfigurableProviders': {
          const { coding } = await opening(signal)
          if (canEditDefaultModel(coding, api)) return success([{
            provider: commandGoModel.providerId, displayName: commandGoModel.displayName, settingsNs: 'llm-pi-ai',
            settingsPath: [], defaultBaseURL: commandGoModel.baseUrl,
          }])
          const catalog = modelCatalog(coding)
          return success(catalog.groups.map(({ id, name }) => ({
            provider: id, displayName: name, settingsNs: modelSettingsNamespace, settingsPath: [],
          })))
        }
        case 'session/projections': {
          const { coding, sessionId, view } = await opening(signal)
          if (request['sessionId'] === sessionId) return success({ kind: 'sequenced', ...sessionProjection(coding, view.viewRevision) })
          const row = (await sessionList(coding)).find(row => row.sessionId === request['sessionId'])
          return success(row === undefined ? null : { kind: 'sequenced', asOfSeq: -1, values: row.projections.values })
        }
        case 'session/create': {
          let live = await opening(signal)
          if (request['cwd'] !== undefined || (request['agentPreset'] !== undefined && request['agentPreset'] !== 'local-coding')) return unavailable()
          if (request['workspaceId'] !== live.coding.workspaceId) {
            if (typeof request['workspaceId'] !== 'string') return unavailable()
            live = await changeWorkspace({ workspaceId: request['workspaceId'] }, signal)
          }
          const target = request['sessionId']
          if (target !== undefined && target !== live.sessionId) {
            const member = live.coding.sessions?.find(({ id }) => dshSessionId(live.coding.workspaceId, id) === target)
            if (member === undefined) return failure('该会话不属于所选工作区或已不存在。')
            await action({ kind: 'switchSession', context: live.context, targetSessionId: member.id }, signal)
            live = await opening(signal)
            if (live.sessionId !== target) throw streamLost()
          }
          // The Host opens its first blank before the DSH list has caught up.
          if (live.coding.messages.length === 0 && live.coding.activeTurnId === undefined && live.coding.compacting !== true) {
            return success({ sessionId: live.sessionId })
          }
          const created = await action({ kind: 'createSession', context: live.context }, signal)
          return success({ sessionId: dshSessionId(live.coding.workspaceId, created.sessionId) })
        }
        case 'session/prompt': {
          const live = liveView(current)
          if (live === undefined || !actionsOf(live).includes(endpoint) || request['sessionId'] !== live.sessionId) return failure('本地会话尚未就绪。')
          const content = request['content']
          const id = request['requestId']
          if (typeof id !== 'string' || id === '' || id.length > 200 || request['mode'] !== 'queue' || !Array.isArray(content)) return unavailable()
          if (pendingPrompt !== undefined || sent.has(id) || live.coding.activeTurnId !== undefined || live.coding.compacting === true) return failure('会话正忙。')
          if (content.length > ATTACHMENT_LIMITS.maxFiles + 1) return attachmentFailure('TOO_MANY_ATTACHMENTS')
          const texts: string[] = []
          const receipts: string[] = []
          for (const item of content) {
            const part = record(item)
            if (part?.['type'] === 'text' && typeof part['text'] === 'string') texts.push(part['text'])
            else if (part?.['type'] === 'file' && typeof part['receiptId'] === 'string') receipts.push(part['receiptId'])
            else return failure('附件必须先通过本地上传入口。')
          }
          const input = parseHostParams('codingAction', { kind: 'prompt', context: live.context, text: texts.join('\n'),
            ...(receipts.length === 0 ? {} : { receipts }) })
          if (!input.ok) return failure('消息为空、过长或包含无效的附件。')
          sent.add(id)
          if (sent.size > 4096) sent.delete(sent.values().next().value!)
          const pending = { scope: live.context, requestId: id, priorUser: lastUser(live.coding), started: false }
          pendingPrompt = pending
          try {
            const result = await action(input.value, signal)
            if (result.attachmentError !== undefined) {
              if (pendingPrompt === pending) pendingPrompt = undefined
              return attachmentFailure(result.attachmentError)
            }
          }
          catch (error) { if (pendingPrompt === pending) pendingPrompt = undefined; throw error }
          return success({ accepted: true })
        }
        case 'session/cancel': {
          const live = liveView(current)
          if (live === undefined || request['sessionId'] !== live.sessionId || live.coding.activeTurnId === undefined) return failure('此轮已结束。')
          await action({ kind: 'abort', context: live.context, turnId: live.coding.activeTurnId }, signal)
          return success({ accepted: true })
        }
        default: return unavailable()
      }
    } catch {
      return failure('本地 Host 未受理此操作。')
    }
  }

  async function* open(channel: string, endpoint: string, payload: unknown, caller: AbortSignal, uplink?: AsyncIterable<unknown>): AsyncGenerator<unknown> {
    const signal = AbortSignal.any([lifetime.signal, caller])
    if (channel !== '/api') throw streamDenied()
    if (endpoint.startsWith('terminal/')) { yield* terminalStream(terminalInvoke(), endpoint, payload, signal, uplink); return }
    let start = await opening(signal)
    if (endpoint === '$events') { yield* remoteEvents(start, signal); return }
    const request = requestOf(payload)
    if (endpoint === 'workspaceFiles/changes') {
      if (request['workspaceFileScopeId'] !== start.sessionId || typeof request['path'] !== 'string') throw streamDenied()
      const input = { kind: 'stat' as const, context: start.context, path: request['path'] }
      const first = await fileRead(input, signal)
      if (first.kind !== 'stat') throw streamDenied()
      let previous: string | undefined = first.version
      yield { kind: 'ready' }
      while (!signal.aborted && active(input.context)) {
        await pollDelay(signal)
        if (signal.aborted || !active(input.context)) break
        const next = await fileRead(input, signal).catch(() => undefined)
        if (signal.aborted || !active(input.context)) break
        const version = next?.kind === 'stat' ? next.version : undefined
        if (version === previous) continue
        previous = version
        yield { kind: 'change', change: { absolutePath: first.absolutePath, ...(version === undefined ? { absent: true } : { version }) } }
      }
      return
    }
    const address = record(request['address'])
    if (endpoint === 'session/follow') {
      const target = address?.['sessionId']
      if (address?.['kind'] !== 'session' || typeof target !== 'string') throw streamDenied()
      if (target !== start.sessionId) {
        if (!sessionRows(start.coding).some(row => row.sessionId === target)) {
          const catalog = await workspaceCatalog(start.coding)
          const owner = catalog.find(item => item.sessions?.some(row => dshSessionId(item.workspaceId, row.id) === target))
          if (request['activate'] !== true || owner === undefined) throw streamDenied()
          start = await changeWorkspace({ workspaceId: owner.workspaceId }, signal)
        }
        const member = start.coding.sessions?.find(({ id }) => dshSessionId(start.coding.workspaceId, id) === target)
        if (request['activate'] !== true || member === undefined) throw streamDenied()
        try { if (target !== start.sessionId) await action({ kind: 'switchSession', context: start.context, targetSessionId: member.id }, signal) }
        catch { throw streamDenied() }
        const switched = liveView(current)
        if (switched?.sessionId !== target) throw streamLost()
        start = switched
      }
    }
    const journal = new SessionJournal()
    const allowedWorkspaces = await workspaceList(start.coding)
    let workspaceKey = JSON.stringify(workspace(start.coding).sessionIds)
    let accessKey = ''
    let accessSession = start.sessionId
    let prior = start.coding
    let projected = JSON.stringify([start.sessionId, sessionProjection(start.coding).values])
    const grants = (c: CodingView, live: LiveView | undefined) => {
      const actions = actionsOf(live)
      const create = actions.length === 0 ? [] : ['session/create']
      return [
        { resource: { kind: 'global' }, actions: live === undefined ? [] : ['settings/describe', 'credentials/describe',
          ...(api.setCommandGoCredential === undefined ? [] : ['credentials/set']),
          ...(api.pickWorkspace === undefined ? [] : ['directoryPicker/pick', 'workspace/create']), ...create] },
        { resource: { kind: 'session', id: dshSessionId(c.workspaceId, c.sessionId) }, actions: [...actions, ...(live === undefined || api.userTerminal === undefined ? [] : terminalGrants)] },
        { resource: { kind: 'workspace', id: c.workspaceId }, actions: create },
        ...allowedWorkspaces.filter(item => item.workspaceId !== c.workspaceId)
          .map(item => ({ resource: { kind: 'workspace', id: item.workspaceId }, actions: create })),
      ]
    }
    switch (endpoint) {
      case 'workspace/follow': yield { type: 'baseline', value: { items: await workspaceList(start.coding), archivedSessionIds: [], pinnedSessionIds: [] } }; break
      case 'session/control': yield { type: 'baseline', value: { projections: { [start.sessionId]: sessionProjection(start.coding, start.view.viewRevision) } } }; break
      case 'remoteAccess/follow':
        accessKey = JSON.stringify(grants(start.coding, start))
        yield { type: 'baseline', owner: false, grants: grants(start.coding, start) }
        break
      case 'session/follow': break
      default: throw streamDenied()
    }
    for await (const view of views(signal)) {
      const live = liveView(view)
      if (endpoint === 'remoteAccess/follow') {
        const next = live?.coding ?? prior
        const nextSession = dshSessionId(next.workspaceId, next.sessionId)
        if (nextSession !== accessSession) yield { type: 'remove', resource: { kind: 'session', id: accessSession } }
        accessSession = nextSession
        const newGrants = grants(next, live)
        const key = JSON.stringify(newGrants)
        if (key !== accessKey) {
          accessKey = key
          for (const grant of newGrants) yield { type: 'upsert', grant }
        }
        prior = next
      }
      if (live === undefined || live.context.hostInstanceId !== start.context.hostInstanceId || live.context.workspaceId !== start.context.workspaceId) throw streamLost()
      const { coding } = live
      switch (endpoint) {
        case 'session/follow': {
          if (coding.sessionId !== start.coding.sessionId) throw streamDenied()
          let frames
          try { frames = journal.update(coding, requestIds, live.sessionId, view.viewRevision) }
          catch { throw streamLost() }
          yield* frames
          break
        }
        case 'session/control': {
          // Local metadata uses the Host view revision; message records retain
          // their own synthetic journal cursor. Every baseline uses this same clock.
          const values = sessionProjection(coding).values
          const key = JSON.stringify([live.sessionId, values])
          if (key !== projected) {
            projected = key
            yield { type: 'projection', sessionId: live.sessionId, seq: view.viewRevision,
              changes: Object.entries(values).map(([key, val]) => ({ key, val })) }
          }
          break
        }
        case 'workspace/follow': {
          const next = workspace(coding)
          const key = JSON.stringify(next.sessionIds)
          if (key !== workspaceKey) { workspaceKey = key; yield { type: 'upsert', workspace: next } }
          break
        }
      }
    }
  }

  return { rpc: { call, open }, uploadFetch, ready: binding.ready, dispose() { lifetime.abort(); binding.dispose() } }
}
