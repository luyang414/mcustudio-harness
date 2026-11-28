import { basename, isAbsolute, relative, resolve } from 'node:path'
import type { HostMessageEntry } from '@agent-desktop/runtime-pi'
import type { Observation, ReceiptEvidenceRef } from '@agent-desktop/desktop-protocol'

export interface CapturedReceipt {
  readonly ref: ReceiptEvidenceRef
  readonly stdout?: string
  readonly complete: boolean
  readonly cwd?: string
  readonly executionState?: 'cancelled' | 'timed-out'
}

const PARSER_VERSION = 1
const ODR_READ = /^(?:p|print)(?:\/x)?\s+LED_PORT\s*->\s*ODR\s*$/u
const PY32F072_GPIOB_ODR = 0x50000414
const BUNDLED_MCU_SCRIPTS = {
  'keil/scripts/keil_build.py': 'keil',
  'pyocd/scripts/pyocd_tool.py': 'flash',
  'pyocd/scripts/pyocd_gdb.py': 'gdb',
  'serial/scripts/serial_send.py': 'serial',
} as const

function object(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : undefined
}

function parseReceipt(stdout: string | undefined): Record<string, unknown> | undefined {
  if (stdout === undefined) return undefined
  try {
    return object(JSON.parse(stdout))
  } catch {
    return undefined
  }
}

function commandSource(skillsRoot: string, raw: unknown) {
  const input = object(raw)
  const command = input?.['command']
  const args: unknown = input?.['args']
  if (typeof command !== 'string' || !/^(?:python(?:3(?:\.\d+)?)?|py)(?:\.exe)?$/iu.test(basename(command))
    || !Array.isArray(args) || args.some(value => typeof value !== 'string')) return undefined
  const argv = args as string[]
  const scriptIndex = argv[0] === '-B' || argv[0] === '-u' ? 1 : 0
  const script = argv[scriptIndex]
  if (script === undefined || !isAbsolute(script)) return undefined
  const key = relative(skillsRoot, script).replaceAll('\\', '/')
  if (!Object.hasOwn(BUNDLED_MCU_SCRIPTS, key)) return undefined
  return { source: BUNDLED_MCU_SCRIPTS[key as keyof typeof BUNDLED_MCU_SCRIPTS], args: argv.slice(scriptIndex + 1) }
}

function validCount(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
}

function option(args: readonly string[], name: string): string | undefined {
  const options = args.flatMap((arg, index) => arg === name ? [args[index + 1]]
    : arg.startsWith(name + '=') ? [arg.slice(name.length + 1)] : [])
  return options.length === 1 ? options[0] : undefined
}

function artifact(value: unknown, ref: ReceiptEvidenceRef): ArtifactIdentity | undefined {
  const row = object(value)
  const path = row?.['path']
  const sha256 = row?.['sha256']
  if (typeof path !== 'string' || !isAbsolute(path) || typeof sha256 !== 'string' || !/^[\da-f]{64}$/u.test(sha256)) return undefined
  return { ref, path, sha256 }
}

/** Only command arguments and the committed receipt contribute observations. */
export function observeMcuCommand(skillsRoot: string, args: unknown, input: CapturedReceipt, build?: ArtifactIdentity): readonly Observation[] {
  const invocation = commandSource(skillsRoot, args)
  if (invocation === undefined) return []
  const receipt = parseReceipt(input.stdout)
  const details = object(receipt?.['details'])
  const scope = { evidence: [input.ref], parserVersion: PARSER_VERSION }
  const item = (subject: string, reason: string) => ({ ...scope, id: `${input.ref.messageId}:${subject}`, reason })
  const usable = input.complete && receipt !== undefined && (receipt['schemaVersion'] === undefined || receipt['schemaVersion'] === 1)
  if (invocation.source === 'gdb' && invocation.args[0] === 'run') {
    const target = option(invocation.args, '--target')
    const requestedRead = invocation.args.includes('--commands') && invocation.args.some(arg => ODR_READ.test(arg.trim()))
    const read = target !== undefined && /^PY32F072(?:x[AB])?$/iu.test(target)
      ? observeGdbLedRead(input, PY32F072_GPIOB_ODR, requestedRead) : undefined
    const breakpoint = usable && receipt?.['action'] === 'run' && receipt['status'] === 'ok' && details?.['returncode'] === 0 && typeof details?.['output'] === 'string'
      ? /^Breakpoint \d+, (HAL_UART_Receive_IT)\b/mu.exec(details['output'])?.[1] : undefined
    return [
      ...(breakpoint === undefined ? [] : [{ ...item('breakpoint', 'breakpoint-hit'), subject: 'debug.breakpoint', stage: 'debug', status: 'verified', value: breakpoint } as const]),
      ...(read === undefined ? [] : [read]),
    ]
  }
  if (invocation.source === 'keil' && (invocation.args[0] === 'build' || invocation.args[0] === 'rebuild')) {
    const errors = object(receipt?.['metrics'])?.['errors']
    if (usable && receipt?.['action'] === invocation.args[0] && validCount(errors)) {
      return [{ ...item('build', 'keil-build-receipt'), subject: 'build.errors', stage: 'build',
        status: receipt?.['status'] === 'ok' && errors === 0 ? 'verified' : 'failed', value: errors }]
    }
    return [{ ...item('build', 'build-receipt-unavailable'), subject: 'build.errors', stage: 'build', status: 'insufficient-evidence' }]
  }
  if (invocation.source === 'flash' && invocation.args[0] === 'flash') {
    const programmed = details?.['programmed'] ?? 0
    const identical = details?.['identical'] ?? 0
    const reported = usable && receipt?.['action'] === 'flash' && receipt['status'] === 'ok' && details?.['returncode'] === 0
      && validCount(programmed) && validCount(identical) && programmed + identical > 0
    const dispatched = object(details?.['dispatchedHex'])
    const requestedPath = option(invocation.args, '--file')
    const target = option(invocation.args, '--target')
    const probe = option(invocation.args, '--probe')
    const identity = reported && requestedPath !== undefined && input.cwd !== undefined && target !== undefined && probe !== undefined
      && dispatched?.['target'] === target && dispatched['probe'] === probe && option(invocation.args, '--exe') === undefined
      ? artifact(dispatched, input.ref) : undefined
    const bound = identity !== undefined && relative(resolve(input.cwd!, requestedPath!), identity.path) === '' && artifactsMatch(build, identity)
    return [
      { ...item('flash', reported ? 'tool-image-acknowledged' : 'target-image-unverified'), subject: 'flash.image', stage: 'flash',
        status: reported ? 'verified' : 'insufficient-evidence', ...(reported ? { value: { programmed, identical } } : {}) },
      { ...item('binding', bound ? 'image-content-matched' : 'build-image-binding-unavailable'), subject: 'flash.image_binding', stage: 'flash',
        status: bound ? 'verified' : 'unverified', ...(bound ? { value: 'matched', evidence: [build!.ref, input.ref] } : {}) },
    ]
  }
  if (invocation.source === 'serial' && invocation.args[0] === 'send') {
    const echo = (status: Observation['status'], reason: string, value?: 'pass' | 'mismatch'): Observation => ({
      ...item('echo', reason), subject: 'serial.echo', stage: 'function', status, ...(value === undefined ? {} : { value }),
    })
    const currentBuild: Observation = { ...item('echo-build', 'target-echo-link-unavailable'),
      subject: 'serial.current_build', stage: 'function', status: 'unverified' }
    if (input.executionState !== undefined) {
      return [echo('insufficient-evidence', input.executionState === 'cancelled' ? 'serial-send-cancelled' : 'serial-send-timed-out'), currentBuild]
    }
    if (!usable || receipt?.['action'] !== 'send' || receipt['status'] !== 'ok'
      || !invocation.args.includes('--hex') || !invocation.args.includes('--wait-response')) {
      return [echo('insufficient-evidence', 'serial-echo-receipt-unavailable'), currentBuild]
    }
    const { tx, tx_bytes: bytes, rx_hex: rx, rx_bytes: rxBytes } = details ?? {}
    if (typeof tx !== 'string' || typeof rx !== 'string' || !validCount(bytes) || bytes === 0) {
      return [echo('insufficient-evidence', 'serial-echo-fields-unavailable'), currentBuild]
    }
    const payload = tx.trim().toLowerCase().split(/\s+/u)
    const received = rx.trim() === '' ? [] : rx.trim().toLowerCase().split(/\s+/u)
    if (payload.length !== bytes || !payload.every(byte => /^[\da-f]{2}$/u.test(byte))
      || rxBytes !== received.length || !received.every(byte => /^[\da-f]{2}$/u.test(byte))) {
      return [echo('insufficient-evidence', 'serial-echo-fields-invalid'), currentBuild]
    }
    const matched = received.some((_, index) => payload.every((byte, offset) => byte === received[index + offset]))
    return [echo(matched ? 'verified' : 'failed', matched ? 'echo-matched' : 'echo-mismatch', matched ? 'pass' : 'mismatch'), currentBuild]
  }
  return []
}

export function projectMcuEvidence(
  history: readonly HostMessageEntry[], sessionId: string, skillsRoot: string,
): ReadonlyMap<string, readonly Observation[]> {
  const results = new Map<string, readonly Observation[]>()
  const calls = new Map<string, { args: unknown; build: ArtifactIdentity | undefined; turnId: string; assistantMessageId: string }>()
  const turns = new Map<string, {
    readonly observations: Map<Observation['subject'], Observation>
    readonly assistantMessageIds: string[]
    build: ArtifactIdentity | undefined
    finalMessageId: string | undefined
  }>()
  let currentTurnId: string | undefined
  for (const {id, message} of history) {
    if (message.role === 'user') {
      currentTurnId = id
      turns.set(id, { observations: new Map(), assistantMessageIds: [], build: undefined, finalMessageId: undefined })
      continue
    }
    if (currentTurnId === undefined) continue
    const turn = turns.get(currentTurnId)
    if (turn === undefined) continue
    if (message.role === 'assistant') {
      turn.assistantMessageIds.push(id)
      for (const block of message.content) {
        if (block.type === 'toolCall' && block.name === 'exec_command') {
          calls.set(block.id, { args: block.arguments, build: turn.build, turnId: currentTurnId, assistantMessageId: id })
        }
      }
      if (message.stopReason === 'stop' && !message.content.some(block => block.type === 'toolCall')) turn.finalMessageId = id
      continue
    }
    if (message.role !== 'toolResult' || !calls.has(message.toolCallId)) continue
    const call = calls.get(message.toolCallId)!
    calls.delete(message.toolCallId)
    const owner = turns.get(call.turnId)
    if (owner === undefined) continue
    const details = object(message.details)
    const stdout = details?.['stdout']
    const executionState = details?.['aborted'] === true ? 'cancelled' : details?.['timedOut'] === true ? 'timed-out' : undefined
    const ref: ReceiptEvidenceRef = { kind: 'receipt', sessionId, branchId: sessionId, turnId: call.turnId, messageId: id, toolCallId: message.toolCallId, field: 'stdout' }
    const cmdResult = observeMcuCommand(skillsRoot, call.args, { ref,
      complete: executionState === undefined && details?.['truncated'] !== true,
      ...(typeof stdout === 'string' ? { stdout } : {}), ...(typeof details?.['cwd'] === 'string' ? { cwd: details['cwd'] } : {}),
      ...(executionState === undefined ? {} : { executionState }) }, call.build)
    for (const result of cmdResult) {
      owner.observations.set(result.subject, result)
      if (result.subject === 'build.errors') {
        const receipt = result.status === 'verified' && details?.['exitCode'] === 0 && typeof stdout === 'string' ? parseReceipt(stdout) : undefined
        owner.build = artifact(object(receipt?.['details'])?.['producedHex'], ref)
      }
    }
  }
  for (const [turnId, turn] of turns) {
    if (turn.observations.size === 0) continue
    const observations = [...turn.observations.values()]
    if (turn.observations.has('debug.led_reg_read')) {
      const related = turn.observations.get('debug.led_reg_read')!
      observations.push(
        { id: related.id + ':led-path', subject: 'debug.led_function', stage: 'debug', status: 'unverified', evidence: [], reason: 'function-execution-evidence-missing', parserVersion: PARSER_VERSION },
        { id: related.id + ':led', subject: 'led.physical', stage: 'function', status: 'unverified', evidence: [], reason: 'independent-physical-evidence-missing', parserVersion: PARSER_VERSION },
      )
    }
    const target = turn.finalMessageId ?? turn.assistantMessageIds.at(-1) ?? [...calls.values()].find(call => call.turnId === turnId)?.assistantMessageId
    if (target !== undefined) results.set(target, observations)
  }
  return results
}

export function observeGdbLedRead(
  input: CapturedReceipt,
  address: number,
  requestedRead = false,
): Extract<Observation, { subject: 'debug.led_reg_read' }> | undefined {
  const receipt = parseReceipt(input.stdout)
  const details = object(receipt?.['details'])
  const commands = details?.['commands']
  const base = { id: `${input.ref.messageId}:odr`, subject: 'debug.led_reg_read', stage: 'debug', evidence: [input.ref], parserVersion: PARSER_VERSION } as const
  const insufficient = { ...base, status: 'insufficient-evidence', reason: 'odr-result-unavailable' } as const
  if (receipt?.['action'] !== 'run') return requestedRead ? insufficient : undefined
  if (receipt['status'] !== 'ok' || details?.['returncode'] !== 0
    || receipt['schemaVersion'] !== undefined && receipt['schemaVersion'] !== 1) return requestedRead ? insufficient : undefined
  if (!Array.isArray(commands)) return requestedRead ? insufficient : undefined
  const indices = commands.flatMap((command, index) => typeof command === 'string' && ODR_READ.test(command.trim()) ? [index] : [])
  if (indices.length === 0) return requestedRead ? insufficient : undefined
  const failed = { ...base, status: 'failed', value: 'failed', reason: 'gdb-memory-read-failed' } as const
  if (!input.complete || indices.length !== 1) return insufficient
  const subcommands = details?.['subcommands']
  if (subcommands !== undefined) {
    if (!Array.isArray(subcommands)) return insufficient
    const matching = subcommands.map(object).filter(result => result?.['index'] === indices[0])
    const result = matching[0]
    if (matching.length !== 1 || result?.['address'] !== address) return insufficient
    if (result['status'] === 'error') return failed
    const value = result['value']
    if (result['status'] === 'ok' && typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 && value <= 0xffffffff) {
      return { ...base, status: 'verified', value, reason: 'gdb-memory-read' }
    }
    return insufficient
  }
  const output = details?.['output']
  if (typeof output !== 'string') return insufficient
  const failures = Array.from(output.matchAll(/^Cannot access memory at address 0x([\da-f]+)\s*$/gimu))
    .filter(match => Number.parseInt(match[1]!, 16) === address)
  return failures.length === 1 ? failed : insufficient
}

interface ArtifactIdentity {
  readonly ref: ReceiptEvidenceRef
  readonly path: string
  readonly sha256?: string
}

function sameTurn(left: ReceiptEvidenceRef, right: ReceiptEvidenceRef): boolean {
  return left.sessionId === right.sessionId && left.branchId === right.branchId && left.turnId === right.turnId
}

function artifactsMatch(build: ArtifactIdentity | undefined, flash: ArtifactIdentity): build is ArtifactIdentity {
  return build !== undefined && sameTurn(build.ref, flash.ref) && build.path.length > 0 && flash.path.length > 0
    && build.sha256 !== undefined && /^[\da-f]{64}$/iu.test(build.sha256) && build.sha256.toLowerCase() === flash.sha256?.toLowerCase()
}
