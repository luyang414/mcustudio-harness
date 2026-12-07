import { isAbsolute } from 'node:path'
import { fail } from './errors.mjs'
import { isRecord } from './util/json.mjs'

export const CONTRACT_VERSION = 'project-generate/1'
export const ENGINE_VERSION = '0.2.0'
export const COMMANDS = Object.freeze(['plan', 'create', 'verify', 'scan', 'import'])
export const PLAN_COMMAND = 'plan'
export const TOOLCHAINS = Object.freeze(['MDK-ARM', 'IAR', 'EIDE', 'Makefile', 'CMake'])
export const LIBRARIES = Object.freeze(['HAL', 'LL'])
export const COPY_MODES = Object.freeze(['need', 'all'])

const text = (value, field, max = 256) => {
  if (typeof value !== 'string' || value.trim() === '') {
    fail('invalid_input', `${field} must be a non-empty string`, { field })
  }
  if (value.length > max) fail('invalid_input', `${field} is too long`, { field })
  return value.trim()
}

const optionalText = (value, field, max = 256) => value === undefined ? undefined : text(value, field, max)

const absolutePath = (value, field) => {
  const path = text(value, field, 4096)
  if (!isAbsolute(path)) fail('invalid_input', `${field} must be an absolute path`, { field })
  return path
}

const enumValue = (value, field, allowed) => {
  const resolved = text(value, field)
  if (!allowed.includes(resolved)) {
    fail('invalid_input', `${field} must be one of ${allowed.join(', ')}`, { field })
  }
  return resolved
}

const positiveInteger = (value, field) => {
  if (!Number.isSafeInteger(value) || value <= 0) {
    fail('invalid_input', `${field} must be a positive integer`, { field })
  }
  return value
}

function projectName(value) {
  const name = text(value, 'projectName', 128)
  if (/[\\/:*?"<>|]/.test(name) || name === '.' || name === '..') {
    fail('invalid_input', 'projectName contains a reserved character', { field: 'projectName' })
  }
  return name
}

function stack(value) {
  if (value === undefined) return undefined
  if (!isRecord(value)) fail('invalid_input', 'stack must be an object', { field: 'stack' })
  return { minBytes: positiveInteger(value['minBytes'], 'stack.minBytes') }
}

function heap(value) {
  if (value === undefined) return undefined
  if (!isRecord(value)) fail('invalid_input', 'heap must be an object', { field: 'heap' })
  return { heapBytes: positiveInteger(value['heapBytes'], 'heap.heapBytes') }
}

function clock(value, part, packageName) {
  if (value === undefined) return undefined
  if (!isRecord(value)) fail('invalid_input', 'clock must be an object', { field: 'clock' })
  const clockPart = optionalText(value['part'], 'clock.part', 128)
  const clockPackage = optionalText(value['packageName'], 'clock.packageName', 128)
  if (clockPart !== undefined && clockPart !== part) {
    fail('invalid_input', `clock.part ${clockPart} does not match part ${part}`, { field: 'clock.part' })
  }
  if (clockPackage !== undefined && clockPackage !== packageName) {
    fail('invalid_input', `clock.packageName ${clockPackage} does not match package ${packageName}`, { field: 'clock.packageName' })
  }
  const source = optionalText(value['source'], 'clock.source', 32)
  const sysclkHz = value['sysclkHz']
  if (sysclkHz !== undefined) positiveInteger(sysclkHz, 'clock.sysclkHz')
  return {
    ...value,
    ...(source === undefined ? {} : { source }),
    ...(sysclkHz === undefined ? {} : { sysclkHz }),
  }
}

export function normalizeRequest(input, { command = PLAN_COMMAND } = {}) {
  if (!isRecord(input)) fail('invalid_input', 'request must be an object')
  if (input['contractVersion'] !== CONTRACT_VERSION) {
    fail('invalid_input', `contractVersion must be ${CONTRACT_VERSION}`, { field: 'contractVersion' })
  }
  if (command !== PLAN_COMMAND) {
    fail('unsupported', `command ${command} is not implemented in this engine phase`, { field: 'command' })
  }
  if (input['command'] !== undefined && input['command'] !== command) {
    fail('invalid_input', `request.command must be ${command}`, { field: 'command' })
  }
  const part = text(input['part'], 'part', 128)
  const packageName = text(input['package'], 'package', 128)
  const series = optionalText(input['series'], 'series', 128)
  const sdkRoot = absolutePath(input['sdkRoot'], 'sdkRoot')
  const sdkVersion = text(input['sdkVersion'], 'sdkVersion', 64).replace(/^[vV]/, '')
  const library = enumValue(input['library'], 'library', LIBRARIES)
  const toolchain = enumValue(input['toolchain'], 'toolchain', TOOLCHAINS)
  const name = projectName(input['projectName'])
  const projectRoot = absolutePath(input['projectRoot'], 'projectRoot')
  const driverCopy = input['driverCopy'] === undefined
    ? 'need'
    : enumValue(input['driverCopy'], 'driverCopy', COPY_MODES)
  const normalizedClock = clock(input['clock'], part, packageName)
  const normalizedStack = stack(input['stack'])
  const normalizedHeap = heap(input['heap'])

  return {
    contractVersion: CONTRACT_VERSION,
    command,
    part,
    package: packageName,
    ...(series === undefined ? {} : { series }),
    sdkRoot,
    sdkVersion,
    library,
    toolchain,
    projectName: name,
    projectRoot,
    driverCopy,
    ...(normalizedStack === undefined ? {} : { stack: normalizedStack }),
    ...(normalizedHeap === undefined ? {} : { heap: normalizedHeap }),
    ...(normalizedClock === undefined ? {} : { clock: normalizedClock }),
  }
}
