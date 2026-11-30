import type { CodingChangesView, CodingView } from '@agent-desktop/desktop-protocol'
import type { HardwareViews } from '../../../src/hardware-views-contract.js'
import styles from './UsartEvidencePanel.module.css'

export interface UsartProposalSummary {
  readonly pins: { readonly before: readonly string[]; readonly after: readonly string[] }
  readonly clock: { readonly before: string; readonly after: string }
  readonly baud?: { readonly before: number; readonly after: number }
  readonly reason: string
  readonly turnId: string
  readonly createdAt: string
}

type State = 'ok' | 'missing' | 'warning' | 'error'

function stageClass(state: State): string {
  return styles[`stage_${state}`] ?? ''
}

export function chipSupportState(view: HardwareViews): { state: State; result: string; detail: string } {
  const instance = view.peripheral.instances.find(item => item.name === 'USART1')
  const pa9 = view.pins.find(pin => pin.number === 42 && pin.pad === 'PA9'
    && pin.functions.some(item => item.signal === 'USART1_TX' && item.af === 1))
  const pa10 = view.pins.find(pin => pin.number === 43 && pin.pad === 'PA10'
    && pin.functions.some(item => item.signal === 'USART1_RX' && item.af === 1))
  if (instance === undefined || pa9 === undefined || pa10 === undefined) {
    return { state: 'missing', result: '未覆盖', detail: '知识包未同时声明 USART1、PA9/USART1_TX 与 PA10/USART1_RX' }
  }
  return { state: 'ok', result: '已支持', detail: 'USART1 · PA9 #42 USART1_TX · PA10 #43 USART1_RX' }
}

export function sourceState(view: HardwareViews): { state: State; result: string; detail: string } {
  const evidence = view.sourceEvidence
  if (evidence.status === 'unavailable') return { state: 'error', result: '不可读', detail: evidence.problem ?? '无法读取工程源码' }
  if (evidence.status === 'not-detected') return { state: 'missing', result: '尚未识别占用', detail: '工程源码中未找到 USART1 初始化或 PA9/PA10 配置' }
  const first = evidence.matches[0]
  return {
    state: 'ok',
    result: '已识别',
    detail: `${first?.path ?? evidence.files[0] ?? '源码'}:${first?.line ?? 1}${evidence.baudRate === undefined ? '' : ` · ${evidence.baudRate} bps`}`,
  }
}

export function proposalState(proposal: UsartProposalSummary | undefined): { state: State; result: string; detail: string } {
  if (proposal === undefined) return { state: 'missing', result: '本轮无建议', detail: '等待只读 proposal（绑定 projectRoot、sessionId、turnId）' }
  const baud = proposal.baud === undefined ? '' : ` · ${proposal.baud.before} → ${proposal.baud.after} bps`
  return {
    state: 'ok',
    result: '已读取',
    detail: `${proposal.pins.before.join('/')} → ${proposal.pins.after.join('/')} · ${proposal.clock.before} → ${proposal.clock.after}${baud}`,
  }
}

/** 只消费 Host 校验并回传的完成记录；失败、取消或旧轮次的原始参数不展示。 */
export function proposalFromCoding(coding: Pick<CodingView, 'messages'> | undefined): UsartProposalSummary | undefined {
  const messages = coding?.messages ?? []
  const lastUser = [...messages].reverse().find(message => message.role === 'user')
  const turnMessages = lastUser === undefined ? messages : messages.filter(message => message.turnId === lastUser.turnId)
  for (const message of [...turnMessages].reverse()) {
    for (const block of [...message.blocks].reverse()) {
      if (block.type !== 'tool-call' || block.name !== 'mcu_usart_proposal' || block.status !== 'completed' || block.usartProposal === undefined) continue
      const proposal = block.usartProposal
      return {
        pins: proposal.pins,
        clock: proposal.clock,
        ...(proposal.baud === undefined ? {} : { baud: proposal.baud }),
        reason: proposal.reason,
        turnId: message.turnId,
        createdAt: new Date(message.timestamp).toISOString(),
      }
    }
  }
  return undefined
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')
}

/** 只读取 `USART1` 对应句柄之后的 BaudRate，忽略同一文件里其他 UART 的配置。 */
function usart1Baud(text: string | null): number | undefined {
  if (text === null) return undefined
  const instances = [...text.matchAll(/\b([A-Za-z_]\w*)\s*\.\s*Instance\s*=\s*USART1\b/gu)]
  const instance = instances.at(-1)
  if (instance === undefined) return undefined
  const handle = instance[1]
  const index = instance.index
  if (handle === undefined || index === undefined) return undefined
  const baud = [...text.slice(index).matchAll(
    new RegExp(`\\b${escapeRegExp(handle)}\\s*\\.\\s*Init\\.BaudRate\\s*=\\s*(\\d+)`, 'gu'),
  )][0]
  if (baud === undefined) return undefined
  const value = Number(baud[1])
  return Number.isSafeInteger(value) && value > 0 ? value : undefined
}

/** 只承认当前用户轮次、当前文件工具返回的 fileDiffs，且 USART1 句柄的前后波特率真实变化。 */
export function writtenState(
  changes: CodingChangesView | undefined,
  coding: Pick<CodingView, 'messages'> | undefined,
): { state: State; result: string; detail: string } {
  if (changes === undefined && coding === undefined) return { state: 'missing', result: '尚未写入', detail: '本轮尚无文件变更回执' }
  const messages = coding?.messages ?? []
  const lastUser = [...messages].reverse().find(message => message.role === 'user')
  const turnMessages = lastUser === undefined ? messages : messages.filter(message => message.turnId === lastUser.turnId)
  for (const message of [...turnMessages].reverse()) {
    for (const block of [...message.blocks].reverse()) {
      if (block.type !== 'tool-call' || block.status !== 'completed' || block.fileDiffs === undefined) continue
      for (const diff of block.fileDiffs) {
        if (!/\.(?:c|h|cpp|hpp)$/iu.test(diff.path)) continue
        const before = usart1Baud(diff.oldText)
        const after = usart1Baud(diff.newText)
        if (before === undefined || after === undefined || before === after) continue
        return { state: 'ok', result: '已写入', detail: `${diff.path} · ${before} → ${after} bps` }
      }
    }
  }
  return { state: 'missing', result: '尚未写入', detail: '本轮没有 USART1 源码文件的实际 Diff' }
}

function sameProjectPath(left: string, right: string): boolean {
  const normalize = (value: string): string => value.replaceAll('/', '\\').replace(/\\+$/u, '').toLowerCase()
  return normalize(left) === normalize(right)
}

export function buildState(
  coding: Pick<CodingView, 'messages'> | undefined,
  view?: Pick<HardwareViews, 'projectRoot' | 'sourceEvidence'>,
): { state: State; result: string; detail: string } {
  const messages = coding?.messages ?? []
  const lastUser = [...messages].reverse().find(message => message.role === 'user')
  const turnMessages = lastUser === undefined ? messages : messages.filter(message => message.turnId === lastUser.turnId)
  const observation = [...turnMessages].reverse()
    .flatMap(message => message.observations ?? [])
    .find(item => item.stage === 'build')
  if (observation === undefined) return { state: 'missing', result: '未运行', detail: '本轮尚无构建回执' }
  if (observation.status === 'failed') return { state: 'error', result: '失败', detail: '构建回执显示失败，不能把已写入当成构建成功' }
  if (observation.status === 'insufficient-evidence') return { state: 'warning', result: '证据不足', detail: '构建回执不完整，或构建后本轮又修改了源码' }
  if (view !== undefined) {
    if (observation.project === undefined) return { state: 'warning', result: '归属不明', detail: '构建回执没有工程路径，不能挂到当前工程' }
    if (!sameProjectPath(observation.project, view.projectRoot)) return { state: 'error', result: '归属不符', detail: '构建回执属于其他工程' }
    if (view.sourceEvidence.buildTarget !== undefined && observation.target !== view.sourceEvidence.buildTarget) {
      return { state: 'error', result: '归属不符', detail: `构建回执 target 为 ${observation.target ?? '未知'}，当前工程为 ${view.sourceEvidence.buildTarget}` }
    }
  }
  if (observation.target === undefined || observation.target === '' || observation.sourceManifestSha256 === undefined || observation.artifactSha256 === undefined) {
    return { state: 'warning', result: '证据不足', detail: '构建回执缺少 target、源码摘要或产物摘要' }
  }
  return { state: 'ok', result: '通过', detail: `构建回执 errors=0 · ${observation.target} · ${observation.sourceManifestSha256.slice(0, 15)}…` }
}

export function UsartEvidencePanel({
  view,
  coding,
  changes,
  proposal,
  open = true,
}: {
  readonly view: HardwareViews
  readonly coding?: Pick<CodingView, 'messages'> | undefined
  readonly changes?: CodingChangesView | undefined
  readonly proposal?: UsartProposalSummary | undefined
  readonly open?: boolean
}) {
  const effectiveProposal = proposal ?? proposalFromCoding(coding)
  const stages = [
    ['芯片支持', 'chip_supported', chipSupportState(view)],
    ['源码识别', 'source_detected', sourceState(view)],
    ['本轮建议', 'proposed', proposalState(effectiveProposal)],
    ['已写入', 'written', writtenState(changes, coding)],
    ['构建', 'build', buildState(coding, view)],
  ] as const
  return (
    <details className={styles.panel} open={open}>
      <summary className={styles.summary}>
        <h2>USART1 证据链</h2>
        <span>{stages.map(([label, , state]) => `${label}: ${state.result}`).join(' · ')}</span>
      </summary>
      <ol className={styles.stages} aria-label="USART1 证据链">
        {stages.map(([label, id, state]) => (
          <li key={id} className={`${styles.stage} ${stageClass(state.state)}`} data-stage={id}>
            <span className={styles.label}>{label}</span>
            <strong>{state.result}</strong>
            <small>{state.detail}</small>
          </li>
        ))}
      </ol>
    </details>
  )
}
