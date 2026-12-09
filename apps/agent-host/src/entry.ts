/** Host 进程入口：只负责帧循环与调用分派，装配在 service 侧。 */

import { join } from 'node:path'
import {
  PROTOCOL_VERSION,
  matchesCodingContext,
  parseHostParams,
  parseMainFrame,
  type HelloFrame,
  type HostFrame,
  type HostMethod,
  type MethodParams,
  type CodingAction,
  type ProviderRequest,
  type WireErrorCode,
} from '@mcustudio/desktop-protocol'
import { createDemoService, createHostService, type HostService, type HostSnapshot } from './service.js'
import { createCodingService } from './coding-service.js'
import type { CodingService } from './coding-service.js'
import { resolveStateRoot } from './state-root.js'
import { workspaceFiles } from '@mcustudio/workspace-fs'

/** 与 Electron `MessagePortMain` 同形的最小接口，便于用假端口测帧循环。 */
export interface HostPort {
  postMessage(message: unknown): void
  onMessage(listener: (message: unknown) => void): () => void
  /** MessagePortMain 必须显式 start 才会投递消息；假端口可省略。 */
  start?(): void
  close(): void
}

export interface HostProcessOptions {
  port: HostPort
  env?: NodeJS.ProcessEnv
  hostVersion?: string
  pid?: number
  /** 测试注入点：默认按 hello 解析工作区根下的 `harness.contract.json`。 */
  createService?(hello: HelloFrame): HostService
}

export interface HostProcessHandle {
  /** 收到合法 `ready` 后兑现；协议不符或首帧非法时拒绝。 */
  readonly ready: Promise<void>
  /** `shutdown` 完成且端口关闭后兑现。 */
  readonly done: Promise<void>
  dispose(): Promise<void>
}

class RpcError extends Error {
  constructor(
    readonly code: WireErrorCode,
    message: string,
  ) {
    super(message)
    this.name = 'RpcError'
  }
}

function defaultService(hello: HelloFrame, env: NodeJS.ProcessEnv): HostService {
  // 演示模式仍跑在同一个 Host 进程里：main 不需要为了 demo 保留第二条装配路径。
  if (env.MCU_DESKTOP_DEMO === '1') return createDemoService()
  if (hello.mode === 'coding') {
    return createCodingService({
      workspaceRoot: hello.workspaceRoot,
      sessionId: hello.sessionId,
      ...(hello.createInitialSession === true ? { createInitialSession: true } : {}),
      runId: `run-${Date.now().toString(36)}`,
      ...(env.MCU_TASK_PROMPT?.trim() === undefined || env.MCU_TASK_PROMPT?.trim() === ''
        ? {}
        : { prompt: env.MCU_TASK_PROMPT.trim() }),
    }, env)
  }
  // task 模式必须有契约：缺失时让 start() 以可读错误收敛为 session.status='failed'。
  const contractPath = join(hello.workspaceRoot, 'harness.contract.json')
  const chosen = hello.mode === 'task' ? contractPath : undefined
  return createHostService(
    {
      workspaceRoot: hello.workspaceRoot,
      ...(chosen === undefined ? {} : { contractPath: chosen }),
      sessionId: hello.sessionId,
      runId: `run-${Date.now().toString(36)}`,
      mode: hello.mode,
    },
    env,
  )
}

export function runHostProcess(options: HostProcessOptions): HostProcessHandle {
  const { port } = options
  const env = options.env ?? process.env
  const hostVersion = options.hostVersion ?? '0.0.0'

  let hello: HelloFrame | undefined
  let service: HostService | undefined
  let unsubscribe: (() => void) | undefined
  let seq = 0
  let closing = false
  let codingActionInFlight = false

  let resolveReady!: () => void
  let rejectReady!: (error: Error) => void
  const ready = new Promise<void>((resolve, reject) => {
    resolveReady = resolve
    rejectReady = reject
  })
  let resolveDone!: () => void
  const done = new Promise<void>((resolve) => {
    resolveDone = resolve
  })

  const send = (frame: HostFrame): void => {
    if (closing) return
    port.postMessage(frame)
  }

  const createService = options.createService ?? ((frame: HelloFrame) => defaultService(frame, env))

  const fail = (id: string, error: unknown): void => {
    if (hello === undefined) return
    const code: WireErrorCode = error instanceof RpcError ? error.code : 'bad-params'
    const message = error instanceof Error ? error.message : String(error)
    send({ t: 'result', hostInstanceId: hello.hostInstanceId, id, ok: false, error: { code, message } })
  }

  const emit = (snapshot: HostSnapshot): void => {
    if (hello === undefined || closing) return
    seq += 1
    send({ t: 'event', hostInstanceId: hello.hostInstanceId, seq, snapshot })
  }

  const bind = (next: HostService): void => {
    unsubscribe?.()
    service = next
    unsubscribe = next.subscribe(emit)
  }

  const dispatch = async (method: HostMethod, params: unknown): Promise<unknown> => {
    const parsed = parseHostParams(method, params)
    if (!parsed.ok) throw new RpcError(parsed.error.code, parsed.error.message)
    if (service === undefined) throw new RpcError('not-ready', 'host is not ready')
    const current = service
    switch (method) {
      case 'snapshot':
        return { seq, snapshot: current.snapshot() }
      case 'workspaceFiles': {
        const input = parsed.value as MethodParams['workspaceFiles']
        const snapshot = current.snapshot()
        if (hello === undefined || !matchesCodingContext(hello.hostInstanceId, snapshot.coding, input.context)) {
          throw new RpcError('not-found', 'Workspace file request belongs to an inactive context')
        }
        if (snapshot.session.status !== 'ready' || snapshot.coding === undefined) {
          throw new RpcError('not-ready', 'Workspace files require a ready Coding session')
        }
        const result = await workspaceFiles(hello.workspaceRoot, input).catch(() => {
          throw new RpcError('not-found', 'Workspace path cannot be previewed')
        })
        if (service !== current || !matchesCodingContext(hello.hostInstanceId, current.snapshot().coding, input.context)) {
          throw new RpcError('not-found', 'Workspace file context changed')
        }
        return result
      }
      case 'codingKnowledge': {
        const input = parsed.value as MethodParams['codingKnowledge']
        if (!matchesCodingContext(hello?.hostInstanceId, current.snapshot().coding, input.context)) {
          throw new RpcError('not-found', 'Inactive knowledge context')
        }
        const knowledge = (current as Partial<CodingService>).knowledge
        if (knowledge === undefined) throw new RpcError('not-ready', 'Knowledge is unavailable')
        const result = await knowledge(input)
        if (service !== current || !matchesCodingContext(hello?.hostInstanceId, current.snapshot().coding, input.context)) {
          throw new RpcError('not-found', 'Knowledge context changed')
        }
        return result
      }
      case 'codingChanges': {
        const input = parsed.value as MethodParams['codingChanges']
        const snapshot = current.snapshot()
        if (!matchesCodingContext(hello?.hostInstanceId, snapshot.coding, input)) throw new RpcError('not-found', 'Inactive Coding changes context')
        if (snapshot.session.status !== 'ready' || current.gitStatus === undefined || current.previewRevert === undefined) throw new RpcError('not-ready', 'Coding changes are unavailable')
        const [git, revert] = await Promise.all([current.gitStatus(), current.previewRevert()])
        if (!matchesCodingContext(hello?.hostInstanceId, current.snapshot().coding, input)) throw new RpcError('not-found', 'Coding changes context changed')
        return { git, revert }
      }
      case 'codingTurnChangesList': {
        const input = parsed.value as MethodParams['codingTurnChangesList']
        const snapshot = current.snapshot()
        if (!matchesCodingContext(hello?.hostInstanceId, snapshot.coding, input)) throw new RpcError('not-found', 'Inactive Coding changes context')
        if (current.turnChangesList === undefined) throw new RpcError('not-ready', 'Turn changes are unavailable')
        const list = await current.turnChangesList()
        if (!matchesCodingContext(hello?.hostInstanceId, current.snapshot().coding, input)) throw new RpcError('not-found', 'Coding changes context changed')
        return list
      }
      case 'codingTurnChangesSummary': {
        const input = parsed.value as MethodParams['codingTurnChangesSummary']
        const snapshot = current.snapshot()
        if (!matchesCodingContext(hello?.hostInstanceId, snapshot.coding, input)) throw new RpcError('not-found', 'Inactive Coding changes context')
        if (current.turnChangesSummary === undefined) throw new RpcError('not-ready', 'Turn changes are unavailable')
        const summary = await current.turnChangesSummary(input.seq)
        if (!matchesCodingContext(hello?.hostInstanceId, current.snapshot().coding, input)) throw new RpcError('not-found', 'Coding changes context changed')
        return summary
      }
      case 'codingTurnChangesDiff': {
        const input = parsed.value as MethodParams['codingTurnChangesDiff']
        const snapshot = current.snapshot()
        if (!matchesCodingContext(hello?.hostInstanceId, snapshot.coding, input)) throw new RpcError('not-found', 'Inactive Coding changes context')
        if (current.turnChangesDiff === undefined) throw new RpcError('not-ready', 'Turn changes are unavailable')
        const diff = await current.turnChangesDiff(input.seq, input.index)
        if (!matchesCodingContext(hello?.hostInstanceId, current.snapshot().coding, input)) throw new RpcError('not-found', 'Coding changes context changed')
        return diff
      }
      case 'codingQuery': {
        const input = parsed.value as MethodParams['codingQuery']
        const snapshot = current.snapshot()
        if (!matchesCodingContext(hello?.hostInstanceId, snapshot.coding, input.context)) throw new RpcError('not-found', 'Inactive Coding query context')
        if (snapshot.session.status !== 'ready' || current.codingQuery === undefined || hello === undefined) throw new RpcError('not-ready', 'Coding queries require a ready Pi session')
        const result = await current.codingQuery(input, [{
          workspaceId: input.context.workspaceId, workspaceName: input.context.workspaceId,
          workspaceRoot: hello.workspaceRoot,
          stateRoot: resolveStateRoot(hello.workspaceRoot, input.context.workspaceId, env),
        }])
        if (!matchesCodingContext(hello.hostInstanceId, current.snapshot().coding, input.context)) throw new RpcError('not-found', 'Coding query context changed')
        return result
      }
      case 'codingAttachment': {
        const input = parsed.value as MethodParams['codingAttachment']
        const snapshot = current.snapshot()
        if (!matchesCodingContext(hello?.hostInstanceId, snapshot.coding, input.context)) throw new RpcError('not-found', 'Inactive attachment context')
        if (snapshot.session.status !== 'ready' || codingActionInFlight) throw new RpcError('busy', 'Attachment context is not ready')
        const result = input.kind === 'stage' ? await current.stageAttachment?.(input.upload) : current.readImageAttachment?.(input.attachmentId)
        if (result === undefined) throw new RpcError('not-found', 'Attachment not available in this session')
        return result
      }
      case 'codingBoardImportChunk': {
        const input = parsed.value as MethodParams['codingBoardImportChunk']
        const snapshot = current.snapshot()
        if (!matchesCodingContext(hello?.hostInstanceId, snapshot.coding, input.context) || snapshot.session.status !== 'ready') {
          throw new RpcError('not-found', 'Inactive netlist preview context')
        }
        const chunk = (current as Partial<CodingService>).boardImportChunk?.(input.id, input.index)
        if (chunk === undefined) throw new RpcError('not-found', 'Netlist preview is no longer available')
        return chunk
      }
      case 'codingBoardBindingSaved': {
        const input = parsed.value as MethodParams['codingBoardBindingSaved']
        const snapshot = current.snapshot()
        if (hello === undefined || !matchesCodingContext(hello.hostInstanceId, snapshot.coding, input.context)
          || snapshot.session.status !== 'ready') return { retired: false }
        const retired = (current as Partial<CodingService>).boardBindingSaved?.(input.previewId, {
          name: input.name, revision: input.revision, componentRef: input.componentRef,
        }, input.proposalId) === true
        return { retired }
      }
      case 'codingAction': {
        const input = parsed.value as CodingAction
        const snapshot = current.snapshot()
        const coding = snapshot.coding
        if (!matchesCodingContext(hello?.hostInstanceId, coding, input.context)) {
          throw new RpcError('not-found', 'Coding action belongs to an inactive Host, workspace, or session')
        }
        const session = snapshot.session
        const presetRecovery = session.status === 'failed' && session.reason === 'agent-preset-unavailable'
          && (input.kind === 'switchSession' || input.kind === 'createSession')
        const modelPendingCreation = session.status === 'idle'
          && (session.reason === 'model-not-configured' || session.reason === 'model-credential-missing')
          && input.kind === 'createSession' && input.reuseInitial === true && input.agentPreset !== undefined
        if (coding === undefined || (session.status !== 'ready' && !presetRecovery && !modelPendingCreation)) {
          throw new RpcError('not-ready', 'The local DSH session requires a ready Coding Host')
        }
        if (codingActionInFlight) throw new RpcError('busy', 'Another Coding action is in progress')
        codingActionInFlight = true
        try {
          switch (input.kind) {
            case 'answerQuestion': {
              const result = await current.answerQuestion?.(input)
              if (result?.accepted) return { sessionId: coding.sessionId }
              throw new RpcError('not-found', result?.code ?? 'Question is no longer answerable')
            }
            case 'cancelQuestion':
              if (await current.cancelQuestion?.(input)) return { sessionId: coding.sessionId }
              throw new RpcError('not-found', 'Question is no longer answerable')
            case 'revertChanges': {
              const result = await current.revertChanges?.(input.revision)
              if (result === undefined) break
              return { sessionId: coding.sessionId, revertChanges: result }
            }
            case 'decide': {
              const pending = snapshot.pending.find(item => item.id === input.approvalId && item.runId === input.runId)
              if (input.turnId !== coding.activeTurnId || pending === undefined) throw new RpcError('not-found', 'The Coding approval has ended')
              if (input.decision === 'approved-build' && pending.canRememberBuild !== true) break
              if ((current as CodingService).decide(input.approvalId, input.decision)) return { sessionId: coding.sessionId }
              break
            }
            case 'prompt': {
              if (input.requestId !== undefined && current.submitRequest !== undefined) {
                const result = await current.submitRequest({ ...input, requestId: input.requestId })
                const { accepted: _accepted, ...receipt } = result
                if (result.accepted || Object.keys(receipt).length > 0) return { sessionId: coding.sessionId, ...receipt }
                break
              }
              if (input.receipts !== undefined) {
                const result = await current.submitAttachments?.(input.text, input.receipts)
                if (result?.attachmentError !== undefined) return { sessionId: coding.sessionId, attachmentError: result.attachmentError }
                if (result?.skillError !== undefined) return { sessionId: coding.sessionId, skillError: result.skillError }
                if (result?.accepted === true) return { sessionId: coding.sessionId }
                break
              }
              const result = await current.submit(input.text, undefined, input.delivery, input.promptTemplate)
              if (result.skillError !== undefined) return { sessionId: coding.sessionId, skillError: result.skillError }
              if (result.submissionError !== undefined) return { sessionId: coding.sessionId, submissionError: result.submissionError }
              if (result.accepted) return { sessionId: coding.sessionId }
              break
            }
            case 'compact': {
              const outcome = current.compactContextOutcome === undefined
                ? (await current.compactContext?.()) === true ? 'compacted' : 'unavailable'
                : await current.compactContextOutcome()
              if (outcome === 'compacted' || outcome === 'already-compacted' || outcome === 'session-too-small') {
                return { sessionId: coding.sessionId, compact: outcome }
              }
              break
            }
            case 'setPermissionMode':
              if (await current.setPermissionMode?.(input.mode)) return { sessionId: coding.sessionId }
              break
            case 'selectModel':
              if (await current.selectModel?.(input.providerId, input.modelId, input.reasoningEffort)) return { sessionId: coding.sessionId }
              break
            case 'goal': {
              const changed = input.operation === 'create'
                ? await current.goalCreate?.(input.objective, input.maxGoalRounds)
                : input.operation === 'edit'
                  ? await current.goalEdit?.({ id: input.id, revision: input.revision }, input.objective)
                  : input.operation === 'pause'
                    ? await current.goalPause?.({ id: input.id, revision: input.revision })
                    : input.operation === 'resume'
                      ? await current.goalResume?.({ id: input.id, revision: input.revision })
                      : await current.goalClear?.({ id: input.id, revision: input.revision })
              if (changed !== undefined) {
                if ((input.operation === 'create' || input.operation === 'resume') && coding.planMode !== true) {
                  await current.startGoal?.({ id: changed.id, revision: changed.revision })
                }
                return { sessionId: coding.sessionId }
              }
              break
            }
            case 'setPlanMode':
              if (await current.setPlanMode?.(input.active)) return { sessionId: coding.sessionId }
              break
            case 'updateQueue': {
              const result = await current.updateQueue?.(input.itemId, input.action)
              if (result === undefined) break
              if ('accepted' in result) return { sessionId: coding.sessionId }
              return { sessionId: coding.sessionId, queueError: result.code }
            }
            case 'acknowledgeQueueRecovery':
              if (await current.acknowledgeQueueRecovery?.({ recoveryId: input.recoveryId, revision: input.revision })) return { sessionId: coding.sessionId }
              throw new RpcError('not-found', 'Queue recovery record changed; reload and review the current state')
            case 'forkSession': {
              const sessionId = await current.forkSession?.(input.sourceMessageId)
              if (sessionId !== undefined) return { sessionId }
              break
            }
            case 'feedback': {
              if (current.feedback !== undefined) return { sessionId: coding.sessionId, feedback: await current.feedback(input.request) }
              break
            }
            case 'renameSession':
              if (await current.renameSession?.(input.targetSessionId ?? coding.sessionId, input.name)) return { sessionId: coding.sessionId }
              break
            case 'abort':
              if (input.turnId !== coding.activeTurnId) throw new RpcError('not-found', 'The Coding turn has ended')
              if (await current.abort()) return { sessionId: coding.sessionId }
              break
            case 'createSession': {
              const sessionId = await (current as Partial<CodingService>).createSession?.(undefined, input.agentPreset,
                input.reuseInitial === true)
              if (sessionId !== undefined) return { sessionId }
              break
            }
            case 'selectAgentPreset': {
              const result = await current.selectAgentPreset?.(input.agentPreset)
              if (result?.ok === true) return { sessionId: coding.sessionId }
              return { sessionId: coding.sessionId, agentPresetError: {
                code: result?.code ?? 'agent-preset/busy',
                message: result?.message ?? 'The Agent preset could not be changed.',
              } }
            }
            case 'switchSession': {
              const detailed = (current as Partial<CodingService>).switchSessionDetailed
              if (detailed !== undefined) {
                const result = await detailed(input.targetSessionId, input.agentPreset)
                if (result.ok === true) return { sessionId: input.targetSessionId }
                return { sessionId: coding.sessionId, agentPresetError: { code: result.code, message: result.message } }
              }
              if (await current.switchSession?.(input.targetSessionId, input.agentPreset)) {
                return { sessionId: input.targetSessionId }
              }
              break
            }
          }
          throw new RpcError('busy', 'The Coding Host cannot accept this action now')
        } finally {
          codingActionInFlight = false
        }
      }
      case 'prompt': {
        const input = parsed.value as { text: string; attachments?: readonly string[] }
        const started = await current.submit(input.text, input.attachments)
        if (started.skillError !== undefined) throw new RpcError('bad-params', '所选技能不存在或已失效，请重新加载技能目录。')
        if (!started.accepted || started.runId === undefined) {
          throw new RpcError('busy', 'a run is already active')
        }
        return { accepted: true, runId: started.runId }
      }
      case 'decide': {
        const input = parsed.value as { runId: string; approvalId: string; decision: 'approved' | 'denied' }
        const pending = current.snapshot().pending.find((item) => item.id === input.approvalId)
        if (pending === undefined || pending.runId !== input.runId) return false
        return current.decide(input.approvalId, input.decision)
      }
      case 'human': {
        const input = parsed.value as { runId: string; decision: 'approved' | 'rejected' }
        if (current.snapshot().humanVerification?.runId !== input.runId) {
          return false
        }
        return current.human(input.decision)
      }
      case 'abort': {
        const input = parsed.value as { runId: string }
        const active = current.snapshot().session.runId
        if (active === undefined || active !== input.runId) return false
        return await current.abort()
      }
      case 'configureModel': {
        const input = parsed.value as {
          providerId: string
          modelId: string
          api: string
          baseUrl?: string
          apiKey?: string
          displayName?: string
          contextWindow?: number
        }
        if (current.configureModel === undefined) return false
        return current.configureModel({
          providerId: input.providerId,
          modelId: input.modelId,
          api: input.api,
          ...(input.baseUrl === undefined ? {} : { baseUrl: input.baseUrl }),
          ...(input.apiKey === undefined ? {} : { apiKey: input.apiKey }),
          ...(input.displayName === undefined ? {} : { displayName: input.displayName }),
          ...(input.contextWindow === undefined ? {} : { contextWindow: input.contextWindow }),
        })
      }
      case 'createSession': {
        const input = parsed.value as { name?: string }
        if (current.createSession === undefined) throw new RpcError('unknown-method', 'coding sessions only')
        const sessionId = await current.createSession(input.name)
        if (sessionId === undefined) throw new RpcError('busy', 'a run is still active')
        return { sessionId }
      }
      case 'switchSession': {
        const input = parsed.value as { sessionId: string }
        if (current.switchSession === undefined) return false
        return current.switchSession(input.sessionId)
      }
      case 'renameSession': {
        const input = parsed.value as { sessionId: string; name: string }
        if (current.renameSession === undefined) return false
        return current.renameSession(input.sessionId, input.name)
      }
      case 'removeSession': {
        const input = parsed.value as { sessionId: string }
        if (current.removeSession === undefined) return false
        return current.removeSession(input.sessionId)
      }
      case 'listFiles': {
        const input = parsed.value as { path?: string }
        if (current.listFiles === undefined) throw new RpcError('unknown-method', 'listFiles is only available for coding sessions')
        return { entries: await current.listFiles(input.path) }
      }
      case 'readFile': {
        const input = parsed.value as { path: string }
        if (current.readFile === undefined) throw new RpcError('unknown-method', 'readFile is only available for coding sessions')
        const file = await current.readFile(input.path)
        if (file === undefined) throw new RpcError('not-found', 'file is not readable')
        return file
      }
      case 'revertChanges': {
        if (current.revertChanges === undefined || current.previewRevert === undefined) throw new RpcError('unknown-method', 'revertChanges is only available for coding sessions')
        return current.revertChanges((await current.previewRevert()).revision)
      }
      case 'compactContext': {
        const input = parsed.value as { instructions?: string }
        if (current.compactContext === undefined) throw new RpcError('unknown-method', 'compactContext is only available for coding sessions')
        return current.compactContext(input.instructions)
      }
      case 'terminalOpen': {
        if (current.terminalOpen === undefined) throw new RpcError('unknown-method', 'terminal is only available for coding sessions')
        return current.terminalOpen()
      }
      case 'terminalInput': {
        const input = parsed.value as { data: string }
        if (current.terminalInput === undefined) throw new RpcError('unknown-method', 'terminal is only available for coding sessions')
        return current.terminalInput(input.data)
      }
      case 'terminalResize': {
        const input = parsed.value as { cols: number; rows: number }
        if (current.terminalResize === undefined) throw new RpcError('unknown-method', 'terminal is only available for coding sessions')
        return current.terminalResize(input.cols, input.rows)
      }
      case 'terminalClose': {
        if (current.terminalClose === undefined) throw new RpcError('unknown-method', 'terminal is only available for coding sessions')
        return current.terminalClose()
      }
      case 'gitStatus': {
        if (current.gitStatus === undefined) throw new RpcError('unknown-method', 'gitStatus is only available for coding sessions')
        return current.gitStatus()
      }
      case 'searchFiles': {
        const input = parsed.value as { query: string; path?: string }
        if (current.searchFiles === undefined) throw new RpcError('unknown-method', 'searchFiles is only available for coding sessions')
        return current.searchFiles(input.query, input.path)
      }
      case 'listModels': {
        if (current.listModels === undefined) throw new RpcError('unknown-method', 'listModels is only available for coding sessions')
        return { models: await current.listModels() }
      }
      case 'providers': {
        const input = parsed.value as ProviderRequest
        switch (input.op) {
          case 'status':
            if (current.providerStatus === undefined) throw new RpcError('unknown-method', 'providers is only available for coding sessions')
            return { op: 'status', status: await current.providerStatus() }
          case 'setApiKey':
            if (current.setProviderApiKey === undefined) throw new RpcError('unknown-method', 'providers is only available for coding sessions')
            return { op: 'setApiKey', ok: await current.setProviderApiKey(input.providerId, input.apiKey) }
          case 'clearCredential':
            if (current.clearProviderCredential === undefined) throw new RpcError('unknown-method', 'providers is only available for coding sessions')
            return { op: 'clearCredential', ok: await current.clearProviderCredential(input.providerId) }
          case 'listEndpoints':
            if (current.listCustomEndpoints === undefined) throw new RpcError('unknown-method', 'providers is only available for coding sessions')
            return { op: 'listEndpoints', endpoints: current.listCustomEndpoints() }
          case 'saveEndpoint': {
            if (current.saveCustomEndpoint === undefined) throw new RpcError('unknown-method', 'providers is only available for coding sessions')
            const saved = current.saveCustomEndpoint(input.endpoint)
            return { op: 'saveEndpoint', endpoint: saved, endpoints: current.listCustomEndpoints?.() ?? [] }
          }
          case 'removeEndpoint':
            if (current.removeCustomEndpoint === undefined) throw new RpcError('unknown-method', 'providers is only available for coding sessions')
            return { op: 'removeEndpoint', endpoints: current.removeCustomEndpoint(input.id) }
          case 'probeEndpoint':
            if (current.probeCustomEndpoint === undefined) throw new RpcError('unknown-method', 'providers is only available for coding sessions')
            return { op: 'probeEndpoint', result: { ok: true, models: await current.probeCustomEndpoint(input.baseUrl, input.apiKey) } }
          case 'modelCatalog':
            if (current.modelCatalog === undefined) throw new RpcError('unknown-method', 'providers is only available for coding sessions')
            return { op: 'modelCatalog', models: await current.modelCatalog() }
          case 'refreshModelCatalog': {
            if (current.refreshModelCatalog === undefined) throw new RpcError('unknown-method', 'providers is only available for coding sessions')
            const refreshed = await current.refreshModelCatalog(input.providerId)
            return { op: 'refreshModelCatalog', ...refreshed }
          }
        }
      }
      case 'readCommandOutput': {
        const input = parsed.value as { toolCallId: string }
        if (current.readCommandOutput === undefined) throw new RpcError('unknown-method', 'readCommandOutput is only available for coding sessions')
        const output = await current.readCommandOutput(input.toolCallId)
        if (output === undefined) throw new RpcError('not-found', 'command output is not stored for this tool call')
        return output
      }
      case 'switchMode': {
        const input = parsed.value as { mode: 'chat' | 'task' | 'coding' }
        if (current.activeTasks().length > 0) throw new RpcError('busy', 'a run is still active')
        if (hello === undefined) throw new RpcError('not-ready', 'host is not ready')
        await current.dispose()
        const nextHello: HelloFrame = { ...hello, mode: input.mode }
        const next = createService(nextHello)
        hello = nextHello
        bind(next)
        void next.start()
        return true
      }
      case 'activeTasks':
        return current.activeTasks()
      case 'buildLog': {
        const input = parsed.value as { runId: string; executionId: string }
        const log = current.buildLog(input.runId, input.executionId)
        if (log === undefined) throw new RpcError('not-found', 'build log is not available')
        return log
      }
      case 'shutdown': {
        await current.dispose()
        return { disposed: true }
      }
    }
  }

  const handleCall = (frame: { hostInstanceId: string; id: string; method: HostMethod; params: unknown }): void => {
    if (hello === undefined || frame.hostInstanceId !== hello.hostInstanceId) {
      fail(frame.id, new RpcError('host-exit', 'frame belongs to a different host instance'))
      return
    }
    void dispatch(frame.method, frame.params)
      .then((value) => {
        if (closing) return
        if (hello === undefined) return
        send({ t: 'result', hostInstanceId: hello.hostInstanceId, id: frame.id, ok: true, value })
        if (frame.method === 'shutdown') {
          closing = true
          off()
          port.close()
          resolveDone()
        }
      })
      .catch((error: unknown) => {
        fail(frame.id, error)
        if (frame.method === 'shutdown') {
          closing = true
          off()
          port.close()
          resolveDone()
        }
      })
  }

  const onFrame = (raw: unknown): void => {
    const parsed = parseMainFrame(raw)
    if (!parsed.ok) {
      // 还没有实例标识时无法回包，只能拒绝就绪；有实例则按 bad-params 回。
      if (hello === undefined) {
        rejectReady(new Error(`${parsed.error.path}: ${parsed.error.message}`))
        port.close()
        resolveDone()
        return
      }
      // 帧非法时仍要按原 id 回执，否则调用方会一直等结果。
      const rawId =
        typeof raw === 'object' && raw !== null && typeof (raw as { id?: unknown }).id === 'string'
          ? (raw as { id: string }).id
          : ''
      fail(rawId, new RpcError(parsed.error.code, `${parsed.error.path}: ${parsed.error.message}`))
      return
    }
    const frame = parsed.value
    if (frame.t === 'hello') {
      if (hello !== undefined) return
      hello = frame
      send({
        t: 'ready',
        protocol: PROTOCOL_VERSION,
        hostInstanceId: frame.hostInstanceId,
        pid: options.pid ?? process.pid,
        hostVersion,
      })
      const next = createService(frame)
      bind(next)
      resolveReady()
      void next.start()
      return
    }
    handleCall(frame)
  }

  const off = port.onMessage(onFrame)

  return {
    ready,
    done,
    async dispose() {
      if (!closing) {
        closing = true
        off()
        await service?.dispose()
        port.close()
        resolveDone()
      }
    },
  }
}

interface ParentPort {
  postMessage(message: unknown): void
  on(event: 'message', listener: (event: { data: unknown }) => void): void
  off(event: 'message', listener: (event: { data: unknown }) => void): void
}

/**
 * Electron utilityProcess 入口：直接用 parentPort 收发帧。
 * parentPort 这一对连接只有父子两端可达，不需要再转一层 MessageChannel。
 */
export function serveHostProcess(
  options: { env?: NodeJS.ProcessEnv; hostVersion?: string } = {},
): void {
  const parent = (process as unknown as { parentPort?: ParentPort }).parentPort
  if (parent === undefined) {
    throw new Error('host process must be started by Electron utilityProcess')
  }
  const port: HostPort = {
    postMessage: (message) => parent.postMessage(message),
    onMessage: (listener) => {
      const handler = (event: { data: unknown }): void => listener(event.data)
      parent.on('message', handler)
      return () => parent.off('message', handler)
    },
    close: () => undefined,
  }
  runHostProcess({
    port,
    ...(options.env === undefined ? {} : { env: options.env }),
    ...(options.hostVersion === undefined ? {} : { hostVersion: options.hostVersion }),
  })
}
