import { basename, isAbsolute, relative } from 'node:path'
import type { EvidenceRef, Observation } from '@agent-desktop/desktop-protocol'
import type { HostMessageEntry } from '@agent-desktop/runtime-pi'

const SCRIPTS = {
  'keil/scripts/keil_build.py': 'build',
  'pyocd/scripts/pyocd_tool.py': 'flash',
  'pyocd/scripts/pyocd_gdb.py': 'debug',
  'serial/scripts/serial_send.py': 'function',
} as const

const ODR_READ = /^(?:p|print)(?:\/x)?\s+LED_PORT\s*->\s*ODR\s*$/u
const ODR_ADDRESS = 0x50000414

function record(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : undefined
}

function command(skillsRoot: string, raw: unknown) {
  const input = record(raw)
  const executable = input?.['command']
  const argv = input?.['args']
  if (typeof executable !== 'string' || !/^(?:python(?:3(?:\.\d+)?)?|py)(?:\.exe)?$/iu.test(basename(executable))
    || !Array.isArray(argv) || !argv.every((arg): arg is string => typeof arg === 'string')) return undefined
  const scriptIndex = argv[0] === '-B' || argv[0] === '-u' ? 1 : 0
  const script = argv[scriptIndex]
  if (script === undefined || !isAbsolute(script)) return undefined
  const key = relative(skillsRoot, script).replaceAll('\\', '/')
  if (!Object.hasOwn(SCRIPTS, key)) return undefined
  const stage = SCRIPTS[key as keyof typeof SCRIPTS]
  const args = argv.slice(scriptIndex + 1)
  const [action] = args
  if (stage === 'build' && action !== 'build' && action !== 'rebuild') return undefined
  if (stage === 'flash' && action !== 'flash' || stage === 'debug' && action !== 'run') return undefined
  return { stage, args, action: stage === 'function' ? 'send' : action }
}

const SOURCE_EDIT_TOOLS = new Set(['write_file', 'edit_file', 'move_file', 'delete_file'])

function count(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 && value <= 0xffffffff
}

function argValue(args: readonly string[], name: string): string | undefined {
  const index = args.indexOf(name)
  if (index >= 0) return args[index + 1]
  return args.find(arg => arg.startsWith(`${name}=`))?.slice(name.length + 1)
}

function digest(value: unknown): value is string {
  return typeof value === 'string' && /^sha256:[a-f0-9]{64}$/u.test(value)
}

function receiptFrom(details: Record<string, unknown> | undefined) {
  if (typeof details?.['stdout'] !== 'string' || details['truncated'] === true
    || details['aborted'] === true || details['timedOut'] === true) return undefined
  try { return record(JSON.parse(details['stdout'])) } catch { return undefined }
}

export function observeMcuCommand(skillsRoot: string, args: unknown, rawDetails: unknown, evidence: EvidenceRef): Observation | undefined {
  const invocation = command(skillsRoot, args)
  if (invocation === undefined) return undefined
  const { stage } = invocation
  const row = (status: Observation['status'], value?: number, extra?: Pick<Observation, 'project' | 'target' | 'sourceManifestSha256' | 'artifactSha256'>): Observation => ({
    stage, status, evidence, ...(value === undefined ? {} : { count: value }), ...extra,
  })
  const unavailable = row('insufficient-evidence')
  const commandDetails = record(rawDetails)
  const receipt = receiptFrom(commandDetails)
  if (receipt === undefined || receipt['action'] !== invocation.action
    || receipt['schemaVersion'] !== undefined && receipt['schemaVersion'] !== 1) return unavailable
  if (stage === 'build') {
    const status = receipt['status']
    const errors = record(receipt['metrics'])?.['errors']
    const receiptDetails = record(receipt['details'])
    if (status === 'error' && receiptDetails?.['source_changed_during_build'] === true) return row('failed')
    // Keil's explicit failure receipt has an error object but no metrics; a
    // non-zero exit is still a definite build failure, not missing evidence.
    if (status === 'error' && typeof commandDetails?.['exitCode'] === 'number' && commandDetails.exitCode !== 0) return row('failed')
    if (status !== 'ok' || typeof commandDetails?.['exitCode'] !== 'number' || !count(errors)) return unavailable
    const details = record(receipt['details'])
    const project = argValue(invocation.args, '--project')
    const target = argValue(invocation.args, '--target') ?? ''
    if (details === undefined || project === undefined || details['project'] !== project || details['target'] !== target) return unavailable
    const manifest = details['source_manifest_sha256']
    const after = details['source_manifest_after']
    if (!digest(manifest) || !digest(after)) return unavailable
    const artifactHashes = record(details['artifact_sha256'])
    const artifact = ['hex_file', 'axf_file', 'bin_file'].map(key => artifactHashes?.[key]).find(digest)
    if (artifactHashes === undefined || artifact === undefined) return unavailable
    const ownership = {
      project,
      target,
      sourceManifestSha256: manifest,
      artifactSha256: artifact,
    }
    if (after !== manifest) return row('failed', undefined, ownership)
    return row(commandDetails.exitCode === 0 && errors === 0 ? 'passed' : 'failed', undefined, ownership)
  }
  const details = record(receipt['details'])
  if (receipt['status'] !== 'ok' || commandDetails?.['exitCode'] !== 0 || details === undefined) return unavailable
  if (stage === 'flash') {
    const programmed = details['programmed'] ?? 0
    const identical = details['identical'] ?? 0
    if (details['returncode'] !== 0 || !count(programmed) || !count(identical)) return unavailable
    if (programmed > 0) return row('written', programmed)
    return identical > 0 ? row('identical') : unavailable
  }
  if (stage === 'debug') {
    const output = details['output']
    if (details['returncode'] !== 0 || typeof output !== 'string') return unavailable
    const commands = details['commands']
    const reads = Array.isArray(commands) ? commands.filter(value => typeof value === 'string' && ODR_READ.test(value.trim())) : []
    if (reads.length > 0) {
      const targetIndex = invocation.args.indexOf('--target')
      const target = targetIndex >= 0 ? invocation.args[targetIndex + 1]
        : invocation.args.find(arg => arg.startsWith('--target='))?.slice('--target='.length)
      const isTarget = target !== undefined && /^PY32F072(?:x[AB])?$/iu.test(target)
      if (!isTarget || reads.length !== 1) return unavailable
      const failed = [...output.matchAll(/^Cannot access memory at address 0x([\da-f]+)\s*$/gimu)]
        .some(match => Number.parseInt(match[1]!, 16) === ODR_ADDRESS)
      return failed ? row('failed') : unavailable
    }
    return /^Breakpoint \d+, HAL_UART_Receive_IT\b/mu.test(output) ? row('breakpoint-hit') : unavailable
  }
  const { tx, tx_bytes: sent, rx_hex: rx, rx_bytes: received } = details
  if (!invocation.args.includes('--hex') || !invocation.args.includes('--wait-response')
    || typeof tx !== 'string' || typeof rx !== 'string' || !count(sent) || sent === 0 || !count(received)) return unavailable
  const payload = tx.toLowerCase().trim().split(/\s+/u)
  const bytes = rx.trim() === '' ? [] : rx.toLowerCase().trim().split(/\s+/u)
  if (payload.length !== sent || bytes.length !== received
    || ![...payload, ...bytes].every(byte => /^[\da-f]{2}$/u.test(byte))) return unavailable
  const matched = bytes.some((_, index) => payload.every((byte, offset) => byte === bytes[index + offset]))
  return row(matched ? 'echo-matched' : 'echo-mismatch')
}

export function projectMcuEvidence(
  history: readonly HostMessageEntry[], sessionId: string, skillsRoot: string,
): ReadonlyMap<string, readonly Observation[]> {
  const results = new Map<string, readonly Observation[]>()
  const calls = new Map<string, { args: unknown; stage: Observation['stage'] }>()
  const observations = new Map<Observation['stage'], Observation>()
  let turnId: string | undefined
  let finalId: string | undefined
  let sourceChangedAfterBuild = false
  const finish = () => {
    if (finalId === undefined) return
    for (const { stage } of calls.values()) observations.set(stage, { stage, status: 'insufficient-evidence' })
    // A build result is only valid for the source state it consumed. A later
    // source edit in the same turn makes the old receipt stale, not passed.
    if (sourceChangedAfterBuild && observations.has('build')) {
      observations.set('build', { stage: 'build', status: 'insufficient-evidence' })
    }
    if (observations.size > 0) results.set(finalId, [...observations.values()])
  }
  for (const { id, message } of history) {
    if (message.role === 'user') {
      finish()
      calls.clear()
      observations.clear()
      sourceChangedAfterBuild = false
      turnId = id
      finalId = undefined
    } else if (message.role === 'assistant') {
      finalId = message.stopReason === 'stop' && message.content.some(block => block.type === 'text' && block.text.trim() !== '')
        && !message.content.some(block => block.type === 'toolCall') ? id : undefined
      for (const block of message.content) {
        if (block.type !== 'toolCall') continue
        const invocation = block.name === 'exec_command' ? command(skillsRoot, block.arguments) : undefined
        // Any unknown shell command after a build may have changed a source
        // file; known build/flash/debug/serial scripts keep their own stages.
        if (observations.has('build') && (SOURCE_EDIT_TOOLS.has(block.name)
          || (block.name === 'exec_command' && invocation === undefined))) sourceChangedAfterBuild = true
        if (invocation !== undefined) calls.set(block.id, { args: block.arguments, stage: invocation.stage })
      }
    } else if (turnId !== undefined && finalId === undefined && message.role === 'toolResult' && calls.has(message.toolCallId)) {
      const observation = observeMcuCommand(skillsRoot, calls.get(message.toolCallId)?.args, message.details,
        { sessionId, turnId, messageId: id, toolCallId: message.toolCallId })
      calls.delete(message.toolCallId)
      if (observation === undefined) continue
      if (observation.stage === 'build') sourceChangedAfterBuild = false
      const prior = observations.get(observation.stage)
      if (prior?.stage === 'debug' && prior.status === 'failed' && observation.status === 'breakpoint-hit') continue
      observations.set(observation.stage, observation)
    }
  }
  finish()
  return results
}
