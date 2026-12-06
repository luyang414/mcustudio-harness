import type { TranscriptMessage } from '@mcustudio/agent-host'
import type { CodingPromptAttachments, CodingSettlementView, CodingToolCallView } from '@mcustudio/desktop-protocol'
import type { HostMessageEntry } from '@mcustudio/runtime-pi'
import { restoreModelRetries } from '../coding-messages.js'
import type { ToolRunEvidence } from '../claim-guard.js'
import { TurnChangesRecorder } from '../turn-changes.js'
import type { TurnChangesStore } from '../turn-changes-store.js'

type GitSnapshotState = 'available' | 'not-repository' | 'unavailable' | 'failed'
export interface GitWorktreeSnapshot {
  readonly state: GitSnapshotState
  readonly entries: ReadonlyMap<string, string>
  /** 归一化键对应的原始路径拼写，供 Windows 大小写不敏感比较后仍按真实文件名读取。 */
  readonly names?: ReadonlyMap<string, string>
  readonly index: ReadonlyMap<string, string>
  readonly truncated: boolean
  readonly indexTruncated: boolean
  /** 读取时的 HEAD 提交；用于识别轮次内产生的提交（撤回不能跨提交恢复）。 */
  readonly head?: string
  /** 工作区相对仓库根的前缀；用于把状态路径还原成 `rev:path`。 */
  readonly prefix?: string
  readonly message?: string
}

interface CodingRunState {
  runId: string
  turnId?: string
  messageTurnId?: string
  settlement?: CodingSettlementView
  attachmentDisplay?: CodingPromptAttachments
  state: 'idle' | 'running' | 'cancelled' | 'failed'
  startedAt: number

}

/** State shared by turn execution, its event handler and the Coding snapshot projection. */
export class CodingTurnRuntime {
  run: CodingRunState | undefined
  turn: Promise<void> | undefined
  /** A prompt waits for settlement cleanup before returning. */
  turnEnding: Promise<void> | undefined
  /** Only set while capturing the Git snapshot at settlement. */
  turnEndScan: Promise<void> | undefined
  turnStarting = false
  pendingTurnStart: { aborted: boolean } | undefined
  turnFailure: unknown
  /** Pi's turn id for the active user message. */
  activeTurnKey: string | undefined

  transcript: TranscriptMessage[] = []
  history: readonly HostMessageEntry[] = []
  historyTurnCount = 0
  streamingAssistant = ''
  streamingMessage: Extract<HostMessageEntry['message'], { role: 'assistant' }> | undefined
  modelRetries: ReturnType<typeof restoreModelRetries> = restoreModelRetries([])
  readonly toolCalls: Array<{ -readonly [K in keyof CodingToolCallView]: CodingToolCallView[K] }> = []
  readonly liveToolCalls = new Map<string, this['toolCalls'][number]>()
  readonly toolInputs = new Map<string, Pick<ToolRunEvidence, 'args' | 'operation'>>()
  toolEvidence: ToolRunEvidence[] = []
  claimGuardAttempts = 0
  sourceChangedAfterBuild = false

  readonly changedFiles = new Set<string>()
  readonly fileBackups = new Map<string, Buffer | null | 'directory'>()
  readonly fileAfterChanges = new Map<string, Buffer | null>()
  readonly fileConflicts = new Set<string>()
  readonly movePairs: Array<{ from: string; to: string }> = []
  fileSnapshotVersion = 0
  turnBaseline: GitWorktreeSnapshot | undefined
  turnEndSnapshot: GitWorktreeSnapshot | undefined
  private readonly recorders = new Map<string, TurnChangesRecorder>()
  private firstTurnQueue: Promise<void> = Promise.resolve()

  constructor(private readonly readBlob: ConstructorParameters<typeof TurnChangesRecorder>[0]['readBlob'],
    private readonly changesStore?: TurnChangesStore) {}

  running(): boolean { return this.run?.state === 'running' }
  finalizing(): boolean { return this.turn === undefined && this.turnEnding !== undefined }

  resetRun(runId: string): void {
    this.run = { runId, state: 'idle', startedAt: Date.now() }
  }

  async settleFinalizing(): Promise<void> {
    if (!this.finalizing()) return
    const ending = this.turnEnding
    if (ending !== undefined) await ending.catch(() => undefined)
  }

  /** First submission and preset changes use the same gate. */
  async acquireFirstTurnGate(): Promise<() => void> {
    let release!: () => void
    const slot = new Promise<void>(resolve => { release = resolve })
    const previous = this.firstTurnQueue
    this.firstTurnQueue = slot
    await previous
    return release
  }

  clearFileSnapshots(keepBaseline = false): void {
    this.fileSnapshotVersion += 1
    this.fileBackups.clear()
    this.fileAfterChanges.clear()
    this.fileConflicts.clear()
    this.movePairs.length = 0
    // Reverting keeps the original range for change classification on refresh.
    if (!keepBaseline) {
      this.turnBaseline = undefined
      this.turnEndSnapshot = undefined
    }
  }

  clearSessionView(): void {
    this.transcript = []
    this.activeTurnKey = undefined
    this.changedFiles.clear()
    this.clearFileSnapshots()
    this.toolCalls.length = 0
    this.liveToolCalls.clear()
    this.streamingAssistant = ''
    this.history = []
    this.historyTurnCount = 0
    this.modelRetries = restoreModelRetries([])
    this.streamingMessage = undefined
  }

  changes(sessionId: string): TurnChangesRecorder | undefined {
    return this.recorders.get(sessionId)
  }

  changesFor(sessionId: string): TurnChangesRecorder {
    let recorder = this.recorders.get(sessionId)
    if (recorder === undefined) {
      recorder = new TurnChangesRecorder({ readBlob: this.readBlob, warn: message => { console.warn(message) } },
        this.changesStore === undefined ? undefined : { store: this.changesStore, sessionId })
      this.recorders.set(sessionId, recorder)
    }
    return recorder
  }

  disposeChanges(sessionId: string): void {
    const recorder = this.recorders.get(sessionId)
    if (recorder === undefined) return
    this.recorders.delete(sessionId)
    void recorder.dispose()
  }

  async disposeAllChanges(): Promise<void> {
    await Promise.all([...this.recorders.values()].map(recorder => recorder.dispose()))
    this.recorders.clear()
  }
}
