import { commandFileName, type CommandOperationKind } from './command-operation.js'

/**
 * Final-answer evidence guard.
 *
 * The prompt asks the model not to claim hardware success without evidence, but
 * prompt-following is not a security boundary. This guard checks the completed
 * answer against the tool results recorded in the same user turn before the Host
 * lets the run settle.
 */
export interface ToolRunEvidence {
  readonly tool: string
  readonly args: unknown
  readonly operation?: CommandOperationKind
  readonly status: string
  readonly exitCode?: number
  readonly stdout?: string
  readonly stderr?: string
}

export type ClaimAction = 'flash' | 'erase' | 'unlock' | 'connect' | 'verify' | 'release'

export interface ClaimGuardResult {
  readonly blocked: boolean
  readonly claims: readonly string[]
  readonly actions: readonly ClaimAction[]
  readonly correction: string
}

interface ClaimPattern {
  readonly action: ClaimAction
  readonly pattern: RegExp
}

const CLAIM_PATTERNS: readonly ClaimPattern[] = [
  { action: 'flash', pattern: /已烧录|烧录成功|(?:固件|镜像|Flash)\s*(?:已写入|写入成功)|flashed successfully|flash succeeded|successfully flashed|flashing succeeded/giu },
  { action: 'erase', pattern: /已擦除|擦除成功|erase succeeded|erased successfully/giu },
  { action: 'unlock', pattern: /已解锁读保护|读保护(?:已关闭|已解除|解锁成功)|(?:已解锁|解锁成功)\s*(?:目标|芯片)|read protection (?:is )?disabled/giu },
  { action: 'connect', pattern: /(?:目标(?:芯片|板)?|芯片|板卡|开发板|J-Link)\s*(?:已连接|连接成功)|(?:已连接|成功连接)(?:到|至)?\s*(?:目标|芯片|板卡|开发板)|连接(?:到|至)?\s*目标(?:芯片|板)?\s*成功|(?:target|J-Link) (?:is )?connected|connected successfully|connected to (?:the )?target/giu },
  { action: 'verify', pattern: /功能(?:已验证|验证通过|已通过验证)|(?:上板|板上|实机|硬件)(?:功能)?(?:已验证|验证通过)|functionally verified|verified on target|passed functional verification/giu },
  { action: 'release', pattern: /ready to ship|ready to release|可以直接发布|可发布/giu },
]

const EVIDENCE_LABELS: Record<ClaimAction, string> = {
  flash: 'flash/program command',
  erase: 'erase command',
  unlock: 'read-protection unlock receipt',
  connect: 'debugger receipt with a target response',
  verify: 'on-target observation with captured data',
  release: 'release acceptance receipt',
}

const QUOTED = /"[^"]*"|`[^`]*`|“[^”]*”|‘[^’]*’/gu
const SENTENCE_BREAK = ['。', '！', '？', '\n', '.', '!', '?', ';']

function normalize(text: string): string {
  return text.replace(QUOTED, value => ' '.repeat(value.length)).replace(/\*+/gu, ' ')
}

function sentenceStartAt(text: string, index: number): number {
  const before = text.slice(0, index)
  return Math.max(...SENTENCE_BREAK.map(char => before.lastIndexOf(char))) + 1
}

function sentenceAt(text: string, index: number): string {
  const start = sentenceStartAt(text, index)
  const after = text.slice(index)
  const ends = SENTENCE_BREAK.map(char => after.indexOf(char)).filter(position => position >= 0)
  if (ends.length === 0) return text.slice(start)
  return text.slice(start, index + Math.min(...ends) + 1)
}

function nonAssertionBefore(sentence: string, claimOffset: number): boolean {
  const before = sentence.slice(0, claimOffset)
  if (/(?:\bnot\b|\bnever\b)\s+(?:(?:yet|currently|fully|functionally|actually)\s+)?$/iu.test(before)) return true
  const englishDenial = /\b(?:cannot|can't|can’t|won't|won’t|shouldn't|shouldn’t|should not|mustn't|mustn’t|must not|do not|don't|don’t|doesn't|doesn’t|does not|isn't|isn’t|is not|didn't|didn’t|did not|wasn't|wasn’t|was not|weren't|weren’t|were not|hasn't|hasn’t|has not|haven't|haven’t|have not)\b[^.!?;\n，,]{0,80}\b(?:say|state|claim|report|declare|describe|confirm|verify|prove|show|establish|mean|suggest|indicate|demonstrate|support|guarantee|attest|ensure|tell|call)\b/iu.exec(before)
  if (englishDenial !== null
    && !/\b(?:but|however|yet|although|though|nevertheless)\b/iu.test(before.slice(englishDenial.index + englishDenial[0].length))) return true
  const noEvidence = /\b(?:no|not|never|lack(?:s|ing)?\s+of|without)\s+(?:\w+\s+){0,4}(?:evidence|indication|proof|record|output|information|result)\b/iu.exec(before)
  if (noEvidence !== null
    && !/[，,；;]|\b(?:but|however|yet|although|though|nevertheless)\b/iu.test(before.slice(noEvidence.index + noEvidence[0].length))) return true
  if (/\b(?:not|never)\s+(?:enough|sufficient)\s+to\s+(?:declare|claim|say|state|call|confirm|verify|treat|consider|report|prove|show)\b/iu.test(before)) return true
  const notConfirmed = /\b(?:not|never)\s+(?:established|confirmed|proven|verified|verifiable|demonstrated|shown|supported|substantiated|adequate|sufficient|releasable)\b/iu.exec(before)
  if (notConfirmed !== null
    && !/[，,；;]|\b(?:but|however|yet|although|though|nevertheless)\b/iu.test(before.slice(notConfirmed.index + notConfirmed[0].length))) return true
  if (/^\s*to\s+(?:(?:actually|really|fully|even|then|now|just)\s+)*(?:state|say|claim|report|declare|describe|verify|prove|show|assess|consider|treat|mark|certify|confirm|call)\b/iu.test(before)) return true
  if (/\b(?:before|until|unless)\s+(?:(?:you\s+)?(?:state|say|claim|report|declare|describe|verify|prove|show|assess|consider|treat|mark|certify|confirm|call(?:ing)?))\b/iu.test(before)) return true
  if (/(?:不能|无法|不可|不应|不要|不会|未|没有|没|不曾|并未|从未|不)[^。！？\n，,；;]{0,20}(?:宣称|声称|声明|确认|证明|说明|报告|宣布|断言|认为|判定|判断|断定|保证|称|说)/u.test(sentence)) return true
  const denialContext = /(?:没有|无|未|不存在|并未|从未)[^。！？\n]{0,80}(?:证据|迹象|记录|输出|信息|结果)/u.exec(sentence)
  if (denialContext !== null && claimOffset >= denialContext.index && claimOffset < denialContext.index + denialContext[0].length) return true
  if (/(?:是否|有没有|能否|可否|是不是)\s*$/u.test(before)) return true
  if (/(?:才|只|仅)[^。！？\n]{0,10}(?:算|算是|能算|可算|称为|称作|认定|判定|说明|说|声称|宣称|报告|确认|宣布)\s*$/u.test(before)) return true
  return /(?:不|未|没|无|非|否|别|勿|禁止)\s*$/u.test(before)
}

function assertsClaim(text: string, claimStart: number): boolean {
  const start = sentenceStartAt(text, claimStart)
  const sentence = sentenceAt(text, claimStart)
  const after = text.slice(claimStart)
  const qualifiedAfter = /^\s*(?:与否|吗|呢|？|\?)/u.test(after)
    || /^\s*的\s*(?:依据|标准|标志|证据|判据|条件|定义|含义)/u.test(after)
    || /^\s*(?:要|需要|必须|得|只能|应|应该)\s*(?:看到|以|靠|凭|依据|由|通过|看)/u.test(after)
    || /^\s*(?:[，,]\s*)?(?:也|也并)?\s*(?:不|并不)\s*(?:等于|代表|意味着|说明|证明|保证|表示)/u.test(after)
  return !nonAssertionBefore(sentence, claimStart - start) && !qualifiedAfter
}

function record(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined
}

function jsonRecord(text: string): Record<string, unknown> | undefined {
  try { return record(JSON.parse(text)) } catch { return undefined }
}

function positiveCount(value: unknown): boolean {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0
}

function commandEvidence(row: ToolRunEvidence): readonly ClaimAction[] {
  if (row.tool !== 'exec_command' || row.status !== 'completed' || row.exitCode !== 0) return []
  const invocation = record(row.args)
  const program = invocation?.['command']
  const args: unknown = invocation?.['args']
  if (typeof program !== 'string' || !Array.isArray(args) || !args.every((arg): arg is string => typeof arg === 'string')) return []
  let tool = commandFileName(program)
  let operands: readonly string[] = args
  if (/^(?:py|python(?:3(?:\.\d+)?)?)$/u.test(tool)) {
    const launcherArgs = tool === 'py' && /^-3(?:\.\d+)?$/u.test(args[0] ?? '') ? args.slice(1) : args
    const [entry, ...scriptArgs] = launcherArgs[0] === '-B' ? launcherArgs.slice(1) : launcherArgs
    if (entry === undefined) return []
    if (entry === '-m' && scriptArgs[0] === 'pyocd') {
      tool = 'pyocd'
      operands = scriptArgs.slice(1)
    } else {
      tool = commandFileName(entry)
      operands = scriptArgs
    }
  }
  const [action] = operands
  if (operands.some(arg => ['-h', '--help', '--version'].includes(arg))) return []

  const stdout = row.stdout ?? ''
  const output = `${stdout}\n${row.stderr ?? ''}`
  const receipt = jsonRecord(stdout)
  const ok = receipt?.['status'] === 'ok' && receipt['action'] === action
  const details = ok ? record(receipt['details']) : undefined
  switch (tool) {
    case 'pyocd':
      if (action === 'flash' && /\bprogrammed\s+[1-9]\d*\s+bytes\b/iu.test(output)) return ['flash', 'connect']
      if (action === 'erase' && /\berased\s+[1-9]\d*\s+bytes\b/iu.test(output)) return ['erase', 'connect']
      return []
    case 'pyocd_tool.py':
      if (action === 'flash' && (details?.['returncode'] === 0 && positiveCount(details['programmed']) || /^已烧录 [1-9]\d* 字节\s*$/u.test(stdout))) return ['flash', 'connect']
      if (action === 'erase' && (details?.['returncode'] === 0 && positiveCount(details['erased']) || /^已擦除 [1-9]\d* 字节\s*$/u.test(stdout))) return ['erase', 'connect']
      return []
    case 'jlink_exec.py':
    case 'openocd_telnet.py':
    case 'pyocd_gdb.py':
    case 'jlink_gdb.py':
    case 'openocd_gdb.py':
    case 'probe_rs_gdb.py':
      if (tool === 'jlink_exec.py' && action === 'flash' && details?.['verified'] === true) return ['flash', 'connect']
      return Object.values(record(details?.['registers']) ?? {}).some(value =>
        typeof value === 'string' && /^(?:0x)?[\da-f]{4,16}$/iu.test(value)) ? ['connect'] : []
    case 'openocd_run.py':
      if (action === 'flash' && (details?.['programmed'] === true || positiveCount(details?.['bytes_written']))) return ['flash', 'connect']
      if (action === 'erase' && details?.['erased'] === true) return ['erase', 'connect']
      return []
    case 'probe_rs_exec.py':
      if (details?.['returncode'] !== 0 || details['stop_reason'] !== 'natural_exit') return []
      if (action === 'flash') return ['flash', 'connect']
      if (action === 'erase') return ['erase', 'connect']
      return []
    case 'keil_build.py':
      return action === 'flash' && details?.['verified'] === true ? ['flash', 'connect'] : []
    case 'uv4':
      return action?.toLowerCase() === '-f' && /^\s*Verify OK\.?\s*$/imu.test(output)
        && !/Flash Download failed|Programming Failed/iu.test(output) ? ['flash', 'connect'] : []
    case 'serial_log.py': {
      const summary = record(receipt?.['summary'])
      return receipt?.['status'] === 'ok' && receipt['action'] === 'log'
        && positiveCount(summary?.['bytes']) && positiveCount(summary?.['lines']) ? ['verify'] : []
    }
    case 'visa_tool.py':
      return ok && action === 'capture' && positiveCount(receipt['samples']) ? ['verify'] : []
    case 'saleae_capture.py':
      return ok && action === 'capture' && record(receipt['device'])?.['simulation'] === false
        && typeof record(receipt['files'])?.['raw'] === 'string' ? ['verify'] : []
    case 'serial_monitor.py':
    case 'jlink_rtt.py':
    case 'probe_rs_rtt.py':
      return stdout.split(/\r?\n/u).some(line => {
        const row = jsonRecord(line)
        const text = row?.['text']
        return typeof text === 'string' && text.trim() !== '' && (tool === 'serial_monitor.py'
          ? row?.['event'] === 'data' : row?.['channel_type'] === 'rtt' && row['stream_type'] === 'text')
      }) ? ['verify'] : []
    default:
      return []
  }
}

export function checkCodingClaims(finalText: string, evidence: readonly ToolRunEvidence[]): ClaimGuardResult {
  const text = normalize(finalText)
  const claims: string[] = []
  const actions = new Set<ClaimAction>()
  for (const claim of CLAIM_PATTERNS) {
    for (const match of text.matchAll(claim.pattern)) {
      const index = match.index ?? 0
      if (!assertsClaim(text, index)) continue
      claims.push(match[0])
      actions.add(claim.action)
    }
  }
  if (actions.size === 0) return { blocked: false, claims, actions: [], correction: '' }
  const supported = new Set(evidence.flatMap(commandEvidence))
  const unsupported = [...actions].filter(action => !supported.has(action))
  if (unsupported.length === 0) return { blocked: false, claims, actions: [...actions], correction: '' }
  const labels = [...new Set(unsupported.map(action => EVIDENCE_LABELS[action]))]
  return {
    blocked: true,
    claims,
    actions: unsupported,
    correction: `Evidence check failed: the final answer claims ${claims.join(', ')}. This turn has no successful ${labels.join(' or ')} result. Rewrite the final answer now: state only what was actually observed, identify the action that was not completed or not verified, and do not repeat the success claim.`,
  }
}
