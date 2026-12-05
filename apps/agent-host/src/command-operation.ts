import { isAbsolute } from 'node:path'
import { workspacePath } from '@mcustudio/workspace-fs'
import { cmakePresetNamed, readCmakePresets } from './cmake-presets.js'

export type CommandOperationKind = 'configure' | 'build' | 'rebuild' | 'clean' | 'flash' | 'device-write' | 'unknown'

export type BuildInvocation =
  | { readonly type: 'project'; readonly project: string; readonly log?: string }
  | { readonly type: 'cmake-configure'; readonly source: string; readonly output: string }
  | { readonly type: 'cmake-build'; readonly output: string }
  | { readonly type: 'cmake-preset'; readonly name: string; readonly configure: boolean }
  | { readonly type: 'wrapper'; readonly wrapper: 'keil' | 'gcc'; readonly action: 'configure' | 'build' | 'rebuild';
      readonly script: string; readonly tool: string; readonly project: string; readonly selector: string;
      readonly log: string; readonly workspace: string }

interface CommandOperation {
  readonly kind: CommandOperationKind
  readonly build?: BuildInvocation
}

const UNKNOWN: CommandOperation = { kind: 'unknown' }
const NAME = /^[\p{L}\p{N}_][\p{L}\p{N}_. ()+-]{0,127}$/u
const SPECIAL_TARGET = /(?:flash|program|upload|erase|clean|install|deploy)/iu
const DEVICE_COMMAND = /(?:serial_send\.py|serial_shell\.py|serial_mux\.py|can_send\.py|modbus_tool\.py[^\n]*\b(?:write|send)\b|jlink_exec\.py[^\n]*\b(?:flash|loadbin|loadfile)\b|openocd_run\.py[^\n]*\b(?:flash|erase|raw)\b|pyocd_tool\.py[^\n]*\b(?:flash|erase)\b|probe_rs_exec\.py[^\n]*\b(?:download|run)\b|mass_erase|option.?bytes|write-mem)/iu
const PROBE_FLASH = /(?:pyocd_tool\.py[^\n]*\bflash\b|openocd[^\n]*\b(?:program|flash)\b|\bjlink(?:exe)?\b[^\n]*\b(?:flash|loadbin|loadfile)\b|\bprobe-rs\b[^\n]*\b(?:download|run)\b|\bUV4(?:\.exe)?\b[^\n]*\s-f\b)/iu

export function reusableBuildName(value: unknown): value is string {
  return typeof value === 'string' && NAME.test(value) && !SPECIAL_TARGET.test(value)
}

export function commandFileName(path: string): string {
  return path.split(/[/\\]/u).at(-1)?.toLowerCase().replace(/\.exe$/u, '') ?? ''
}

function operand(value: unknown): value is string {
  return typeof value === 'string' && value !== '' && !value.startsWith('-')
}

function iar(args: readonly string[]): CommandOperation {
  const [project, flag, configuration] = args
  if (!operand(project) || !/\.ewp$/iu.test(project)) return UNKNOWN
  if (flag === '-clean') return { kind: 'clean' }
  if (flag !== '-make' && flag !== '-build') return UNKNOWN
  const kind = flag === '-make' ? 'build' : 'rebuild'
  if (!reusableBuildName(configuration) || (args.length !== 3 && !(args.length === 5 && args[3] === '-log'
    && /^(?:all|info|warnings|errors)$/u.test(args[4] ?? '')))) return { kind }
  return { kind, build: { type: 'project', project } }
}

function keil(args: readonly string[]): CommandOperation {
  const [flag, project] = args
  if (flag === '-c') return { kind: 'clean' }
  if (flag === '-f') return { kind: 'flash' }
  if (!operand(project) || !/\.uvprojx?$/iu.test(project) || (flag !== '-b' && flag !== '-r' && flag !== '-cr')) return UNKNOWN
  const kind = flag === '-b' ? 'build' : 'rebuild'
  if (flag === '-cr') return { kind }
  const seen = new Set<string>()
  let log: string | undefined
  for (let index = 2; index < args.length; index += 1) {
    const arg = args[index]!
    const option = /^-j\d{1,3}$/u.test(arg) ? '-j' : arg
    if (seen.has(option)) return { kind }
    seen.add(option)
    if (option === '-j' && arg !== '-j') continue
    const value = args[++index]
    if (option === '-t' && reusableBuildName(value)) continue
    if (option !== '-o' || !operand(value) || !/\.log$/iu.test(value)) return { kind }
    log = value
  }
  return { kind, build: { type: 'project', project, ...(log === undefined ? {} : { log }) } }
}

function targetKind(targets: readonly string[]): CommandOperationKind | undefined {
  if (targets.some(name => /^(?:flash|program|upload|download)(?:$|[-_])/iu.test(name))) return 'flash'
  if (targets.some(name => /^erase(?:$|[-_])/iu.test(name))) return 'device-write'
  if (targets.some(name => /^clean(?:$|[-_])/iu.test(name))) return 'clean'
  if (targets.some(name => /^(?:install|deploy)(?:$|[-_])/iu.test(name))) return 'unknown'
  return undefined
}

function cmakeTargets(args: readonly string[]): string[] {
  const targets: string[] = []
  for (let index = 2; index < args.length; index += 1) {
    const arg = args[index]
    if (arg === '--') return targets.concat(args.slice(index + 1))
    if (arg !== '--target' && arg !== '-t') continue
    while (operand(args[index + 1])) targets.push(args[++index]!)
  }
  return targets
}

function presetBuildKind(root: string, cwd: string, name: string): CommandOperationKind {
  try {
    const presets = readCmakePresets(root, workspacePath(root, cwd))
    const preset = presets === undefined ? undefined : cmakePresetNamed(presets.build, name)
    if (preset === undefined) return 'unknown'
    const targets = typeof preset.targets === 'string' ? [preset.targets] : preset.targets ?? []
    if (!Array.isArray(targets) || targets.some(value => typeof value !== 'string' || value.includes('$'))) return 'unknown'
    return targetKind(targets) ?? (preset.cleanFirst === true ? 'rebuild' : 'build')
  } catch {
    return 'unknown'
  }
}

function cmake(args: readonly string[], root: string | undefined, cwd: string): CommandOperation {
  const [first, second, third, fourth] = args
  if (first === '--preset' && operand(second)) {
    return { kind: 'configure', ...(args.length === 2 && reusableBuildName(second) ? { build: { type: 'cmake-preset', name: second, configure: true } } : {}) }
  }
  if (first === '-S' && operand(second)) {
    return { kind: 'configure', ...(args.length === 4 && third === '-B' && operand(fourth)
      ? { build: { type: 'cmake-configure', source: second, output: fourth } } : {}) }
  }
  if (first !== '--build') return UNKNOWN
  const target = targetKind(cmakeTargets(args))
  if (target !== undefined) return { kind: target }
  if (second === '--preset' && operand(third)) {
    const presetKind = root === undefined ? 'build' : presetBuildKind(root, cwd, third)
    const kind = presetKind === 'build' && args.includes('--clean-first') ? 'rebuild' : presetKind
    const eligible = kind === 'build' && reusableBuildName(third) && args.length === 3
    return { kind, ...(eligible ? { build: { type: 'cmake-preset', name: third, configure: false } } : {}) }
  }
  if (!operand(second)) return UNKNOWN
  if (args.length === 2) return { kind: 'build', build: { type: 'cmake-build', output: second } }
  return { kind: args.includes('--clean-first') ? 'rebuild' : 'build' }
}

function actionKind(action: string | undefined): CommandOperationKind {
  switch (action) {
    case 'configure':
    case 'build':
    case 'rebuild':
    case 'clean':
    case 'flash':
      return action
    default:
      return 'unknown'
  }
}

function wrapperBuild(wrapper: 'keil' | 'gcc', script: string, action: string | undefined, flags: readonly string[]): BuildInvocation | undefined {
  if (action !== 'configure' && action !== 'build' && action !== 'rebuild') return undefined
  if (!isAbsolute(script) || (wrapper === 'keil' ? action === 'configure' : action === 'rebuild')) return undefined
  const toolFlag = wrapper === 'keil' ? '--uv4' : '--cmake'
  const selectorFlag = wrapper === 'keil' ? '--target' : '--preset'
  const options = new Map<string, string>()
  for (let index = 0; index < flags.length; index += 1) {
    const flag = flags[index]!
    if (flag === '--json' && index === flags.length - 1) break
    if (![toolFlag, selectorFlag, '--project', '--log-dir', '--workspace'].includes(flag) || options.has(flag)) return undefined
    const value = flags[++index]
    if (!operand(value)) return undefined
    options.set(flag, value)
  }
  const tool = options.get(toolFlag)
  const project = options.get('--project')
  const selector = options.get(selectorFlag)
  const log = options.get('--log-dir')
  if (tool === undefined || !isAbsolute(tool) || project === undefined || project.startsWith('~')
    || !reusableBuildName(selector) || log === undefined || log.startsWith('~')) return undefined
  return { type: 'wrapper', wrapper, action, script, tool, project, selector, log, workspace: options.get('--workspace') ?? '.' }
}

function scriptOperation(name: string, command: string, args: readonly string[]): CommandOperation {
  const python = /^python(?:3(?:\.\d+)?)?$/u.test(name)
  const isPython = python || name === 'py'
  const launcher = name === 'py' && /^-3(?:\.\d+)?$/u.test(args[0] ?? '') ? 1 : 0
  const skip = isPython && args[launcher] === '-B' ? launcher + 1 : launcher
  const direct = name.endsWith('.py')
  const script = direct ? command : args[skip]
  if (script === undefined) return UNKNOWN
  const scriptName = commandFileName(script)
  const scriptArgs = direct ? args : args.slice(skip + 1)
  if (scriptName === 'keil_build.py' || scriptName === 'gcc_build.py') {
    if (!isPython && !direct) return UNKNOWN
    const kind = actionKind(scriptArgs[0])
    const build = python && skip === 1
      ? wrapperBuild(scriptName === 'keil_build.py' ? 'keil' : 'gcc', script, scriptArgs[0], scriptArgs.slice(1))
      : undefined
    return { kind, ...(build === undefined ? {} : { build }) }
  }
  if (!isPython && !direct) return UNKNOWN
  if (scriptName === 'iar_debug.py' && scriptArgs[0] === 'run') return { kind: 'flash' }
  if (scriptName === 'eide_build.py' || scriptName === 'keil_project.py') return { kind: actionKind(scriptArgs[0]) }
  if (scriptName === 'idf.py') {
    const actions = scriptArgs.filter((arg, index) => !['-C', '-B', '-p', '-b', '-D'].includes(scriptArgs[index - 1] ?? ''))
    if (actions.includes('flash')) return { kind: 'flash' }
    if (actions.includes('erase-flash')) return { kind: 'device-write' }
    if (actions.includes('clean') || actions.includes('fullclean')) return { kind: 'clean' }
    if (actions.includes('build')) return { kind: 'build' }
  }
  if (scriptName === 'build.py' || scriptName === 'gcc_link.py') {
    const kind = actionKind(scriptArgs[0])
    return { kind: kind === 'unknown' && scriptArgs.length === 0 ? 'build' : kind }
  }
  return UNKNOWN
}

/** Command intent is shared by policies. The optional build input represents a supported, exact invocation. */
export function classifyCommand(input: unknown, workspaceRoot?: string, resolvedExecutable?: string): CommandOperation {
  if (input === null || typeof input !== 'object') {
    if (typeof input !== 'string') return UNKNOWN
    if (PROBE_FLASH.test(input)) return { kind: 'flash' }
    return DEVICE_COMMAND.test(input) ? { kind: 'device-write' } : UNKNOWN
  }
  const record = input as Record<string, unknown>
  const command = typeof record['command'] === 'string' ? record['command'] : ''
  const args = Array.isArray(record['args']) ? record['args'].filter((arg): arg is string => typeof arg === 'string') : []
  const text = [command, ...args].join(' ')
  if (PROBE_FLASH.test(text)) return { kind: 'flash' }
  if (DEVICE_COMMAND.test(text)) return { kind: 'device-write' }
  const name = commandFileName(resolvedExecutable ?? command)
  if (name === 'cspybat' && !(args.length === 1 && args[0] === '--help')) return { kind: 'flash' }
  if (name === 'iarbuild') return iar(args)
  if (name === 'uv4') return keil(args)
  if (name === 'cmake') return cmake(args, workspaceRoot, typeof record['cwd'] === 'string' ? record['cwd'] : '.')
  if (name === 'make' || name === 'gmake' || name === 'mingw32-make' || (name === 'pio' && args[0] === 'run')) {
    return { kind: targetKind(args) ?? 'build' }
  }
  return scriptOperation(name, command, args)
}
