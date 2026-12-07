import { basename, posix } from 'node:path'
import { IDE_DEFAULTS } from './ide-defaults.mjs'

export const PROFILE_FORMAT = 'mcu-project-profile/1'
export const MODEL_FORMAT = 'mcu-generation-model/1'
export const ENGINE_VERSION = '0.2.0'
export const IDE_IDS = Object.freeze(['MDK-ARM', 'IAR', 'EIDE', 'Makefile', 'CMake'])
export const LIBRARIES = Object.freeze(['HAL', 'LL'])
export const PLACEHOLDERS = Object.freeze(['project', 'serial', 'device', 'vendor', 'serialupper', 'libraryincludes', 'initialization',
  'halheader', 'haldefines', 'halincludes', 'hsi', 'hse', 'hsi48', 'lsi', 'lse', 'peripheralheaders', 'peripheralinit'])
export const COPY_MODES = Object.freeze(['need', 'all'])

const PATH_PLACEHOLDERS = ['project', 'serial', 'device', 'vendor']
const PLACEHOLDER = /\{\{([a-z][a-z0-9]*)\}\}/g
const SEGMENT = /^[^<>:"|?*\u0000]+$/

export class ContractError extends Error {
  constructor(code, message, details = {}) {
    super(message)
    this.name = 'ContractError'
    this.code = code
    this.field = details.field
    this.details = details
  }
}

const fail = (code, message, field) => {
  throw new ContractError(code, message, { field })
}

const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value)

const text = (value, field, max = 256) => {
  if (typeof value !== 'string' || value.trim() === '') fail('invalid_input', `${field} must be a non-empty string`, field)
  if (value.length > max) fail('invalid_input', `${field} is too long`, field)
  return value.trim()
}

const positiveInteger = (value, field) => {
  if (!Number.isSafeInteger(value) || value <= 0) fail('invalid_input', `${field} must be a positive integer`, field)
  return value
}

export function toPosix(value) {
  return String(value).replaceAll('\\', '/')
}

export function isSafeRelative(value, { allowPlaceholder = true, allowDot = false } = {}) {
  if (typeof value !== 'string' || value.trim() === '') return false
  const source = toPosix(value)
  if (source === '.') return allowDot
  if (source.startsWith('/') || /^[A-Za-z]:\//.test(source) || source.includes('\u0000')) return false
  for (const segment of source.split('/')) {
    if (segment === '' || segment === '.' || segment === '..') return false
    if (!SEGMENT.test(segment)) return false
    if (!allowPlaceholder && segment.includes('{{')) return false
  }
  return true
}

function safePath(value, field, options) {
  const source = toPosix(text(value, field, 1024))
  if (!isSafeRelative(source, options)) fail('invalid_input', `${field} must be a safe relative path`, field)
  return source
}

export function renderPlaceholders(value, values) {
  return String(value).replace(PLACEHOLDER, (match, name) => {
    if (!PLACEHOLDERS.includes(name)) fail('invalid_input', `unsupported placeholder ${match}`, 'placeholder')
    if (!(name in values)) fail('invalid_input', `missing placeholder value ${match}`, 'placeholder')
    return values[name]
  })
}

function checkPlaceholders(value, field) {
  const source = String(value)
  for (const match of source.matchAll(PLACEHOLDER)) {
    if (!PATH_PLACEHOLDERS.includes(match[1])) fail('invalid_input', `${field} uses unsupported placeholder ${match[0]}`, field)
  }
  const stripped = source.replace(PLACEHOLDER, '')
  if (stripped.includes('{{') || stripped.includes('}}')) {
    fail('invalid_input', `${field} contains an unclosed or unsupported placeholder`, field)
  }
}

export function relativeFrom(referenceBase, target) {
  const base = toPosix(referenceBase)
  const destination = toPosix(target)
  if (base === '.') return destination
  const relative = posix.relative(base, destination)
  return relative === '' ? '.' : relative
}

function versionParts(value) {
  return value.split(/[.+-]/).slice(0, 3).map(part => Number.parseInt(part, 10) || 0)
}

function compareVersions(left, right) {
  const a = versionParts(left)
  const b = versionParts(right)
  return a[0] - b[0] || a[1] - b[1] || a[2] - b[2]
}

function validateTree(value, field) {
  if (!isRecord(value)) fail('invalid_input', `${field} must be an object`, field)
  return {
    source: safePath(value['source'], `${field}.source`, { allowPlaceholder: false }),
    target: safePath(value['target'], `${field}.target`),
  }
}

function validateIde(value, id) {
  if (!isRecord(value)) fail('invalid_input', `ide.${id} must be an object`, `ide.${id}`)
  const root = safePath(value['root'], `ide.${id}.root`, { allowPlaceholder: false, allowDot: true })
  const referenceBase = safePath(value['referenceBase'], `ide.${id}.referenceBase`, { allowPlaceholder: false, allowDot: true })
  const projectFile = safePath(value['projectFile'], `ide.${id}.projectFile`)
  const projectOptions = value['projectOptions'] === undefined
    ? undefined
    : safePath(value['projectOptions'], `ide.${id}.projectOptions`)
  for (const field of [projectFile, projectOptions]) {
    if (field !== undefined) checkPlaceholders(field, `ide.${id}`)
  }
  if (!Array.isArray(value['groups'])) fail('invalid_input', `ide.${id}.groups must be an array`, `ide.${id}.groups`)
  const groups = value['groups'].map((group, index) => {
    if (!isRecord(group)) fail('invalid_input', `ide.${id}.groups[${index}] must be an object`, `ide.${id}.groups`)
    if (!Array.isArray(group['roles'])) fail('invalid_input', `ide.${id}.groups[${index}].roles must be an array`, `ide.${id}.groups`)
    return {
      name: text(group['name'], `ide.${id}.groups[${index}].name`, 128),
      roles: group['roles'].map((role, roleIndex) => text(role, `ide.${id}.groups[${index}].roles[${roleIndex}]`, 32)),
    }
  })
  const buildCommand = value['buildCommand']
  const rawSteps = Array.isArray(value['steps'])
    ? value['steps']
    : isRecord(buildCommand) && Array.isArray(buildCommand['steps'])
      ? buildCommand['steps']
      : undefined
  if (rawSteps === undefined || rawSteps.length === 0) {
    fail('invalid_input', `ide.${id}.buildCommand.steps must be a non-empty array`, `ide.${id}.buildCommand`)
  }
  const steps = rawSteps.map((step, index) => {
    if (!isRecord(step)) fail('invalid_input', `ide.${id}.buildCommand.steps[${index}] must be an object`, `ide.${id}.buildCommand`)
    if (!Array.isArray(step['args'])) fail('invalid_input', `ide.${id}.buildCommand.steps[${index}].args must be an array`, `ide.${id}.buildCommand`)
    return {
      executable: text(step['executable'], `ide.${id}.buildCommand.steps[${index}].executable`, 256),
      args: step['args'].map((arg, argIndex) => {
        const textArg = text(arg, `ide.${id}.buildCommand.steps[${index}].args[${argIndex}]`, 1024)
        checkPlaceholders(textArg, `ide.${id}.buildCommand.steps[${index}].args`)
        return textArg
      }),
      cwd: safePath(step['cwd'], `ide.${id}.buildCommand.steps[${index}].cwd`, { allowPlaceholder: false, allowDot: true }),
      shell: step['shell'] === true,
    }
  })
  return { root, referenceBase, projectFile, ...(projectOptions === undefined ? {} : { projectOptions }), groups, steps }
}

function validateLibrary(value, name) {
  if (!isRecord(value)) fail('invalid_input', `libraries.${name} must be an object`, `libraries.${name}`)
  if (!Array.isArray(value['defines'])) fail('invalid_input', `libraries.${name}.defines must be an array`, `libraries.${name}`)
  if (!Array.isArray(value['includeDirs'])) fail('invalid_input', `libraries.${name}.includeDirs must be an array`, `libraries.${name}`)
  if (!Array.isArray(value['copyTrees'])) fail('invalid_input', `libraries.${name}.copyTrees must be an array`, `libraries.${name}`)
  if (!Array.isArray(value['sources'])) fail('invalid_input', `libraries.${name}.sources must be an array`, `libraries.${name}`)
  return {
    defines: value['defines'].map((define, index) => text(define, `libraries.${name}.defines[${index}]`, 128)),
    includeDirs: value['includeDirs'].map((dir, index) => safePath(dir, `libraries.${name}.includeDirs[${index}]`, { allowPlaceholder: false })),
    copyTrees: value['copyTrees'].map((tree, index) => validateTree(tree, `libraries.${name}.copyTrees[${index}]`)),
    sources: value['sources'].map((source, index) => safePath(source, `libraries.${name}.sources[${index}]`, { allowPlaceholder: false })),
  }
}

function identifier(value, field, pattern) {
  const name = text(value, field, 128)
  if (!pattern.test(name)) fail('invalid_input', `${field} is invalid`, field)
  return name
}

function headerName(value, field) {
  return identifier(value, field, /^[A-Za-z0-9_]+\.h$/)
}

function validateCodegen(value, libraries) {
  if (!isRecord(value)) fail('invalid_input', 'codegen must be an object', 'codegen')
  const variant = identifier(value.variant, 'codegen.variant', /^[a-z0-9][a-z0-9-]*$/)
  const core = identifier(value.core, 'codegen.core', /^cortex-m(?:0plus|4)$/)
  const { hal, ll, mdk } = value
  if (libraries.HAL !== undefined && (!Array.isArray(hal?.modules) || !isRecord(hal.oscillators))) {
    fail('invalid_input', 'codegen.hal requires modules and oscillators', 'codegen.hal')
  }
  const modules = (hal?.modules ?? []).map((entry, index) => {
    const field = `codegen.hal.modules[${index}]`
    if (!isRecord(entry) || !Array.isArray(entry.sources) || typeof entry.enabled !== 'boolean') {
      fail('invalid_input', `${field} requires sources and enabled`, field)
    }
    return {
      define: identifier(entry.define, `${field}.define`, /^HAL_[A-Z0-9_]+_MODULE_ENABLED$/),
      header: headerName(entry.header, `${field}.header`),
      sources: entry.sources.map(source => safePath(source, `${field}.sources`, { allowPlaceholder: false })),
      enabled: entry.enabled,
    }
  })
  if (new Set(modules.map(item => item.define)).size !== modules.length) {
    fail('invalid_input', 'codegen.hal.modules contains duplicate defines', 'codegen.hal.modules')
  }
  const oscillators = Object.fromEntries(Object.entries(hal?.oscillators ?? {}).map(([name, hz]) => [
    identifier(name, 'codegen.hal.oscillators', /^(HSI|HSE|HSI48|LSI|LSE)$/),
    positiveInteger(hz, `codegen.hal.oscillators.${name}`),
  ]))
  if (libraries.LL !== undefined && (!Array.isArray(ll?.headers) || ll.headers.length === 0)) {
    fail('invalid_input', 'codegen.ll.headers must be non-empty', 'codegen.ll.headers')
  }
  return {
    variant, core,
    ...(libraries.HAL === undefined ? {} : { hal: { header: headerName(hal.header, 'codegen.hal.header'), oscillators, modules } }),
    ...(libraries.LL === undefined ? {} : { ll: { headers: ll.headers.map(header => headerName(header, 'codegen.ll.headers')) } }),
    mdk: {
      packId: identifier(mdk?.packId, 'codegen.mdk.packId', /^[A-Za-z0-9_.-]+$/),
      packUrl: text(mdk?.packUrl, 'codegen.mdk.packUrl'),
      flashAlgorithm: safePath(mdk?.flashAlgorithm, 'codegen.mdk.flashAlgorithm', { allowPlaceholder: false }),
      flashBytes: positiveInteger(mdk?.flashBytes, 'codegen.mdk.flashBytes'),
      fpu: mdk?.fpu === true,
      registerFile: safePath(mdk?.registerFile, 'codegen.mdk.registerFile', { allowPlaceholder: false }),
      svd: safePath(mdk?.svd, 'codegen.mdk.svd', { allowPlaceholder: false }),
    },
  }
}

const VARIANT_PERIPHERALS = { f420: ['pwr'] }

function coreFiles(variant, library) {
  const suffix = library.toLowerCase()
  return [
    ['common/main.h', 'Core/INC/main.h', 'header'],
    ['common/rcc.h', 'Core/INC/rcc.h', 'header'],
    ['common/gpio.h', 'Core/INC/gpio.h', 'header'],
    [`variants/${variant}/it.h`, 'Core/INC/{{serial}}_it.h', 'header'],
    ['common/main.c', 'Core/SRC/main.c', 'entry'],
    [`variants/${variant}/rcc-${suffix}.c`, 'Core/SRC/rcc.c', 'peripheral-init'],
    ['common/gpio.c', 'Core/SRC/gpio.c', 'peripheral-init'],
    ...(VARIANT_PERIPHERALS[variant] ?? []).flatMap(name => [
      [`variants/${variant}/${name}.h`, `Core/INC/${name}.h`, 'header'],
      [`variants/${variant}/${name}-${suffix}.c`, `Core/SRC/${name}.c`, 'peripheral-init'],
    ]),
    [`variants/${variant}/it-${suffix}.c`, 'Core/SRC/{{serial}}_it.c', 'interrupt'],
    ...(library === 'HAL' ? [
      [`variants/${variant}/hal-conf.h`, 'Core/INC/{{serial}}_hal_conf.h', 'header'],
      [`variants/${variant}/hal-msp.c`, 'Core/SRC/{{serial}}_hal_msp.c', 'hal-msp'],
    ] : []),
  ].map(([source, target, role]) => ({ source: `core/${source}`, target, role }))
}

export function validateProfile(profile) {
  if (!isRecord(profile)) fail('invalid_input', 'profile must be an object')
  if (profile['profileFormat'] !== PROFILE_FORMAT) {
    fail('unsupported', `profileFormat must be ${PROFILE_FORMAT}`, 'profileFormat')
  }
  const minEngineVersion = text(profile['minEngineVersion'], 'minEngineVersion', 32)
  if (compareVersions(ENGINE_VERSION, minEngineVersion) < 0) {
    fail('unsupported', `engine ${ENGINE_VERSION} is older than ${minEngineVersion}`, 'minEngineVersion')
  }
  const series = text(profile['series'], 'series', 128)
  const vendor = text(profile['vendor'], 'vendor', 128)
  if (!isRecord(profile['sdk'])) fail('invalid_input', 'sdk must be an object', 'sdk')
  const sdk = {
    version: text(profile['sdk']['version'], 'sdk.version', 64),
    drivers: safePath(profile['sdk']['drivers'], 'sdk.drivers', { allowPlaceholder: false }),
    system: safePath(profile['sdk']['system'], 'sdk.system', { allowPlaceholder: false }),
    cmsisInclude: safePath(profile['sdk']['cmsisInclude'], 'sdk.cmsisInclude', { allowPlaceholder: false }),
    deviceInclude: safePath(profile['sdk']['deviceInclude'], 'sdk.deviceInclude', { allowPlaceholder: false }),
    driverInclude: safePath(profile['sdk']['driverInclude'], 'sdk.driverInclude', { allowPlaceholder: false }),
  }
  if (!isRecord(profile['parts'])) fail('invalid_input', 'parts must be an object', 'parts')
  const parts = Object.fromEntries(Object.entries(profile['parts']).map(([part, value]) => {
    if (!isRecord(value)) fail('invalid_input', `parts.${part} must be an object`, `parts.${part}`)
    if (!isRecord(value['memory'])) fail('invalid_input', `parts.${part}.memory must be an object`, `parts.${part}`)
    if (!isRecord(value['startup'])) fail('invalid_input', `parts.${part}.startup must be an object`, `parts.${part}`)
    if (!isRecord(value['linker'])) fail('invalid_input', `parts.${part}.linker must be an object`, `parts.${part}`)
    const toolchains = Object.keys(value.startup)
    if (toolchains.length === 0 || toolchains.some(id => !IDE_IDS.includes(id))
      || Object.keys(value.linker).some(id => !toolchains.includes(id))) {
      fail('invalid_input', `parts.${part} has an invalid startup/linker toolchain set`, `parts.${part}`)
    }
    const startup = Object.fromEntries(toolchains.map(id => {
      const item = value['startup'][id]
      if (!isRecord(item)) fail('invalid_input', `parts.${part}.startup.${id} must be an object`, `parts.${part}`)
      return [id, {
        source: safePath(item['source'], `parts.${part}.startup.${id}.source`, { allowPlaceholder: false }),
        target: safePath(item['target'], `parts.${part}.startup.${id}.target`),
      }]
    }))
    const linker = Object.fromEntries(toolchains.map(id => {
      const item = value['linker'][id]
      if (!isRecord(item)) fail('invalid_input', `parts.${part}.linker.${id} must be an object`, `parts.${part}`)
      const kind = item['kind']
      if (kind === 'generated-scatter') {
        return [id, { kind, target: safePath(item['target'], `parts.${part}.linker.${id}.target`) }]
      }
      if (kind !== 'sdk') fail('invalid_input', `parts.${part}.linker.${id}.kind must be sdk or generated-scatter`, `parts.${part}`)
      return [id, {
        kind,
        source: safePath(item['source'], `parts.${part}.linker.${id}.source`, { allowPlaceholder: false }),
        target: safePath(item['target'], `parts.${part}.linker.${id}.target`),
      }]
    }))
    return [part, {
      package: text(value['package'], `parts.${part}.package`, 128),
      pinCount: positiveInteger(value['pinCount'], `parts.${part}.pinCount`),
      device: text(value['device'], `parts.${part}.device`, 128),
      define: text(value['define'], `parts.${part}.define`, 128),
      memory: {
        flashBytes: positiveInteger(value['memory']['flashBytes'], `parts.${part}.memory.flashBytes`),
        ramBytes: positiveInteger(value['memory']['ramBytes'], `parts.${part}.memory.ramBytes`),
      },
      startup,
      linker,
    }]
  }))
  if (!isRecord(profile['libraries'])) fail('invalid_input', 'libraries must be an object', 'libraries')
  const supportedLibraries = Object.keys(profile.libraries)
  if (supportedLibraries.length === 0 || supportedLibraries.some(name => !LIBRARIES.includes(name))) {
    fail('invalid_input', 'profile must declare one or more supported libraries', 'libraries')
  }
  const libraries = Object.fromEntries(supportedLibraries.map(name => [name, validateLibrary(profile['libraries'][name], name)]))
  const codegen = validateCodegen(profile['codegen'], libraries)
  const defaults = profile['defaults'] === undefined
    ? { stack: { minBytes: 512 }, heap: { heapBytes: 256 } }
    : {
        stack: { minBytes: positiveInteger(profile['defaults']?.['stack']?.['minBytes'] ?? 512, 'defaults.stack.minBytes') },
        heap: { heapBytes: positiveInteger(profile['defaults']?.['heap']?.['heapBytes'] ?? 256, 'defaults.heap.heapBytes') },
      }
  return {
    profileFormat: PROFILE_FORMAT,
    minEngineVersion,
    series,
    vendor,
    sdk,
    parts,
    libraries,
    codegen,
    defaults,
    ...(profile['legacyProfile'] === undefined
      ? {}
      : { legacyProfile: safePath(profile['legacyProfile'], 'legacyProfile', { allowPlaceholder: false }) }),
  }
}

export function buildGenerationModel({ profile, profilePath = 'project/profiles/profile.json', request }) {
  const parsed = validateProfile(profile)
  if (!isRecord(request)) fail('invalid_input', 'request must be an object')
  const partId = text(request['part'], 'part', 128)
  const packageName = text(request['package'], 'package', 128)
  const library = text(request['library'], 'library', 16)
  const toolchain = text(request['toolchain'], 'toolchain', 16)
  const projectName = text(request['projectName'], 'projectName', 128)
  if (!LIBRARIES.includes(library)) fail('unsupported', `library must be one of ${LIBRARIES.join(', ')}`, 'library')
  if (!IDE_IDS.includes(toolchain)) fail('unsupported', `toolchain must be one of ${IDE_IDS.join(', ')}`, 'toolchain')
  if (request['series'] !== undefined && request['series'] !== parsed.series) {
    fail('invalid_input', `profile series ${parsed.series} does not match request series ${request['series']}`, 'series')
  }
  const part = parsed.parts[partId]
  if (part === undefined) fail('not_covered', `part ${partId} is not covered by profile ${parsed.series}`, 'part')
  if (part.package !== packageName) {
    fail('package_mismatch', `part ${partId} uses package ${part.package}, not ${packageName}`, 'package')
  }
  const librarySpec = parsed.libraries[library]
  if (librarySpec === undefined) fail('unsupported', `profile does not cover the ${library} library`, 'library')
  const startup = part.startup[toolchain]
  const linker = part.linker[toolchain]
  if (startup === undefined || linker === undefined) {
    fail('unsupported', `part ${partId} is not covered for ${toolchain}`, 'toolchain')
  }
  const ideSpec = validateIde(IDE_DEFAULTS[toolchain], toolchain)
  const driverCopy = request['driverCopy'] === undefined ? 'need' : text(request['driverCopy'], 'driverCopy', 8)
  if (!COPY_MODES.includes(driverCopy)) fail('invalid_input', 'driverCopy must be need or all', 'driverCopy')
  const stack = {
    minBytes: positiveInteger(request['stack']?.['minBytes'] ?? parsed.defaults.stack.minBytes, 'stack.minBytes'),
  }
  const heap = {
    heapBytes: positiveInteger(request['heap']?.['heapBytes'] ?? parsed.defaults.heap.heapBytes, 'heap.heapBytes'),
  }
  const values = {
    project: projectName,
    serial: parsed.series.toLowerCase(),
    device: part.device,
    vendor: parsed.vendor,
  }
  const files = [{
    target: '.gitignore',
    role: 'gitignore',
    kind: 'file',
    source: { base: 'template', path: 'ide/project.gitignore' },
    includeInProject: false,
  }]
  for (const target of ['AGENTS.md', 'CLAUDE.md', '.claude/settings.json', '.claude/hooks/check-peripheral.cjs']) {
    files.push({
      target,
      role: 'project-auxiliary',
      kind: 'file',
      source: { base: 'template', path: 'ide/project/' + target },
      includeInProject: false,
    })
  }
  const warnings = []
  for (const entry of coreFiles(parsed.codegen.variant, library)) {
    files.push({
      target: renderPlaceholders(entry.target, values),
      role: entry.role,
      kind: 'file',
      source: { base: 'template', path: entry.source },
      includeInProject: true,
      render: { mode: 'placeholders', placeholders: [...PLACEHOLDERS] },
    })
  }
  files.push({
    target: `Core/SRC/${basename(parsed.sdk.system)}`,
    role: 'system',
    kind: 'file',
    source: { base: 'sdk', path: parsed.sdk.system },
    includeInProject: true,
  })
  for (const tree of librarySpec.copyTrees) {
    files.push({
      target: tree.target,
      role: 'header-tree',
      kind: 'tree',
      source: { base: 'sdk', path: tree.source },
      includeInProject: false,
    })
  }
  const modules = library === 'HAL' ? parsed.codegen.hal.modules.filter(module => module.enabled) : []
  for (const source of new Set([...librarySpec.sources, ...modules.flatMap(module => module.sources)])) {
    files.push({
      target: source,
      role: 'driver-source',
      kind: 'file',
      source: { base: 'sdk', path: source },
      includeInProject: true,
    })
  }
  files.push({
    target: renderPlaceholders(startup.target, values),
    role: 'startup',
    kind: 'file',
    source: { base: 'sdk', path: startup.source },
    includeInProject: true,
    ...(toolchain === 'MDK-ARM' ? { patch: { stackSize: stack.minBytes, heapSize: heap.heapBytes } } : {}),
  })
  if (linker.kind === 'generated-scatter') {
    files.push({
      target: renderPlaceholders(linker.target, values),
      role: 'linker',
      kind: 'generated',
      generator: 'mdk-scatter',
      includeInProject: false,
      params: {
        loadRegion: 'LR_IROM1',
        rom: { base: '0x08000000', size: part.memory.flashBytes },
        ram: { base: '0x20000000', size: part.memory.ramBytes },
      },
    })
  } else {
    files.push({
      target: renderPlaceholders(linker.target, values),
      role: 'linker',
      kind: 'file',
      source: { base: 'sdk', path: linker.source },
      includeInProject: false,
      patch: { stackSize: stack.minBytes, heapSize: heap.heapBytes },
    })
  }
  files.push({
    target: renderPlaceholders(ideSpec.projectFile, values),
    role: 'ide-project',
    kind: 'generated',
    generator: `ide:${toolchain}`,
    includeInProject: false,
    ...(toolchain === 'MDK-ARM' ? { source: { base: 'template', path: 'ide/mdk/project.uvprojx' } } : {}),
  })
  if (ideSpec.projectOptions !== undefined) {
    files.push({
      target: renderPlaceholders(ideSpec.projectOptions, values),
      role: 'ide-options',
      kind: 'generated',
      generator: `ide:${toolchain}`,
      includeInProject: false,
      ...(toolchain === 'MDK-ARM' ? { source: { base: 'template', path: 'ide/mdk/project.uvoptx' } } : {}),
    })
  }
  if (driverCopy === 'all') {
    files.push({
      target: parsed.sdk.drivers,
      role: 'driver-tree',
      kind: 'tree',
      source: { base: 'sdk', path: parsed.sdk.drivers },
      includeInProject: false,
    })
    warnings.push('driverCopy all copies the whole Drivers tree; review unused files before delivery')
  }
  const includes = librarySpec.includeDirs.map(dir => relativeFrom(ideSpec.referenceBase, dir))
  const defines = [...new Set([...librarySpec.defines, part.define])]
  const roleOrder = ['startup', 'entry', 'peripheral-init', 'interrupt', 'hal-msp', 'system', 'driver-source']
  const groups = ideSpec.groups.map(group => ({
    name: group.name.replace('{{drivergroup}}', basename(posix.dirname(parsed.sdk.driverInclude))),
    files: files
      .filter(file => file.includeInProject && group.roles.includes(file.role))
      .sort((left, right) => roleOrder.indexOf(left.role) - roleOrder.indexOf(right.role))
      .map(file => relativeFrom(ideSpec.referenceBase, file.target)),
  })).filter(group => group.files.length > 0)
  warnings.push('clock uses the template default; request.clock is recorded but not applied')
  if (toolchain === 'IAR') warnings.push('IAR build requires a licensed toolchain; static verification only')
  const clock = request['clock'] === undefined
    ? null
    : { ...request['clock'], applied: false }
  const buildCommand = {
    steps: ideSpec.steps.map(step => ({
      executable: step.executable,
      args: step.args.map(arg => renderPlaceholders(arg, values)),
      cwd: step.cwd,
      shell: step.shell,
    })),
  }
  const projectDescriptor = {
    schemaVersion: 1,
    hardware: { part: partId, packageName },
    project: {
      name: projectName,
      vendor: parsed.vendor,
      series: parsed.series,
      chip: partId,
      memory: { ...part.memory },
      stack: { minBytes: stack.minBytes, heapBytes: heap.heapBytes },
      library,
      libraryCopy: driverCopy,
      toolchain,
      sdk: { version: parsed.sdk.version },
      origin: 'skeleton',
      generator: {
        engineVersion: ENGINE_VERSION,
        profile: parsed.series,
      },
    },
    ...(clock === null ? {} : { clock }),
  }
  return {
    modelFormat: MODEL_FORMAT,
    profile: {
      format: parsed.profileFormat,
      series: parsed.series,
      path: profilePath,
      ...(parsed.legacyProfile === undefined ? {} : { legacyProfile: parsed.legacyProfile }),
    },
    request: {
      part: partId,
      ...(request['series'] === undefined ? {} : { series: request['series'] }),
      package: packageName,
      library,
      toolchain,
      projectName,
      driverCopy,
    },
    target: {
      part: partId,
      package: packageName,
      pinCount: part.pinCount,
      device: part.device,
      define: part.define,
      memory: { ...part.memory },
      stack,
      heap,
    },
    sdk: {
      version: parsed.sdk.version,
      layout: {
        drivers: parsed.sdk.drivers,
        system: parsed.sdk.system,
        cmsisInclude: parsed.sdk.cmsisInclude,
        deviceInclude: parsed.sdk.deviceInclude,
        driverInclude: parsed.sdk.driverInclude,
      },
    },
    ide: {
      id: toolchain,
      root: ideSpec.root,
      referenceBase: ideSpec.referenceBase,
      projectFile: renderPlaceholders(ideSpec.projectFile, values),
      ...(ideSpec.projectOptions === undefined ? {} : { projectOptions: renderPlaceholders(ideSpec.projectOptions, values) }),
      buildCommand,
    },
    codegen: parsed.codegen,
    defines,
    includes,
    groups,
    files,
    projectDescriptor,
    ...(clock === null ? {} : { clock }),
    warnings,
    gaps: [],
  }
}
