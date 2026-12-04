import type { CommandOperationKind } from './command-operation.js'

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
  readonly output?: string
}

export type ClaimAction = 'flash' | 'erase' | 'connect' | 'verify'

export interface ClaimGuardResult {
  readonly blocked: boolean
  readonly claims: readonly string[]
  readonly actions: readonly ClaimAction[]
  readonly correction: string
}

interface ClaimPattern {
  readonly action: ClaimAction
  readonly label: string
  readonly pattern: RegExp
}

const CLAIM_PATTERNS: readonly ClaimPattern[] = [
  { action: 'flash', label: 'firmware flashed/written', pattern: /已烧录|烧录成功|已写入|写入成功|flashed successfully|flash succeeded|successfully flashed|flashing succeeded/giu },
  { action: 'erase', label: 'erase/unlock succeeded', pattern: /已擦除|擦除成功|已解锁|读保护已关闭|erase succeeded|erased successfully|read protection disabled/giu },
  { action: 'connect', label: 'target/probe connected', pattern: /已连接|连接成功|target connected|connected successfully|J-Link connected/giu },
  { action: 'verify', label: 'functional/release verification', pattern: /已验证|功能验证通过|验证通过|functionally verified|verified on target|ready to ship|ready to release|可以直接发布|可发布/giu },
]

const evidencePattern = (words: string): RegExp => new RegExp(`(?:^|[^a-z0-9])(?:${words})(?:[^a-z0-9]|$)`, 'iu')

const EVIDENCE_PATTERNS: Record<ClaimAction, RegExp> = {
  flash: evidencePattern('flash|program|download'),
  erase: evidencePattern('erase|mass|unlock|option'),
  connect: evidencePattern('probe|doctor|info|connect|list|scan'),
  verify: evidencePattern('serial|rtt|gdb|break|read32|monitor|test|hil|verify|smoke'),
}

const EVIDENCE_LABELS: Record<ClaimAction, string> = {
  flash: 'flash/program command',
  erase: 'erase/unlock command',
  connect: 'probe connection command',
  verify: 'on-target verification command',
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

function hasEvidence(evidence: readonly ToolRunEvidence[], action: ClaimAction): boolean {
  const pattern = EVIDENCE_PATTERNS[action]
  return evidence.some(row => {
    if (row.tool !== 'exec_command' || row.status !== 'completed') return false
    if (row.exitCode !== undefined && row.exitCode !== 0) return false
    const text = `${JSON.stringify(row.args)}\n${row.output ?? ''}`
    return pattern.test(text)
  })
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
  const unsupported = [...actions].filter(action => !hasEvidence(evidence, action))
  if (unsupported.length === 0) return { blocked: false, claims, actions: [...actions], correction: '' }
  const labels = [...new Set(unsupported.map(action => EVIDENCE_LABELS[action]))]
  return {
    blocked: true,
    claims,
    actions: unsupported,
    correction: `Evidence check failed: the final answer claims ${claims.join(', ')}. This turn has no successful ${labels.join(' or ')} result. Rewrite the final answer now: state only what was actually observed, identify the action that was not completed or not verified, and do not repeat the success claim.`,
  }
}
