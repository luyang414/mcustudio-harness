#!/usr/bin/env node
/**
 * USART embeddedskills hardware baseline.
 *
 * Runs the bundled Keil/pyOCD/serial/GDB scripts directly (no model) against
 * PY32F072-STK USART examples in an isolated SDK mirror. This is the
 * deterministic baseline used before the real-model CDP session test.
 */
import { spawn, spawnSync } from 'node:child_process'
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const repo = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const skills = join(repo, 'apps', 'agent-host', 'resources', 'embeddedskills')
const sdk = process.env.MCU_USART_SDK ?? 'D:/Data/PY32F072_Firmware_V1.1.4'
const relativeProjects = 'Projects/PY32F072-STK/Example/USART'
const python = process.env.MCU_PYTHON ?? 'python'
const uv4 = process.env.MCU_UV4 ?? join(process.env.LOCALAPPDATA ?? '', 'Keil_v5', 'UV4', 'UV4.exe')
const gdb = process.env.MCU_GDB ?? join(process.env.USERPROFILE ?? '', '.eide', 'tools', 'gcc_arm', 'bin', 'arm-none-eabi-gdb.exe')
const pack = process.env.MCU_USART_PACK ?? join(sdk, 'Packs', 'MDK', 'Puya.PY32F0xx_DFP.1.2.7.pack')
const com = process.env.MCU_USART_COM ?? 'COM10'

const args = process.argv.slice(2)
const projectArg = valueOf('--project') ?? 'USART_HyperTerminal_IT'
const repeat = Number(valueOf('--repeat') ?? 1)
const keep = args.includes('--keep')
const output = resolve(valueOf('--output') ?? join(tmpdir(), `mcu-usart-hil-${Date.now()}`))
const explicitProbe = valueOf('--probe') ?? process.env.MCU_USART_PROBE
const probe = explicitProbe ?? detectProbe()

const PROJECTS = {
  USART_HyperTerminal_Polling: { baud: 115200, mode: 'Polling', debugBreak: 'HAL_UART_Receive', scenario: 'fixed12' },
  USART_HyperTerminal_IT: { baud: 115200, mode: 'IT', debugBreak: 'HAL_UART_Receive_IT', scenario: 'fixed12' },
  USART_HyperTerminal_DMA: { baud: 115200, mode: 'DMA', debugBreak: 'HAL_UART_Receive_DMA', scenario: 'fixed12' },
  USART_HyperTerminal_IndefiniteLengthData_IT: { baud: 115200, mode: null, debugBreak: 'main', scenario: 'indefinite' },
  USART_HyperTerminal_AutoBaund_IT: { baud: 9600, mode: null, debugBreak: 'APP_UsartConfig', scenario: 'autobaud' },
}

function valueOf(flag) {
  const index = args.indexOf(flag)
  return index >= 0 ? args[index + 1] : undefined
}

function probeIds() {
  const result = spawnSync(python, ['-m', 'pyocd', 'list', '-p'], { encoding: 'utf8', timeout: 15_000 })
  const lines = `${result.stdout ?? ''}\n${result.stderr ?? ''}`.split(/\r?\n/u)
  return lines.flatMap(line => {
    const match = line.match(/^\s*\d+\s+\S.*?\s{2,}([0-9A-Fa-f]{16,})\s{2,}/u)
    return match === null ? [] : [match[1]]
  })
}

function detectProbe() {
  const [first] = probeIds()
  if (first !== undefined) return first
  throw new Error('No CMSIS-DAP probe found. Set MCU_USART_PROBE or connect the probe.')
}

function run(command, argv, options = {}) {
  const result = spawnSync(command, argv, {
    cwd: options.cwd ?? repo,
    encoding: 'utf8',
    timeout: options.timeout ?? 180_000,
    env: { ...process.env, ...options.env },
    windowsHide: true,
  })
  if (result.error) throw result.error
  return result
}

function parseJson(result, label) {
  const text = (result.stdout ?? '').trim()
  try {
    return JSON.parse(text)
  } catch {
    throw new Error(`${label} did not return JSON (exit ${result.status}):\n${text}\n${result.stderr ?? ''}`)
  }
}

function pythonJson(script, argv, label, options = {}) {
  const result = run(python, ['-B', join(skills, script), ...argv], options)
  const payload = parseJson(result, label)
  if (payload.status !== 'ok') throw new Error(`${label} failed: ${JSON.stringify(payload.error ?? payload.summary)}`)
  return payload
}

function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms))
}

function ensure(value, message) {
  if (!value) throw new Error(message)
}

async function prepare(root, name) {
  const sdkRoot = join(root, 'sdk')
  const source = join(sdk, relativeProjects, name)
  ensure(existsSync(source), `Project not found: ${source}`)
  if (!existsSync(join(sdkRoot, 'Drivers'))) {
    cpSync(join(sdk, 'Drivers'), join(sdkRoot, 'Drivers'), { recursive: true })
    cpSync(join(sdk, 'Packs'), join(sdkRoot, 'Packs'), { recursive: true })
  }
  const project = join(sdkRoot, relativeProjects, name)
  if (!existsSync(project)) {
    mkdirSync(dirname(project), { recursive: true })
    cpSync(source, project, { recursive: true })
    rmSync(join(project, '.mcu-desktop'), { recursive: true, force: true })
  }
  return project
}

function sourceHashes(project) {
  const hashes = {}
  const walk = directory => {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      if (entry.name === 'MDK-ARM' || entry.name === 'EIDE' || entry.name === 'EWARM' || entry.name === '.mcustudio') continue
      const path = join(directory, entry.name)
      if (entry.isDirectory()) walk(path)
      else if (/\.(?:c|h|s|ld)$/u.test(entry.name)) {
        const content = readFileSync(path)
        hashes[path.slice(project.length + 1)] = Buffer.from(content).toString('base64')
      }
    }
  }
  walk(project)
  return hashes
}

function build(project, evidence) {
  const result = pythonJson('keil/scripts/keil_build.py', [
    'rebuild', '--uv4', uv4,
    '--project', join(project, 'MDK-ARM', 'Project.uvprojx'),
    '--target', 'Project', '--workspace', project,
    '--log-dir', join(project, '.mcustudio', 'embeddedskills', 'build'), '--json',
  ], 'Keil rebuild', { cwd: project })
  writeFileSync(join(evidence, 'build.json'), JSON.stringify(result, null, 2))
  ensure(result.metrics?.errors === 0, 'Keil rebuild reported errors')
  ensure(existsSync(result.artifacts?.hex_file ?? ''), 'Keil did not produce a HEX artifact')
  return result
}

function flash(project, buildResult, evidence) {
  const result = pythonJson('pyocd/scripts/pyocd_tool.py', [
    'flash', '--file', buildResult.artifacts.hex_file, '--target', 'PY32F072xB', '--pack', pack,
    '--frequency', '1000000', ...(probe ? ['--probe', probe] : []), '--json',
  ], 'pyOCD flash')
  writeFileSync(join(evidence, 'flash.json'), JSON.stringify(result, null, 2))
  ensure((result.details?.programmed ?? 0) > 0 || (result.details?.identical ?? 0) > 0, 'pyOCD flash wrote no bytes')
  return result
}

function reset() {
  return pythonJson('pyocd/scripts/pyocd_tool.py', [
    'reset', '--target', 'PY32F072xB', '--pack', pack,
    ...(probe ? ['--probe', probe] : []), '--json',
  ], 'pyOCD reset')
}

async function captureStart(project, baud, evidence) {
  const monitorFile = join(evidence, 'serial-monitor.jsonl')
  const log = []
  const child = spawn(python, ['-B', join(skills, 'serial/scripts/serial_monitor.py'),
    '--port', com, '--baudrate', String(baud), '--timeout', '5', '--json'],
  { cwd: project, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
  child.stdout.on('data', chunk => log.push(chunk.toString('utf8')))
  child.stderr.on('data', () => {})
  const closed = new Promise(resolve => child.once('close', resolve))
  await sleep(800)
  reset()
  await closed
  const raw = log.join('')
  writeFileSync(monitorFile, raw)
  const texts = raw.split(/\r?\n/u).filter(Boolean).map(line => {
    try { return JSON.parse(line).text ?? '' } catch { return '' }
  }).join('')
  return texts
}

function send(project, baud, dataHex, evidence) {
  const result = pythonJson('serial/scripts/serial_send.py', [
    dataHex, '--port', com, '--baudrate', String(baud), '--hex',
    '--wait-response', '--response-timeout', '3', '--drain-timeout', '0.4', '--json',
  ], 'serial send', { cwd: project })
  writeFileSync(join(evidence, 'serial-send.json'), JSON.stringify(result, null, 2))
  return result
}

function debug(project, buildResult, evidence, config) {
  const commands = ['monitor reset halt', `break ${config.debugBreak}`, 'continue', 'info registers pc sp', 'bt']
  const result = pythonJson('pyocd/scripts/pyocd_gdb.py', [
    'run', '--pack', pack, '--target', 'PY32F072xB',
    ...(probe ? ['--probe', probe] : []), '--elf', buildResult.artifacts.debug_file,
    '--gdb-exe', gdb, '--commands', ...commands, '--json',
  ], 'pyOCD GDB')
  writeFileSync(join(evidence, 'gdb.json'), JSON.stringify(result, null, 2))
  ensure((result.details?.frames?.length ?? 0) > 0, 'GDB did not capture a stack frame')
  ensure(typeof result.details?.registers?.pc === 'string', 'GDB did not capture PC')
  return result
}

async function verifySerial(project, config, evidence) {
  if (config.scenario === 'autobaud') {
    reset()
    await sleep(500)
    const sent = send(project, config.baud, '7f', evidence)
    ensure(sent.details?.rx?.includes('Auto BaudRate Test'), `AutoBaud response missing: ${sent.details?.rx}`)
    return { scenario: config.scenario, tx: '7f', rx: sent.details.rx, rxHex: sent.details.rx_hex }
  }
  if (config.scenario === 'indefinite') {
    reset()
    await sleep(500)
    const payload = Array.from({ length: 16 }, (_, index) => (index + 1).toString(16).padStart(2, '0')).join(' ')
    const sent = send(project, config.baud, payload, evidence)
    ensure((sent.details?.rx_hex ?? '').toLowerCase() === payload.toLowerCase(),
      `Indefinite echo mismatch: ${sent.details?.rx_hex}`)
    return { scenario: config.scenario, tx: payload, rxHex: sent.details.rx_hex }
  }
  const start = await captureStart(project, config.baud, evidence)
  writeFileSync(join(evidence, 'serial-start.txt'), start)
  ensure(start.includes(config.mode), `Start message missing mode ${config.mode}: ${JSON.stringify(start)}`)
  const payload = '01 02 03 04 05 06 07 08 09 0a 0b 0c'
  const sent = send(project, config.baud, payload, evidence)
  const rxHex = (sent.details?.rx_hex ?? '').toLowerCase()
  ensure(rxHex.startsWith(payload), `Echo missing: ${rxHex}`)
  ensure(sent.details?.rx?.includes('Example Finished'), `End message missing: ${JSON.stringify(sent.details?.rx)}`)
  return { scenario: config.scenario, start, tx: payload, rxHex, rx: sent.details.rx }
}

async function main() {
  const names = projectArg === 'all' ? Object.keys(PROJECTS) : [projectArg]
  for (const name of names) ensure(PROJECTS[name] !== undefined, `Unknown project: ${name}`)
  mkdirSync(output, { recursive: true })
  if (explicitProbe !== undefined) {
    const available = probeIds()
    if (!available.includes(explicitProbe)) {
      const error = `Probe not found: ${explicitProbe}. Available: ${available.join(', ') || '(none)'}`
      writeFileSync(join(output, 'summary.json'), JSON.stringify({
        probe, com, pack,
        projects: [{ project: projectArg, round: 1, status: 'failed', error }],
      }, null, 2))
      throw new Error(error)
    }
  }
  const root = join(output, 'workspace')
  mkdirSync(root, { recursive: true })
  const summary = []
  for (const name of names) {
    for (let round = 1; round <= repeat; round += 1) {
      const evidence = join(output, name, `run-${round}`)
      mkdirSync(evidence, { recursive: true })
      process.stdout.write(`\n== ${name} round ${round} ==\n`)
      const project = await prepare(root, name)
      const before = sourceHashes(project)
      const started = Date.now()
      try {
        const buildResult = build(project, evidence)
        const flashResult = flash(project, buildResult, evidence)
        const debugResult = debug(project, buildResult, evidence, PROJECTS[name])
        const serialResult = await verifySerial(project, PROJECTS[name], evidence)
        const after = sourceHashes(project)
        const changed = Object.keys({ ...before, ...after }).filter(key => before[key] !== after[key])
        ensure(changed.length === 0, `Project source changed: ${changed.join(', ')}`)
        const receipt = {
          project: name, round, model: 'embeddedskills-baseline', durationMs: Date.now() - started,
          build: { hex: buildResult.artifacts.hex_file, errors: buildResult.metrics.errors, warnings: buildResult.metrics.warnings },
          flash: { programmed: flashResult.details.programmed ?? 0, identical: flashResult.details.identical ?? 0 },
          gdb: { pc: debugResult.details.registers.pc, breakpoint: PROJECTS[name].debugBreak },
          serial: serialResult,
          sourceChanged: changed,
        }
        writeFileSync(join(evidence, 'receipt.json'), JSON.stringify(receipt, null, 2))
        summary.push({ ...receipt, status: 'ok' })
        process.stdout.write(`  ok: flash=${receipt.flash.programmed || receipt.flash.identical} gdb=${receipt.gdb.pc}\n`)
      } catch (error) {
        const receipt = { project: name, round, status: 'failed', error: error instanceof Error ? error.message : String(error) }
        writeFileSync(join(evidence, 'receipt.json'), JSON.stringify(receipt, null, 2))
        summary.push(receipt)
        process.stdout.write(`  FAILED: ${receipt.error}\n`)
      }
    }
  }
  writeFileSync(join(output, 'summary.json'), JSON.stringify({ probe, com, pack, projects: summary }, null, 2))
  const failed = summary.filter(item => item.status !== 'ok')
  process.stdout.write(`\nbaseline ${summary.length - failed.length}/${summary.length} passed\n${output}\n`)
  if (failed.length > 0) process.exitCode = 1
  if (!keep && failed.length === 0) rmSync(root, { recursive: true, force: true, maxRetries: 5 })
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch(error => {
    console.error(error)
    process.exitCode = 1
  })
}

export {
  PROJECTS, build, captureStart, com, debug, detectProbe, flash, gdb, pack, prepare,
  probe, python, pythonJson, repo, reset, send, skills, sourceHashes, uv4, verifySerial,
}
