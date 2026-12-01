#!/usr/bin/env node
import { createRequire } from 'node:module'

const __nodeRequire = createRequire(import.meta.url)
const __importMetaUrl = import.meta.url
const __modules = new Map()
const __cache = new Map()
function __require(id) {
  if (__cache.has(id)) return __cache.get(id)
  const factory = __modules.get(id)
  if (factory === undefined) throw new Error('unknown bundled module: ' + id)
  const exports = {}
  __cache.set(id, exports)
  factory(exports, __require)
  return exports
}

__modules.set(0, (exports, __require) => {
const { readFileSync } = __nodeRequire('node:fs');
const { resolve } = __nodeRequire('node:path');
const { pathToFileURL } = __nodeRequire('node:url');
const { isProjectGenerateError } = __require(1);
const { create } = __require(2);
const { importConfig } = __require(19);
const { plan } = __require(5);
const { scan } = __require(21);
const { verify } = __require(22);

function parseArgs(argv) {
  const args = {}
  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index]
    if (!token.startsWith('--')) throw new Error(`unexpected argument: ${token}`)
    const key = token.slice(2)
    const value = argv[index + 1]
    if (value === undefined || value.startsWith('--')) throw new Error(`missing value for ${token}`)
    args[key] = value
    index += 1
  }
  return args
}

function readRequest(value) {
  if (value === undefined) throw new Error('--request is required')
  const source = value.trim().startsWith('{') ? value : readFileSync(resolve(value), 'utf8')
  return JSON.parse(source)
}

function usage() {
  return [
    'Usage: node engine/cli.mjs <plan|create|verify|scan|import> --request <json|file> [--pack <pack-root>] [--data <knowledge-root>] [--expected-plan-hash <sha256:...>]',
    '',
    'plan/verify/scan are read-only; create writes only to an empty projectRoot; import defaults to dry-run.',
  ].join('\n')
}

function writeError(error) {
  const status = isProjectGenerateError(error) ? error.code : 'io_error'
  const payload = {
    status,
    ...(isProjectGenerateError(error) && error.field !== undefined ? { field: error.field } : {}),
    message: error instanceof Error ? error.message : String(error),
  }
  process.stdout.write(`${JSON.stringify(payload, null, 2)}\n`)
  process.exitCode = 1
}

function main() {
  const [command, ...rest] = process.argv.slice(2)
  if (command === undefined || command === '--help' || command === '-h') {
    process.stdout.write(`${usage()}\n`)
    return
  }
  if (command !== 'plan' && command !== 'create' && command !== 'verify' && command !== 'scan' && command !== 'import') {
    throw new Error(`command ${command} is not implemented; only plan, create, verify, scan and import are available`)
  }
  const args = parseArgs(rest)
  const request = readRequest(args.request)
  if (args['expected-plan-hash'] !== undefined) request.expectedPlanHash = args['expected-plan-hash']
  if (command === 'scan') {
    process.stdout.write(`${JSON.stringify(scan({ request }), null, 2)}\n`)
    return
  }
  if (command === 'import') {
    process.stdout.write(`${JSON.stringify(importConfig({ request }), null, 2)}\n`)
    return
  }
  if (args.pack === undefined) throw new Error('--pack is required')
  const options = { packRoot: resolve(args.pack), dataRoot: args.data === undefined ? undefined : resolve(args.data) }
  const result = command === 'plan'
    ? plan({ request, ...options })
    : command === 'create'
      ? create({ request, ...options })
      : verify({ request, ...options })
  process.stdout.write(`${JSON.stringify(result, null, 2)}\n`)
}

if (process.argv[1] !== undefined && __importMetaUrl === pathToFileURL(process.argv[1]).href) {
  try {
    main()
  } catch (error) {
    writeError(error)
  }
}


})
__modules.set(1, (exports, __require) => {
class ProjectGenerateError extends Error {
  constructor(code, message, details = {}) {
    super(message)
    this.name = 'ProjectGenerateError'
    this.code = code
    this.status = details.status ?? code
    this.field = details.field
    this.details = details
  }
}

function fail(code, message, details) {
  throw new ProjectGenerateError(code, message, details)
}

function isProjectGenerateError(error) {
  return error instanceof ProjectGenerateError
}

exports.ProjectGenerateError = ProjectGenerateError;
exports.fail = fail;
exports.isProjectGenerateError = isProjectGenerateError;
})
__modules.set(2, (exports, __require) => {
const { closeSync, existsSync, fsyncSync, mkdirSync, openSync, readFileSync, readdirSync, rmdirSync, statSync, unlinkSync, writeFileSync } = __nodeRequire('node:fs');
const { dirname, join, resolve } = __nodeRequire('node:path');
const { createContext } = __require(3);
const { fail } = __require(1);
const { preparePlan } = __require(5);
const { patchMemorySizes } = __require(18);
const { pathInside } = __require(4);

function createJournal() {
  return { files: [], directories: [] }
}

function ensureDirectory(directory, projectRoot, journal) {
  if (existsSync(directory)) {
    if (!statSync(directory).isDirectory()) {
      fail('invalid_input', `target parent is not a directory: ${directory}`, { field: 'files' })
    }
    return
  }
  const parent = dirname(directory)
  if (parent !== directory) ensureDirectory(parent, projectRoot, journal)
  try {
    mkdirSync(directory)
    journal.directories.push(directory)
  } catch (error) {
    if (error?.code !== 'EEXIST') throw error
  }
}

function writeNewFile(target, content, projectRoot, journal) {
  if (!pathInside(projectRoot, target)) {
    fail('invalid_input', `target escapes projectRoot: ${target}`, { field: 'files' })
  }
  ensureDirectory(dirname(target), projectRoot, journal)
  const fd = openSync(target, 'wx')
  journal.files.push(target)
  try {
    writeFileSync(fd, content, 'utf8')
    fsyncSync(fd)
  } finally {
    closeSync(fd)
  }
}

function copyTree(source, target, projectRoot, journal) {
  ensureDirectory(target, projectRoot, journal)
  for (const entry of readdirSync(source, { withFileTypes: true })) {
    const from = join(source, entry.name)
    const to = join(target, entry.name)
    if (entry.isDirectory()) {
      copyTree(from, to, projectRoot, journal)
    } else if (entry.isFile()) {
      ensureDirectory(dirname(to), projectRoot, journal)
      const fd = openSync(to, 'wx')
      journal.files.push(to)
      try {
        writeFileSync(fd, readFileSync(from))
        fsyncSync(fd)
      } finally {
        closeSync(fd)
      }
    } else {
      fail('unsupported', `tree contains an unsupported entry: ${from}`, { field: 'files' })
    }
  }
}

function writeFile(file, model, roots, journal) {
  const target = resolve(model.projectRoot, file.target)
  if (!pathInside(model.projectRoot, target)) {
    fail('invalid_input', `target escapes projectRoot: ${file.target}`, { field: 'files' })
  }
  if (file.kind === 'tree') {
    const source = resolve(file.source.base === 'sdk' ? roots.sdk : roots.data, file.source.path)
    copyTree(source, target, model.projectRoot, journal)
    return
  }
  if (roots.contents.has(file.target)) {
    writeNewFile(target, roots.contents.get(file.target), model.projectRoot, journal)
    return
  }
  const source = resolve(file.source.base === 'sdk' ? roots.sdk : roots.data, file.source.path)
  const sourceText = readFileSync(source, 'utf8')
  const content = file.patch === undefined ? sourceText : patchMemorySizes(file, sourceText)
  writeNewFile(target, content, model.projectRoot, journal)
}

function rollback(projectRoot, rootExisted, journal) {
  for (const file of [...journal.files].reverse()) {
    try {
      unlinkSync(file)
    } catch {
      // A concurrent writer may already have removed or replaced it.
    }
  }
  for (const directory of [...journal.directories].reverse()) {
    try {
      rmdirSync(directory)
    } catch {
      // Keep any directory that now contains a concurrent writer's entry.
    }
  }
  if (!rootExisted) {
    try {
      rmdirSync(projectRoot)
    } catch {
      // Keep a non-empty project root created concurrently.
    }
  }
}

function create({ request, packRoot, dataRoot, testHooks }) {
  const { preview: planned, contents } = preparePlan({ request, packRoot, dataRoot })
  if (request?.expectedPlanHash !== undefined && request.expectedPlanHash !== planned.planHash) {
    fail('plan_mismatch', 'expectedPlanHash does not match the current plan', { field: 'expectedPlanHash' })
  }
  const projectRoot = planned.projectRoot
  const context = createContext({ request: { projectRoot }, packRoot, dataRoot, command: 'create' })
  const rootExisted = context.projectRootState.exists
  const roots = { sdk: planned.sdk.root, data: planned.pack.dataRoot, contents }
  const driverTree = planned.files.find((file) => file.role === 'driver-tree')
  const journal = createJournal()
  let writeIndex = 0
  try {
    for (const file of planned.files) {
      // Full SDK copies also supply the IDE's individual driver and header inputs.
      if (driverTree !== undefined && file.source?.base === 'sdk' && file.source.path === file.target
        && file.target.startsWith(`${driverTree.target}/`) && file.patch === undefined) continue
      testHooks?.beforeWrite?.({ target: file.target, index: writeIndex++ })
      writeFile(file, planned, roots, journal)
    }
  } catch (error) {
    rollback(projectRoot, rootExisted, journal)
    throw error
  }
  return {
    status: 'ok',
    command: 'create',
    contractVersion: planned.contractVersion,
    planHash: planned.planHash,
    projectRoot,
    toolchain: planned.ide.id,
    files: planned.files.map((file) => ({ path: file.target, role: file.role, kind: file.kind })),
    inputs: planned.inputs,
    buildCommand: planned.buildCommand,
    projectDescriptor: planned.projectDescriptor,
    warnings: planned.warnings,
    gaps: planned.gaps,
  }
}

exports.create = create;
})
__modules.set(3, (exports, __require) => {
const { existsSync, realpathSync, statSync } = __nodeRequire('node:fs');
const { isAbsolute, join, resolve } = __nodeRequire('node:path');
const { fail } = __require(1);
const { assertDirectory, assertEmptyDirectory } = __require(4);

function createContext({ request, packRoot, dataRoot, command = 'plan', allowNonEmpty = false }) {
  if (typeof packRoot !== 'string' || !isAbsolute(packRoot)) {
    fail('invalid_input', 'packRoot must be an absolute path', { field: 'packRoot' })
  }
  let resolvedPackRoot
  try {
    resolvedPackRoot = realpathSync.native(packRoot)
  } catch (error) {
    fail('invalid_input', `packRoot is not readable: ${error instanceof Error ? error.message : String(error)}`, { field: 'packRoot' })
  }
  if (!statSync(resolvedPackRoot).isDirectory()) fail('invalid_input', 'packRoot must be a directory', { field: 'packRoot' })

  const knowledgeRoot = dataRoot === undefined
    ? join(resolvedPackRoot, 'references', 'knowledge')
    : resolve(dataRoot)
  if (!existsSync(knowledgeRoot)) {
    fail('invalid_input', `knowledge data root is missing: ${knowledgeRoot}`, { field: 'dataRoot' })
  }
  let resolvedKnowledgeRoot
  try {
    resolvedKnowledgeRoot = assertDirectory(knowledgeRoot, 'dataRoot')
  } catch (error) {
    fail('invalid_input', error instanceof Error ? error.message : String(error), { field: 'dataRoot' })
  }

  const projectRoot = resolve(request.projectRoot)
  let projectRootState
  try {
    projectRootState = assertEmptyDirectory(projectRoot, 'projectRoot')
  } catch (error) {
    fail('invalid_input', error instanceof Error ? error.message : String(error), { field: 'projectRoot' })
  }
  if (projectRootState.exists && !projectRootState.empty && !allowNonEmpty) {
    fail('not_empty', 'projectRoot must be empty for create-only skeleton generation', { field: 'projectRoot' })
  }
  if (projectRootState.exists && !statSync(projectRoot).isDirectory()) {
    fail('invalid_input', 'projectRoot must be a directory', { field: 'projectRoot' })
  }

  return {
    command,
    packRoot: resolvedPackRoot,
    dataRoot: resolvedKnowledgeRoot,
    projectRoot,
    projectRootState,
    warnings: [],
  }
}

exports.createContext = createContext;
})
__modules.set(4, (exports, __require) => {
const { existsSync, lstatSync, mkdirSync, readdirSync, realpathSync, statSync } = __nodeRequire('node:fs');
const { dirname, isAbsolute, join, relative, resolve, sep } = __nodeRequire('node:path');

function toPosix(value) {
  return String(value).replaceAll('\\', '/')
}

function isSafeRelative(value) {
  if (typeof value !== 'string' || value.trim() === '') return false
  if (isAbsolute(value) || /^[A-Za-z]:[\\/]/.test(value)) return false
  const parts = value.replaceAll('\\', '/').split('/')
  return parts.every(part => part !== '' && part !== '.' && part !== '..') && !value.includes('\0')
}

function resolveWithin(root, relativePath, label = relativePath) {
  if (!isSafeRelative(relativePath)) throw new Error(`${label} must be a safe relative path`)
  const target = resolve(root, ...relativePath.replaceAll('\\', '/').split('/'))
  const rel = relative(root, target)
  if (rel === '' || rel.startsWith('..') || rel.includes(`..${sep}`) || isAbsolute(rel)) {
    throw new Error(`${label} escapes the root`)
  }
  return target
}

function assertDirectory(path, label) {
  let info
  try {
    info = statSync(path)
  } catch (error) {
    throw new Error(`${label} is not readable: ${error instanceof Error ? error.message : String(error)}`)
  }
  if (!info.isDirectory()) throw new Error(`${label} must be a directory`)
  return realpathSync.native(path)
}

function assertEmptyDirectory(path, label = 'projectRoot') {
  if (!existsSync(path)) return { exists: false, empty: true }
  const info = lstatSync(path)
  if (!info.isDirectory()) throw new Error(`${label} must be a directory`)
  const entries = readdirSync(path)
  return { exists: true, empty: entries.length === 0, entries }
}

function ensureDirectory(path) {
  mkdirSync(path, { recursive: true })
  return path
}

function pathInside(root, target) {
  const rel = relative(resolve(root), resolve(target))
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel))
}

function siblingOf(file, ...parts) {
  return join(dirname(file), ...parts)
}

exports.toPosix = toPosix;
exports.isSafeRelative = isSafeRelative;
exports.resolveWithin = resolveWithin;
exports.assertDirectory = assertDirectory;
exports.assertEmptyDirectory = assertEmptyDirectory;
exports.ensureDirectory = ensureDirectory;
exports.pathInside = pathInside;
exports.siblingOf = siblingOf;
})
__modules.set(5, (exports, __require) => {
const { existsSync, readFileSync, statSync } = __nodeRequire('node:fs');
const { relative, resolve } = __nodeRequire('node:path');
const { buildGenerationModel, ContractError, renderPlaceholders } = __require(6);
const { CONTRACT_VERSION, normalizeRequest } = __require(7);
const { createContext } = __require(3);
const { fail } = __require(1);
const { createIdeFiles } = __require(9);
const { loadProfile } = __require(15);
const { preflightSdk } = __require(16);
const { sha256Bytes, sha256File, sha256Text, sha256Tree } = __require(17);
const { isSafeRelative, pathInside, resolveWithin } = __require(4);

function checkSource(file, { sdkRoot, dataRoot }) {
  if (file.kind === 'generated' && file.source === undefined) return
  if (file.source === undefined) fail('missing_template', `source metadata is missing for ${file.target}`, { field: 'files' })
  const root = file.source.base === 'sdk' ? sdkRoot : dataRoot
  const source = resolveWithin(root, file.source.path, `source ${file.source.path}`)
  if (!existsSync(source)) {
    const code = file.source.base === 'knowledge' ? 'missing_template' : 'sdk_mismatch'
    fail(code, `source is missing: ${file.source.path}`, { field: 'files' })
  }
  if (file.kind === 'tree' && !statSync(source).isDirectory()) {
    fail('missing_template', `source must be a directory: ${file.source.path}`, { field: 'files' })
  }
  if (file.kind !== 'tree' && !statSync(source).isFile()) {
    fail(file.source.base === 'knowledge' ? 'missing_template' : 'sdk_mismatch', `source must be a file: ${file.source.path}`, { field: 'files' })
  }
}

function checkTargets(files, projectRoot) {
  for (const file of files) {
    if (!isSafeRelative(file.target)) {
      fail('invalid_input', `target is not a safe relative path: ${file.target}`, { field: 'files' })
    }
    if (!pathInside(projectRoot, resolve(projectRoot, file.target))) {
      fail('invalid_input', `target escapes projectRoot: ${file.target}`, { field: 'files' })
    }
  }
}

function plan(input) {
  return preparePlan(input).preview
}

function preparePlan(input) {
  try {
    return buildPlan(input)
  } catch (error) {
    if (error instanceof ContractError) fail(error.code, error.message, { field: error.field })
    throw error
  }
}

function buildPlan({ request, packRoot, dataRoot, allowNonEmpty = false }) {
  const normalized = normalizeRequest(request, { command: 'plan' })
  const context = createContext({ request: normalized, packRoot, dataRoot, command: 'plan', allowNonEmpty })
  const loaded = loadProfile({
    dataRoot: context.dataRoot,
    series: normalized.series,
    part: normalized.part,
    packageName: normalized.package,
  })
  const sdk = preflightSdk({
    sdkRoot: normalized.sdkRoot,
    sdkVersion: normalized.sdkVersion,
    profile: loaded.profile,
  })
  const profilePath = relative(context.dataRoot, loaded.file).replaceAll('\\', '/')
  const model = buildGenerationModel({
    profile: loaded.profile,
    profilePath,
    request: normalized,
  })
  const roots = { sdkRoot: sdk.root, dataRoot: context.dataRoot }
  for (const file of model.files) checkSource(file, roots)
  const templateHashes = new Map()
  const readTemplate = (file) => {
    const source = resolveWithin(roots.dataRoot, file.source.path, `source ${file.source.path}`)
    const bytes = readFileSync(source)
    templateHashes.set(file.target, sha256Bytes(bytes))
    return bytes.toString('utf8')
  }
  const generated = createIdeFiles(model, readTemplate)
  const plannedTargets = new Set(model.files.map((file) => file.target))
  for (const target of generated.keys()) {
    if (plannedTargets.has(target)) continue
    model.files.push({
      target,
      role: 'ide-companion',
      kind: 'generated',
      generator: `ide:${model.ide.id}`,
      includeInProject: false,
    })
    plannedTargets.add(target)
  }
  checkTargets(model.files, context.projectRoot)
  for (const file of model.files) {
    if (file.kind === 'generated' && !generated.has(file.target)) {
      fail('unsupported', `no ${model.ide.id} adapter output for ${file.target}`, { field: 'files' })
    }
  }

  const contents = new Map(generated)
  const inputs = model.files.map((file) => {
    if (file.kind === 'generated') {
      const sourceSha256 = templateHashes.get(file.target)
      return {
        target: file.target,
        sha256: sha256Text(generated.get(file.target)),
        ...(sourceSha256 === undefined ? {} : { sourceSha256 }),
      }
    }
    if (file.render?.mode === 'placeholders' && file.source.base === 'knowledge') {
      const content = renderPlaceholders(readTemplate(file), {
        project: model.request.projectName,
        serial: model.profile.series.toLowerCase(),
        device: model.target.device,
        vendor: model.projectDescriptor.project.vendor,
      })
      contents.set(file.target, content)
      return { target: file.target, sha256: templateHashes.get(file.target), renderedSha256: sha256Text(content) }
    }
    const root = file.source.base === 'sdk' ? sdk.root : context.dataRoot
    const source = resolveWithin(root, file.source.path, `source ${file.source.path}`)
    return { target: file.target, sha256: file.kind === 'tree' ? sha256Tree(source) : sha256File(source) }
  })
  const planHash = sha256Text(JSON.stringify({
    contractVersion: CONTRACT_VERSION,
    projectRoot: context.projectRoot,
    request: normalized,
    model,
    inputs,
    sdkVersion: sdk.version,
  }))
  const warnings = [...context.warnings, ...sdk.warnings, ...model.warnings]
  const preview = {
    status: 'ok',
    command: 'plan',
    contractVersion: CONTRACT_VERSION,
    planHash,
    projectRoot: context.projectRoot,
    ...model,
    inputs,
    sdk: { ...model.sdk, root: sdk.root },
    pack: { root: context.packRoot, dataRoot: context.dataRoot },
    buildCommand: model.ide.buildCommand,
    warnings,
    gaps: [...model.gaps],
  }
  return { preview, contents }
}

exports.plan = plan;
exports.preparePlan = preparePlan;
})
__modules.set(6, (exports, __require) => {
const { basename, posix } = __nodeRequire('node:path');

const PROFILE_FORMAT = 'mcu-project-profile/1'
const MODEL_FORMAT = 'mcu-generation-model/1'
const ENGINE_VERSION = '0.1.0'
const IDE_IDS = Object.freeze(['MDK-ARM', 'IAR', 'EIDE', 'Makefile', 'CMake'])
const LIBRARIES = Object.freeze(['HAL', 'LL'])
const PLACEHOLDERS = Object.freeze(['project', 'serial', 'device', 'vendor'])
const COPY_MODES = Object.freeze(['need', 'all'])

const PLACEHOLDER = /\{\{([a-z][a-z0-9]*)\}\}/g
const SEGMENT = /^[^<>:"|?*\u0000]+$/

class ContractError extends Error {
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

function toPosix(value) {
  return String(value).replaceAll('\\', '/')
}

function isSafeRelative(value, { allowPlaceholder = true, allowDot = false } = {}) {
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

function renderPlaceholders(value, values) {
  return String(value).replace(PLACEHOLDER, (match, name) => {
    if (!PLACEHOLDERS.includes(name)) fail('invalid_input', `unsupported placeholder ${match}`, 'placeholder')
    if (!(name in values)) fail('invalid_input', `missing placeholder value ${match}`, 'placeholder')
    return values[name]
  })
}

function checkPlaceholders(value, field) {
  const source = String(value)
  for (const match of source.matchAll(PLACEHOLDER)) {
    if (!PLACEHOLDERS.includes(match[1])) fail('invalid_input', `${field} uses unsupported placeholder ${match[0]}`, field)
  }
  const stripped = source.replace(PLACEHOLDER, '')
  if (stripped.includes('{{') || stripped.includes('}}')) {
    fail('invalid_input', `${field} contains an unclosed or unsupported placeholder`, field)
  }
}

function relativeFrom(referenceBase, target) {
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

function validateFileSpec(value, field, { requireLibrary = false } = {}) {
  if (!isRecord(value)) fail('invalid_input', `${field} must be an object`, field)
  const source = safePath(value['source'], `${field}.source`, { allowPlaceholder: false })
  const target = safePath(value['target'], `${field}.target`)
  checkPlaceholders(target, `${field}.target`)
  const role = text(value['role'], `${field}.role`, 32)
  return {
    source,
    target,
    role,
    ...(requireLibrary ? { library: value['library'] } : {}),
  }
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

function validateMdkHalTemplate(value, field) {
  if (!isRecord(value) || !Array.isArray(value['files']) || !Array.isArray(value['extraSources'])) {
    fail('invalid_input', `${field} requires files and extraSources arrays`, field)
  }
  return {
    root: safePath(value['root'], `${field}.root`, { allowPlaceholder: false }),
    files: value['files'].map((entry, index) => validateFileSpec(entry, `${field}.files[${index}]`)),
    extraSources: value['extraSources'].map((source, index) =>
      safePath(source, `${field}.extraSources[${index}]`, { allowPlaceholder: false })),
    stackBytes: positiveInteger(value['stackBytes'], `${field}.stackBytes`),
    heapBytes: positiveInteger(value['heapBytes'], `${field}.heapBytes`),
  }
}

function validateProfile(profile) {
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
    const startup = Object.fromEntries(IDE_IDS.map(id => {
      const item = value['startup'][id]
      if (!isRecord(item)) fail('invalid_input', `parts.${part}.startup.${id} must be an object`, `parts.${part}`)
      return [id, {
        source: safePath(item['source'], `parts.${part}.startup.${id}.source`, { allowPlaceholder: false }),
        target: safePath(item['target'], `parts.${part}.startup.${id}.target`),
      }]
    }))
    const linker = Object.fromEntries(IDE_IDS.map(id => {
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
      ...(value['mdkHalTemplate'] === undefined ? {} : {
        mdkHalTemplate: validateMdkHalTemplate(value['mdkHalTemplate'], `parts.${part}.mdkHalTemplate`),
      }),
    }]
  }))
  if (!isRecord(profile['libraries'])) fail('invalid_input', 'libraries must be an object', 'libraries')
  const libraries = Object.fromEntries(LIBRARIES.map(name => [name, validateLibrary(profile['libraries'][name], name)]))
  if (!isRecord(profile['skeleton'])) fail('invalid_input', 'skeleton must be an object', 'skeleton')
  const skeleton = {
    templates: safePath(profile['skeleton']['templates'], 'skeleton.templates', { allowPlaceholder: false }),
    common: Array.isArray(profile['skeleton']['common'])
      ? profile['skeleton']['common'].map((entry, index) => validateFileSpec(entry, `skeleton.common[${index}]`))
      : fail('invalid_input', 'skeleton.common must be an array', 'skeleton.common'),
    libraries: Object.fromEntries(LIBRARIES.map(name => {
      const entries = profile['skeleton']['libraries']?.[name]
      if (!Array.isArray(entries)) fail('invalid_input', `skeleton.libraries.${name} must be an array`, 'skeleton.libraries')
      return [name, entries.map((entry, index) => validateFileSpec(entry, `skeleton.libraries.${name}[${index}]`))]
    })),
  }
  if (!isRecord(profile['ide'])) fail('invalid_input', 'ide must be an object', 'ide')
  const ide = Object.fromEntries(IDE_IDS.map(id => [id, validateIde(profile['ide'][id], id)]))
  const defaults = profile['defaults'] === undefined
    ? { stack: { minBytes: 1024 }, heap: { heapBytes: 512 } }
    : {
        stack: { minBytes: positiveInteger(profile['defaults']?.['stack']?.['minBytes'] ?? 1024, 'defaults.stack.minBytes') },
        heap: { heapBytes: positiveInteger(profile['defaults']?.['heap']?.['heapBytes'] ?? 512, 'defaults.heap.heapBytes') },
      }
  return {
    profileFormat: PROFILE_FORMAT,
    minEngineVersion,
    series,
    vendor,
    sdk,
    parts,
    libraries,
    skeleton,
    ide,
    defaults,
    ...(profile['legacyProfile'] === undefined
      ? {}
      : { legacyProfile: safePath(profile['legacyProfile'], 'legacyProfile', { allowPlaceholder: false }) }),
  }
}

function buildGenerationModel({ profile, profilePath = 'project/profiles/profile.json', request }) {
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
  const ideSpec = parsed.ide[toolchain]
  const mdkHalTemplate = toolchain === 'MDK-ARM' && library === 'HAL' ? part.mdkHalTemplate : undefined
  const driverCopy = request['driverCopy'] === undefined ? 'need' : text(request['driverCopy'], 'driverCopy', 8)
  if (!COPY_MODES.includes(driverCopy)) fail('invalid_input', 'driverCopy must be need or all', 'driverCopy')
  const stack = {
    minBytes: positiveInteger(request['stack']?.['minBytes'] ?? mdkHalTemplate?.stackBytes ?? parsed.defaults.stack.minBytes, 'stack.minBytes'),
  }
  const heap = {
    heapBytes: positiveInteger(request['heap']?.['heapBytes'] ?? mdkHalTemplate?.heapBytes ?? parsed.defaults.heap.heapBytes, 'heap.heapBytes'),
  }
  const values = {
    project: projectName,
    serial: parsed.series.toLowerCase(),
    device: part.device,
    vendor: parsed.vendor,
  }
  const files = []
  const warnings = []
  const templateRoot = mdkHalTemplate?.root ?? parsed.skeleton.templates
  const skeleton = mdkHalTemplate?.files ?? [...parsed.skeleton.common, ...parsed.skeleton.libraries[library]]
  for (const entry of skeleton) {
    files.push({
      target: renderPlaceholders(entry.target, values),
      role: entry.role,
      kind: 'file',
      source: { base: 'knowledge', path: `${templateRoot}/${entry.source}` },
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
  for (const source of new Set([...librarySpec.sources, ...(mdkHalTemplate?.extraSources ?? [])])) {
    files.push({
      target: source,
      role: 'driver-source',
      kind: 'file',
      source: { base: 'sdk', path: source },
      includeInProject: true,
    })
  }
  const startup = part.startup[toolchain]
  files.push({
    target: renderPlaceholders(startup.target, values),
    role: 'startup',
    kind: 'file',
    source: { base: 'sdk', path: startup.source },
    includeInProject: true,
    ...(toolchain === 'MDK-ARM' ? { patch: { stackSize: stack.minBytes, heapSize: heap.heapBytes } } : {}),
  })
  const linker = part.linker[toolchain]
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
    ...(mdkHalTemplate === undefined ? {} : { source: { base: 'knowledge', path: `${templateRoot}/project.uvprojx` } }),
  })
  if (ideSpec.projectOptions !== undefined) {
    files.push({
      target: renderPlaceholders(ideSpec.projectOptions, values),
      role: 'ide-options',
      kind: 'generated',
      generator: `ide:${toolchain}`,
      includeInProject: false,
      ...(mdkHalTemplate === undefined ? {} : { source: { base: 'knowledge', path: `${templateRoot}/project.uvoptx` } }),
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
    name: group.name,
    files: files
      .filter(file => file.includeInProject && group.roles.includes(file.role))
      .sort((left, right) => roleOrder.indexOf(left.role) - roleOrder.indexOf(right.role))
      .map(file => relativeFrom(ideSpec.referenceBase, file.target)),
  })).filter(group => group.files.length > 0)
  if (mdkHalTemplate === undefined) {
    warnings.push('clock uses the SDK template default; record clock evidence separately and verify with reference rcc')
  } else {
    warnings.push('clock uses the project template default (HSI 8 MHz); request.clock is recorded but not applied')
  }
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

exports.ContractError = ContractError;
exports.toPosix = toPosix;
exports.isSafeRelative = isSafeRelative;
exports.renderPlaceholders = renderPlaceholders;
exports.relativeFrom = relativeFrom;
exports.validateProfile = validateProfile;
exports.buildGenerationModel = buildGenerationModel;
exports.PROFILE_FORMAT = PROFILE_FORMAT;
exports.MODEL_FORMAT = MODEL_FORMAT;
exports.ENGINE_VERSION = ENGINE_VERSION;
exports.IDE_IDS = IDE_IDS;
exports.LIBRARIES = LIBRARIES;
exports.PLACEHOLDERS = PLACEHOLDERS;
exports.COPY_MODES = COPY_MODES;
})
__modules.set(7, (exports, __require) => {
const { isAbsolute } = __nodeRequire('node:path');
const { fail } = __require(1);
const { isRecord } = __require(8);

const CONTRACT_VERSION = 'project-generate/1'
const ENGINE_VERSION = '0.1.0'
const COMMANDS = Object.freeze(['plan', 'create', 'verify', 'scan', 'import'])
const PLAN_COMMAND = 'plan'
const TOOLCHAINS = Object.freeze(['MDK-ARM', 'IAR', 'EIDE', 'Makefile', 'CMake'])
const LIBRARIES = Object.freeze(['HAL', 'LL'])
const COPY_MODES = Object.freeze(['need', 'all'])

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

function normalizeRequest(input, { command = PLAN_COMMAND } = {}) {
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

exports.normalizeRequest = normalizeRequest;
exports.CONTRACT_VERSION = CONTRACT_VERSION;
exports.ENGINE_VERSION = ENGINE_VERSION;
exports.COMMANDS = COMMANDS;
exports.PLAN_COMMAND = PLAN_COMMAND;
exports.TOOLCHAINS = TOOLCHAINS;
exports.LIBRARIES = LIBRARIES;
exports.COPY_MODES = COPY_MODES;
})
__modules.set(8, (exports, __require) => {
const { readFileSync } = __nodeRequire('node:fs');

const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value)

function readJsonFile(file, label = file) {
  let source
  try {
    source = readFileSync(file, 'utf8')
  } catch (error) {
    throw new Error(`${label} is not readable: ${error instanceof Error ? error.message : String(error)}`)
  }
  try {
    return JSON.parse(source)
  } catch (error) {
    throw new Error(`${label} is not valid JSON: ${error instanceof Error ? error.message : String(error)}`)
  }
}

exports.readJsonFile = readJsonFile;
exports.isRecord = isRecord;
})
__modules.set(9, (exports, __require) => {
const { fail } = __require(1);
const { createMdkFiles } = __require(10);
const { createMakefileFiles } = __require(11);
const { createCmakeFiles } = __require(12);
const { createEideFiles } = __require(13);
const { createIarFiles } = __require(14);

const ADAPTERS = new Map([
  ['MDK-ARM', createMdkFiles],
  ['Makefile', createMakefileFiles],
  ['CMake', createCmakeFiles],
  ['EIDE', createEideFiles],
  ['IAR', createIarFiles],
])

function createIdeFiles(model, readTemplate) {
  const adapter = ADAPTERS.get(model.ide.id)
  if (adapter === undefined) fail('unsupported', `toolchain ${model.ide.id} is not supported`, { field: 'toolchain' })
  return adapter(model, readTemplate)
}

function supportedIdeIds() {
  return [...ADAPTERS.keys()]
}

exports.createIdeFiles = createIdeFiles;
exports.supportedIdeIds = supportedIdeIds;
})
__modules.set(10, (exports, __require) => {
const { extname } = __nodeRequire('node:path');
const { relativeFrom } = __require(6);
const { fail } = __require(1);

const xmlEscape = (value) => String(value)
  .replaceAll('&', '&amp;')
  .replaceAll('<', '&lt;')
  .replaceAll('>', '&gt;')
  .replaceAll('"', '&quot;')
  .replaceAll("'", '&apos;')

const hex = (value) => `0x${Number(value).toString(16).toUpperCase().padStart(8, '0')}`
const fileTypes = { '.c': 1, '.s': 2, '.o': 3, '.lib': 4, '.cpp': 7 }

const toMdkPath = (value) => {
  const path = String(value).replaceAll('/', '\\')
  return path.startsWith('..') ? path : `.\\${path}`
}

function scatter(model, file) {
  const params = file.params ?? {}
  const load = params.loadRegion ?? 'LR_IROM1'
  const rom = params.rom ?? { base: '0x08000000', size: 0 }
  const ram = params.ram ?? { base: '0x20000000', size: 0 }
  return [
    `${load} ${rom.base} ${hex(rom.size)}  {`,
    `  ER_IROM1 ${rom.base} ${hex(rom.size)}  {`,
    '   *.o (RESET, +First)',
    '   *(InRoot$$Sections)',
    '   .ANY (+RO)',
    '  }',
    `  RW_IRAM1 ${ram.base} ${hex(ram.size)}  {`,
    '   .ANY (+RW +ZI)',
    '  }',
    '}',
    '',
  ].join('\n')
}

function groupXml(model) {
  return model.groups.map((group) => [
    '        <Group>',
    `          <GroupName>${xmlEscape(group.name)}</GroupName>`,
    '          <Files>',
    ...group.files.map((file) => [
      '            <File>',
      `              <FileName>${xmlEscape(file.split('/').pop())}</FileName>`,
      `              <FileType>${fileTypes[extname(file).toLowerCase()] ?? 5}</FileType>`,
      `              <FilePath>${xmlEscape(toMdkPath(file))}</FilePath>`,
      '            </File>',
    ].join('\n')),
    '          </Files>',
    '        </Group>',
  ].join('\n')).join('\n')
}

function projectFile(model, projectFile) {
  const name = model.request.projectName
  const device = model.target.device
  const memory = model.target.memory
  const cpu = `IRAM(0x20000000,${hex(memory.ramBytes)}) IROM(0x08000000,${hex(memory.flashBytes)}) CPUTYPE("Cortex-M0+") CLOCK(12000000) ELITTLE`
  const defines = model.defines.join(',')
  const includes = model.includes.map((path) => path.replaceAll('/', '\\')).join(';')
  const scatterName = projectFile.split('/').pop().replace(/\.uvprojx$/i, '.sct')
  const outputDirectory = toMdkPath(scatterName.replace(/\.sct$/i, '')) + '\\'
  return `<?xml version="1.0" encoding="UTF-8" standalone="no"?>
<Project>
  <SchemaVersion>2.1</SchemaVersion>
  <Header>### uVision Project, (C) Keil Software</Header>
  <Targets>
    <Target>
      <TargetName>${xmlEscape(name)}</TargetName>
      <ToolsetNumber>0x4</ToolsetNumber>
      <ToolsetName>ARM-ADS</ToolsetName>
      <pCCUsed>5060750::V5.06 update 6 (build 750)::ARMCC</pCCUsed>
      <uAC6>0</uAC6>
      <TargetOption>
        <TargetCommonOption>
          <Device>${xmlEscape(device)}</Device>
          <Vendor>Puya</Vendor>
          <Cpu>${xmlEscape(cpu)}</Cpu>
          <FlashUtilSpec></FlashUtilSpec>
          <StartupFile></StartupFile>
          <FlashDriverDll>UL2CM3(-S0 -C0 -P0 -FD20000000 -FC1000 -FN1 -FF0PY063xx_128 -FS08000000 -FL020000 -FP0($$Device:${xmlEscape(device)}$CMSIS\\Flash\\PY063xx_128.FLM))</FlashDriverDll>
          <DeviceId>0</DeviceId>
          <RegisterFile>$$Device:${xmlEscape(device)}$Drivers\\CMSIS\\Device\\PY32F0xx\\Include\\py32f0xx.h</RegisterFile>
          <MemoryEnv></MemoryEnv>
          <Cmp></Cmp>
          <Asm></Asm>
          <Linker></Linker>
          <OHString></OHString>
          <InfinionOptionDll></InfinionOptionDll>
          <SLE66CMisc></SLE66CMisc>
          <SLE66AMisc></SLE66AMisc>
          <SLE66LinkerMisc></SLE66LinkerMisc>
          <SFDFile></SFDFile>
          <bCustSvd>0</bCustSvd>
          <UseEnv>0</UseEnv>
          <BinPath></BinPath>
          <IncludePath></IncludePath>
          <LibPath></LibPath>
          <RegisterFilePath></RegisterFilePath>
          <DBRegisterFilePath></DBRegisterFilePath>
          <TargetStatus>
            <Error>0</Error>
            <ExitCodeStop>0</ExitCodeStop>
            <ButtonStop>0</ButtonStop>
            <NotGenerated>0</NotGenerated>
            <InvalidFlash>1</InvalidFlash>
          </TargetStatus>
          <OutputDirectory>${xmlEscape(outputDirectory)}</OutputDirectory>
          <OutputName>${xmlEscape(name)}</OutputName>
          <CreateExecutable>1</CreateExecutable>
          <CreateLib>0</CreateLib>
          <CreateHexFile>1</CreateHexFile>
          <DebugInformation>1</DebugInformation>
          <BrowseInformation>1</BrowseInformation>
          <ListingPath>.\\Listings\\</ListingPath>
          <HexFormatSelection>1</HexFormatSelection>
          <Merge32K>0</Merge32K>
          <CreateBatchFile>0</CreateBatchFile>
          <BeforeCompile>
            <RunUserProg1>0</RunUserProg1>
            <RunUserProg2>0</RunUserProg2>
            <UserProg1Name></UserProg1Name>
            <UserProg2Name></UserProg2Name>
            <UserProg1Dos16Mode>0</UserProg1Dos16Mode>
            <UserProg2Dos16Mode>0</UserProg2Dos16Mode>
            <nStopA1X>0</nStopA1X>
            <nStopA2X>0</nStopA2X>
          </BeforeCompile>
          <BeforeMake>
            <RunUserProg1>0</RunUserProg1>
            <RunUserProg2>0</RunUserProg2>
            <UserProg1Name></UserProg1Name>
            <UserProg2Name></UserProg2Name>
            <UserProg1Dos16Mode>0</UserProg1Dos16Mode>
            <UserProg2Dos16Mode>0</UserProg2Dos16Mode>
            <nStopB1X>0</nStopB1X>
            <nStopB2X>0</nStopB2X>
          </BeforeMake>
          <AfterMake>
            <RunUserProg1>0</RunUserProg1>
            <RunUserProg2>0</RunUserProg2>
            <UserProg1Name></UserProg1Name>
            <UserProg2Name></UserProg2Name>
            <UserProg1Dos16Mode>0</UserProg1Dos16Mode>
            <UserProg2Dos16Mode>0</UserProg2Dos16Mode>
            <nStopC1X>0</nStopC1X>
            <nStopC2X>0</nStopC2X>
          </AfterMake>
          <SelectedForBatchBuild>0</SelectedForBatchBuild>
          <SVCSIdString></SVCSIdString>
        </TargetCommonOption>
        <TargetArmAds>
          <ArmAdsMisc>
            <GenerateListings>0</GenerateListings>
            <asHll>1</asHll>
            <asAsm>1</asAsm>
            <asMacX>1</asMacX>
            <asSyms>1</asSyms>
            <asFals>1</asFals>
            <asDbgD>1</asDbgD>
            <asForm>1</asForm>
            <ldLst>0</ldLst>
            <ldmm>1</ldmm>
            <ldXref>1</ldXref>
            <BigEnd>0</BigEnd>
            <AdsALst>1</AdsALst>
            <AdsACrf>1</AdsACrf>
            <AdsANop>0</AdsANop>
            <AdsANot>0</AdsANot>
            <AdsLLst>1</AdsLLst>
            <AdsLmap>1</AdsLmap>
            <AdsLcgr>1</AdsLcgr>
            <AdsLsym>1</AdsLsym>
            <AdsLszi>1</AdsLszi>
            <AdsLtoi>1</AdsLtoi>
            <AdsLsun>1</AdsLsun>
            <AdsLven>1</AdsLven>
            <AdsLsxf>1</AdsLsxf>
            <RvctClst>0</RvctClst>
            <GenPPlst>0</GenPPlst>
            <AdsCpuType>"Cortex-M0+"</AdsCpuType>
            <RvctDeviceName></RvctDeviceName>
            <mOS>0</mOS>
            <uocRom>0</uocRom>
            <uocRam>0</uocRam>
            <hadIROM>1</hadIROM>
            <hadIRAM>1</hadIRAM>
            <hadXRAM>0</hadXRAM>
            <uocXRam>0</uocXRam>
            <RvdsVP>0</RvdsVP>
            <RvdsMve>0</RvdsMve>
            <RvdsCdeCp>0</RvdsCdeCp>
            <nBranchProt>0</nBranchProt>
            <hadIRAM2>0</hadIRAM2>
            <hadIROM2>0</hadIROM2>
            <StupSel>8</StupSel>
            <useUlib>1</useUlib>
            <EndSel>0</EndSel>
            <uLtcg>0</uLtcg>
            <nSecure>0</nSecure>
            <RoSelD>3</RoSelD>
            <RwSelD>3</RwSelD>
            <CodeSel>0</CodeSel>
            <OptFeed>0</OptFeed>
            <NoZi1>0</NoZi1>
            <NoZi2>0</NoZi2>
            <NoZi3>0</NoZi3>
            <NoZi4>0</NoZi4>
            <NoZi5>0</NoZi5>
            <Ro1Chk>0</Ro1Chk>
            <Ro2Chk>0</Ro2Chk>
            <Ro3Chk>0</Ro3Chk>
            <Ir1Chk>1</Ir1Chk>
            <Ir2Chk>0</Ir2Chk>
            <Ra1Chk>0</Ra1Chk>
            <Ra2Chk>0</Ra2Chk>
            <Ra3Chk>0</Ra3Chk>
            <Im1Chk>1</Im1Chk>
            <Im2Chk>0</Im2Chk>
            <OnChipMemories>
              <Ocm1><Type>0</Type><StartAddress>0x0</StartAddress><Size>0x0</Size></Ocm1>
              <Ocm2><Type>0</Type><StartAddress>0x0</StartAddress><Size>0x0</Size></Ocm2>
              <Ocm3><Type>0</Type><StartAddress>0x0</StartAddress><Size>0x0</Size></Ocm3>
              <Ocm4><Type>0</Type><StartAddress>0x0</StartAddress><Size>0x0</Size></Ocm4>
              <Ocm5><Type>0</Type><StartAddress>0x0</StartAddress><Size>0x0</Size></Ocm5>
              <Ocm6><Type>0</Type><StartAddress>0x0</StartAddress><Size>0x0</Size></Ocm6>
              <IRAM><Type>0</Type><StartAddress>0x20000000</StartAddress><Size>${hex(memory.ramBytes)}</Size></IRAM>
              <IROM><Type>1</Type><StartAddress>0x08000000</StartAddress><Size>${hex(memory.flashBytes)}</Size></IROM>
              <XRAM><Type>0</Type><StartAddress>0x0</StartAddress><Size>0x0</Size></XRAM>
              <OCR_RVCT1><Type>1</Type><StartAddress>0x0</StartAddress><Size>0x0</Size></OCR_RVCT1>
              <OCR_RVCT2><Type>1</Type><StartAddress>0x0</StartAddress><Size>0x0</Size></OCR_RVCT2>
              <OCR_RVCT3><Type>1</Type><StartAddress>0x0</StartAddress><Size>0x0</Size></OCR_RVCT3>
              <OCR_RVCT4><Type>1</Type><StartAddress>0x08000000</StartAddress><Size>${hex(memory.flashBytes)}</Size></OCR_RVCT4>
              <OCR_RVCT5><Type>1</Type><StartAddress>0x0</StartAddress><Size>0x0</Size></OCR_RVCT5>
              <OCR_RVCT6><Type>1</Type><StartAddress>0x0</StartAddress><Size>0x0</Size></OCR_RVCT6>
              <OCR_RVCT7><Type>1</Type><StartAddress>0x0</StartAddress><Size>0x0</Size></OCR_RVCT7>
              <OCR_RVCT8><Type>1</Type><StartAddress>0x0</StartAddress><Size>0x0</Size></OCR_RVCT8>
              <OCR_RVCT9><Type>1</Type><StartAddress>0x20000000</StartAddress><Size>${hex(memory.ramBytes)}</Size></OCR_RVCT9>
              <OCR_RVCT10><Type>1</Type><StartAddress>0x0</StartAddress><Size>0x0</Size></OCR_RVCT10>
            </OnChipMemories>
            <RvctStartVector></RvctStartVector>
          </ArmAdsMisc>
          <Cads>
            <interw>1</interw>
            <Optim>2</Optim>
            <oTime>0</oTime>
            <SplitLS>0</SplitLS>
            <OneElfS>1</OneElfS>
            <Strict>0</Strict>
            <EnumInt>0</EnumInt>
            <PlainCh>0</PlainCh>
            <Ropi>0</Ropi>
            <Rwpi>0</Rwpi>
            <wLevel>2</wLevel>
            <uThumb>0</uThumb>
            <uSurpInc>0</uSurpInc>
            <uC99>1</uC99>
            <uGnu>0</uGnu>
            <useXO>0</useXO>
            <v6Lang>0</v6Lang>
            <v6LangP>0</v6LangP>
            <vShortEn>1</vShortEn>
            <vShortWch>1</vShortWch>
            <v6Lto>0</v6Lto>
            <v6WtE>0</v6WtE>
            <v6Rtti>0</v6Rtti>
            <VariousControls>
              <MiscControls></MiscControls>
              <Define>${xmlEscape(defines)}</Define>
              <Undefine></Undefine>
              <IncludePath>${xmlEscape(includes)}</IncludePath>
            </VariousControls>
          </Cads>
          <Aads>
            <interw>1</interw>
            <Ropi>0</Ropi>
            <Rwpi>0</Rwpi>
            <thumb>0</thumb>
            <SplitLS>0</SplitLS>
            <SwStkChk>0</SwStkChk>
            <NoWarn>0</NoWarn>
            <uSurpInc>0</uSurpInc>
            <useXO>0</useXO>
            <ClangAsOpt>0</ClangAsOpt>
            <VariousControls>
              <MiscControls></MiscControls>
              <Define></Define>
              <Undefine></Undefine>
              <IncludePath></IncludePath>
            </VariousControls>
          </Aads>
          <LDads>
            <umfTarg>1</umfTarg>
            <ScatterFile>${xmlEscape(toMdkPath(scatterName))}</ScatterFile>
            <IncludeLibs></IncludeLibs>
            <IncludeLibsPath></IncludeLibsPath>
            <Misc></Misc>
            <LinkerInputFile></LinkerInputFile>
            <DisabledWarnings></DisabledWarnings>
          </LDads>
        </TargetArmAds>
      </TargetOption>
      <Groups>
${groupXml(model)}
      </Groups>
    </Target>
  </Targets>
</Project>
`
}

function optionsFile(model) {
  const name = model.request.projectName
  return `<?xml version="1.0" encoding="UTF-8" standalone="no"?>
<ProjectOpt>
  <SchemaVersion>1.1</SchemaVersion>
  <Header>### uVision Project, (C) Keil Software</Header>
  <Target>
    <TargetName>${xmlEscape(name)}</TargetName>
    <ToolsetNumber>0x4</ToolsetNumber>
    <ToolsetName>ARM-ADS</ToolsetName>
    <TargetOption>
      <TargetCommonOption>
        <Device>${xmlEscape(model.target.device)}</Device>
        <Vendor>Puya</Vendor>
        <Cpu>IRAM(0x20000000,${hex(model.target.memory.ramBytes)}) IROM(0x08000000,${hex(model.target.memory.flashBytes)}) CPUTYPE("Cortex-M0+") CLOCK(12000000) ELITTLE</Cpu>
        <TargetStatus>
          <Error>0</Error>
          <ExitCodeStop>0</ExitCodeStop>
          <ButtonStop>0</ButtonStop>
          <NotGenerated>0</NotGenerated>
          <InvalidFlash>1</InvalidFlash>
        </TargetStatus>
        <Simulator>
          <UseSimulator>0</UseSimulator>
          <LoadApplicationAtStartup>1</LoadApplicationAtStartup>
          <RunToMain>1</RunToMain>
          <RestoreBreakpoints>1</RestoreBreakpoints>
          <RestoreWatchpoints>1</RestoreWatchpoints>
          <RestoreMemoryDisplay>1</RestoreMemoryDisplay>
          <RestoreFunctions>1</RestoreFunctions>
          <RestoreToolbar>1</RestoreToolbar>
          <UpdateDetails>1</UpdateDetails>
          <UpdateRunBut>1</UpdateRunBut>
          <UpdateBreakpoints>1</UpdateBreakpoints>
          <UpdateSettings>1</UpdateSettings>
          <UpdateAnalysis>1</UpdateAnalysis>
          <UpdateTrace>1</UpdateTrace>
          <UpdateSystemView>1</UpdateSystemView>
          <UpdateEventRecorder>1</UpdateEventRecorder>
          <UpdateTraceSettings>1</UpdateTraceSettings>
          <UpdateTraceConfig>1</UpdateTraceConfig>
          <UpdateTraceData>1</UpdateTraceData>
          <UpdateTraceEvents>1</UpdateTraceEvents>
          <UpdateTraceExceptions>1</UpdateTraceExceptions>
          <UpdateTraceCounters>1</UpdateTraceCounters>
          <UpdateTraceMemory>1</UpdateTraceMemory>
          <UpdateTraceRegisters>1</UpdateTraceRegisters>
          <UpdateTraceStack>1</UpdateTraceStack>
          <UpdateTraceHeap>1</UpdateTraceHeap>
          <UpdateTraceScheduler>1</UpdateTraceScheduler>
          <UpdateTraceTasks>1</UpdateTraceTasks>
          <UpdateTraceTimers>1</UpdateTraceTimers>
          <UpdateTraceResources>1</UpdateTraceResources>
          <UpdateTraceInterrupts>1</UpdateTraceInterrupts>
          <UpdateTraceServices>1</UpdateTraceServices>
          <UpdateTraceUser>1</UpdateTraceUser>
          <UpdateTraceSystem>1</UpdateTraceSystem>
          <UpdateTraceIdle>1</UpdateTraceIdle>
          <UpdateTraceInit>1</UpdateTraceInit>
          <UpdateTraceExit>1</UpdateTraceExit>
          <UpdateTraceError>1</UpdateTraceError>
          <UpdateTraceWarning>1</UpdateTraceWarning>
          <UpdateTraceInfo>1</UpdateTraceInfo>
        </Simulator>
        <TargetDlls>
          <Driver>Segger\JL2CM3.dll</Driver>
          <Driver>BIN\UL2CM3.DLL</Driver>
          <Driver>BIN\CMSIS_AGDI.DLL</Driver>
        </TargetDlls>
        <DebugDescription>
          <Enable>1</Enable>
          <Number>0</Number>
          <Type>0</Type>
          <Full>0</Full>
        </DebugDescription>
      </TargetCommonOption>
      <TargetDriverDllRegistry/>
      <TargetArmAds/>
    </TargetOption>
  </Target>
</ProjectOpt>
`
}

function renderNativeTemplate(model, file, template) {
  const values = { project: xmlEscape(model.request.projectName) }
  if (file.role === 'ide-project') {
    const linker = model.files.find((entry) => entry.role === 'linker')
    Object.assign(values, {
      device: xmlEscape(model.target.device),
      flashsize: hex(model.target.memory.flashBytes),
      ramsize: hex(model.target.memory.ramBytes),
      defines: xmlEscape(model.defines.join(',')),
      includes: xmlEscape(model.includes.map((path) => path.replaceAll('/', '\\')).join(';')),
      scatter: xmlEscape(toMdkPath(relativeFrom(model.ide.referenceBase, linker.target))),
      groups: groupXml(model),
    })
  }
  for (const name of Object.keys(values)) {
    if (!template.includes(`{{${name}}}`)) {
      fail('invalid_input', `missing {{${name}}} in ${file.source.path}`, { field: 'files' })
    }
  }
  return template.replace(/\{\{([^{}]*)\}\}/g, (token, name) => {
    if (!Object.hasOwn(values, name)) fail('invalid_input', `unexpected ${token} in ${file.source.path}`, { field: 'files' })
    return values[name]
  })
}

function createMdkFiles(model, readTemplate) {
  const output = new Map()
  for (const file of model.files) {
    if (file.generator === 'mdk-scatter') output.set(file.target, scatter(model, file))
    if (file.generator === 'ide:MDK-ARM') {
      const content = file.source === undefined
        ? (file.role === 'ide-options' ? optionsFile(model) : projectFile(model, file.target))
        : renderNativeTemplate(model, file, readTemplate(file))
      output.set(file.target, content)
    }
  }
  return output
}

exports.createMdkFiles = createMdkFiles;
})
__modules.set(11, (exports, __require) => {
const { posix } = __nodeRequire('node:path');

const rel = (base, target) => {
  if (base === '.') return target
  return posix.relative(base, target)
}

const objectName = (target) => target
  .replace(/^\.\.\//u, '')
  .replaceAll('/', '_')
  .replaceAll('\\', '_')
  .replace(/\.(?:c|s)$/iu, '.o')

const list = (items) => items.map((item) => `  ${item}`).join(' \\\n')

function makefileContent(model, base = '.') {
  const sources = model.files
    .filter((file) => file.kind === 'file' && file.includeInProject && /\.c$/iu.test(file.target))
    .map((file) => rel(base, file.target))
  const assembly = model.files
    .filter((file) => file.kind === 'file' && file.includeInProject && /\.s$/iu.test(file.target))
    .map((file) => rel(base, file.target))
  const startup = model.files.find((file) => file.role === 'startup')
  const linker = model.files.find((file) => file.role === 'linker')
  const objects = [...sources, ...assembly].map((source) => `build/${objectName(source)}`)
  const includes = model.includes.map((path) => `-I${path}`).join(' ')
  const defines = model.defines.map((define) => `-D${define}`).join(' ')
  const target = model.request.projectName
  const ldscript = linker === undefined ? '' : rel(base, linker.target)
  const rules = [
    ...sources.map((source) => [
      `build/${objectName(source)}: ${source}`,
      '\t@mkdir -p $(dir $@)',
      '\t$(CC) $(CFLAGS) -c $< -o $@',
    ].join('\n')),
    ...assembly.map((source) => [
      `build/${objectName(source)}: ${source}`,
      '\t@mkdir -p $(dir $@)',
      '\t$(AS) $(ASFLAGS) -c $< -o $@',
    ].join('\n')),
  ].join('\n\n')
  return `TARGET = ${target}
BUILD_DIR = build
C_SOURCES = \\
${list(sources)}
ASM_SOURCES = \\
${list(assembly)}
OBJECTS = ${objects.join(' ')}

CC = arm-none-eabi-gcc
AS = arm-none-eabi-gcc
MCU = -mcpu=cortex-m0plus -mthumb
C_DEFS = ${defines}
C_INCLUDES = ${includes}
CFLAGS = $(MCU) $(C_DEFS) $(C_INCLUDES) -Wall -Wextra -std=c11 -g -O0
ASFLAGS = $(MCU) -x assembler-with-cpp -g
LDSCRIPT = ${ldscript}
LDFLAGS = $(MCU) -T$(LDSCRIPT) --specs=nosys.specs -Wl,--gc-sections -Wl,-Map=$(BUILD_DIR)/$(TARGET).map

# On case-insensitive filesystems the built-in .S-to-.s rule can overwrite startup sources.
.SUFFIXES:
.PHONY: all clean

all: $(BUILD_DIR)/$(TARGET).elf

$(BUILD_DIR)/$(TARGET).elf: $(OBJECTS) $(LDSCRIPT)
	$(CC) $(OBJECTS) $(LDFLAGS) -o $@

${rules}

clean:
	rm -rf $(BUILD_DIR)
`
}

function createMakefileFiles(model) {
  return new Map([[model.ide.projectFile, makefileContent(model, '.')]])
}

exports.makefileContent = makefileContent;
exports.createMakefileFiles = createMakefileFiles;
})
__modules.set(12, (exports, __require) => {
const list = (items, indent = '  ') => items.map((item) => `${indent}${item}`).join('\n')

function cmakeContent(model) {
  const sources = model.files
    .filter((file) => file.kind === 'file' && file.includeInProject && /\.(?:c|s)$/iu.test(file.target))
    .map((file) => file.target)
  const linker = model.files.find((file) => file.role === 'linker')
  const defines = model.defines.map((define) => `    ${define}`).join('\n')
  const includes = model.includes.map((path) => `    ${path}`).join('\n')
  const linkerScript = linker === undefined ? '' : `    -T\${CMAKE_SOURCE_DIR}/${linker.target}`
  return `cmake_minimum_required(VERSION 3.20)
project(${model.request.projectName} C ASM)

set(CMAKE_C_STANDARD 11)
set(CMAKE_C_STANDARD_REQUIRED ON)
set(CMAKE_EXECUTABLE_SUFFIX ".elf")

add_executable(\${PROJECT_NAME}
${list(sources, '  ')}
)

target_include_directories(\${PROJECT_NAME} PRIVATE
${includes}
)

target_compile_definitions(\${PROJECT_NAME} PRIVATE
${defines}
)

target_compile_options(\${PROJECT_NAME} PRIVATE
    -mcpu=cortex-m0plus
    -mthumb
    -Wall
    -Wextra
    -g
    -O0
)

target_link_options(\${PROJECT_NAME} PRIVATE
    -mcpu=cortex-m0plus
    -mthumb
    --specs=nosys.specs
    -Wl,--gc-sections
${linkerScript}
)
`
}

function cmakePresets(model) {
  return `${JSON.stringify({
    version: 6,
    configurePresets: [{
      name: 'default',
      displayName: `${model.request.projectName} default`,
      generator: 'Ninja',
      binaryDir: '${sourceDir}/build',
      cacheVariables: {
        CMAKE_TOOLCHAIN_FILE: '${sourceDir}/cmake/arm-none-eabi.cmake',
      },
    }],
    buildPresets: [{ name: 'default', configurePreset: 'default' }],
  }, null, 2)}\n`
}

function cmakeToolchain() {
  return `set(CMAKE_SYSTEM_NAME Generic)
set(CMAKE_SYSTEM_PROCESSOR arm)
set(CMAKE_C_COMPILER arm-none-eabi-gcc)
set(CMAKE_ASM_COMPILER arm-none-eabi-gcc)
set(CMAKE_TRY_COMPILE_TARGET_TYPE STATIC_LIBRARY)
`
}

function createCmakeFiles(model) {
  return new Map([
    [model.ide.projectFile, cmakeContent(model)],
    [model.ide.projectOptions, cmakePresets(model)],
    ['cmake/arm-none-eabi.cmake', cmakeToolchain()],
  ])
}

exports.cmakeContent = cmakeContent;
exports.cmakePresets = cmakePresets;
exports.cmakeToolchain = cmakeToolchain;
exports.createCmakeFiles = createCmakeFiles;
})
__modules.set(13, (exports, __require) => {
const { makefileContent } = __require(11);

const groupFolder = (group) => ({
  name: group.name,
  files: group.files.map((path) => ({ path })),
  folders: [],
})

function eideProject(model) {
  const linker = model.files.find((file) => file.role === 'linker')
  return `${JSON.stringify({
    name: model.request.projectName,
    type: 'ARM',
    dependenceList: [],
    srcDirs: [],
    virtualFolder: {
      name: '<virtual_root>',
      files: [],
      folders: model.groups.map(groupFolder),
    },
    outDir: '.',
    deviceName: model.target.device,
    targets: {
      [model.request.projectName]: {
        excludeList: [],
        toolchain: 'GCC',
        compileConfig: {
          cpuType: 'Cortex-M0+',
          floatingPointHardware: 'none',
          scatterFilePath: linker === undefined ? '' : linker.target.split('/').pop(),
          useCustomScatterFile: true,
          options: 'null',
        },
        custom_dep: {
          name: 'default',
          incList: model.includes,
          libList: [],
          defineList: model.defines,
        },
      },
    },
    version: '3.5',
  }, null, 2)}\n`
}

function eideWorkspace(model) {
  return `${JSON.stringify({
    folders: [{ path: '.' }],
    settings: {
      'files.associations': { '*.s': 'asm' },
      'cmake.configureOnOpen': false,
    },
  }, null, 2)}\n`
}

function createEideFiles(model) {
  return new Map([
    [model.ide.projectFile, eideWorkspace(model)],
    [model.ide.projectOptions, eideProject(model)],
    ['EIDE/Makefile', makefileContent(model, 'EIDE')],
  ])
}

exports.eideProject = eideProject;
exports.eideWorkspace = eideWorkspace;
exports.createEideFiles = createEideFiles;
})
__modules.set(14, (exports, __require) => {
const xmlEscape = (value) => String(value)
  .replaceAll('&', '&amp;')
  .replaceAll('<', '&lt;')
  .replaceAll('>', '&gt;')
  .replaceAll('"', '&quot;')
  .replaceAll("'", '&apos;')

const toIarPath = (value) => `$PROJ_DIR$\\${String(value).replaceAll('/', '\\')}`

function iarProject(model) {
  const groups = model.groups.map((group) => [
    '  <group>',
    `    <name>${xmlEscape(group.name)}</name>`,
    ...group.files.map((file) => [
      '    <file>',
      `      <name>${xmlEscape(toIarPath(file))}</name>`,
      '    </file>',
    ].join('\n')),
    '  </group>',
  ].join('\n')).join('\n')
  const linker = model.files.find((file) => file.role === 'linker')
  const options = [
    '<option><name>OGChipSelectEditMenu</name><state>PY32F072ExB</state></option>',
    ...model.defines.map((define) => `<option><name>CCDefines</name><state>${xmlEscape(define)}</state></option>`),
    ...model.includes.map((path) => `<option><name>CCIncludePath2</name><state>${xmlEscape(toIarPath(path))}</state></option>`),
    ...(linker === undefined ? [] : [`<option><name>IlinkIcfFile</name><state>${xmlEscape(toIarPath(linker.target))}</state></option>`]),
  ].join('\n    ')
  return `<?xml version="1.0" encoding="UTF-8"?>
<project>
  <fileVersion>3</fileVersion>
  <configuration>
    <name>Debug</name>
    <toolchain>ARM</toolchain>
    <settings>
      <name>General</name>
      <state>${xmlEscape(model.request.projectName)}</state>
    </settings>
    <settings>
      <name>ICCARM</name>
      <state></state>
    </settings>
    <settings>
      <name>ILINK</name>
      <state></state>
    </settings>
    ${options}
  </configuration>
${groups}
</project>
`
}

function iarWorkspace(model) {
  return `<?xml version="1.0" encoding="UTF-8"?>
<workspace>
  <project>
    <path>$WS_DIR$\\${xmlEscape(model.request.projectName)}.ewp</path>
  </project>
</workspace>
`
}

function createIarFiles(model) {
  return new Map([
    [model.ide.projectFile, iarProject(model)],
    [model.ide.projectOptions, iarWorkspace(model)],
  ])
}

exports.iarProject = iarProject;
exports.iarWorkspace = iarWorkspace;
exports.createIarFiles = createIarFiles;
})
__modules.set(15, (exports, __require) => {
const { existsSync, readdirSync, statSync } = __nodeRequire('node:fs');
const { basename, join } = __nodeRequire('node:path');
const { validateProfile } = __require(6);
const { fail } = __require(1);
const { isRecord, readJsonFile } = __require(8);
const { resolveWithin } = __require(4);

function profileDirectory(dataRoot) {
  const directory = resolveWithin(dataRoot, 'project/profiles', 'project/profiles')
  if (!existsSync(directory) || !statSync(directory).isDirectory()) {
    fail('invalid_input', `profile directory is missing: ${directory}`, { field: 'dataRoot' })
  }
  return directory
}

function loadProfileFile(file) {
  const raw = readJsonFile(file, file)
  return validateProfile(raw)
}

function selectProfileFile({ dataRoot, series, part }) {
  const directory = profileDirectory(dataRoot)
  if (series !== undefined) {
    const file = join(directory, `${series}.json`)
    if (!existsSync(file)) fail('not_covered', `profile not found for series ${series}`, { field: 'series' })
    return file
  }
  const candidates = readdirSync(directory)
    .filter((name) => name.endsWith('.json'))
    .map((name) => join(directory, name))
    .filter((file) => {
      const raw = readJsonFile(file, file)
      return isRecord(raw) && isRecord(raw.parts) && Object.hasOwn(raw.parts, part)
    })
  if (candidates.length === 0) fail('not_covered', `no profile contains part ${part}`, { field: 'part' })
  if (candidates.length > 1) {
    fail('invalid_input', `multiple profiles contain part ${part}; pass series`, { field: 'part' })
  }
  return candidates[0]
}

function loadProfile({ dataRoot, series, part, packageName }) {
  const file = selectProfileFile({ dataRoot, series, part })
  const profile = loadProfileFile(file)
  if (series !== undefined && profile.series !== series) {
    fail('invalid_input', `profile series ${profile.series} does not match ${series}`, { field: 'series' })
  }
  const selected = profile.parts[part]
  if (selected === undefined) {
    fail('not_covered', `part ${part} is not covered by profile ${basename(file)}`, { field: 'part' })
  }
  if (selected.package !== packageName) {
    fail('package_mismatch', `part ${part} uses package ${selected.package}, not ${packageName}`, { field: 'package' })
  }
  const templatesRoot = resolveWithin(dataRoot, profile.skeleton.templates, 'skeleton.templates')
  if (!existsSync(templatesRoot) || !statSync(templatesRoot).isDirectory()) {
    fail('missing_template', `template directory is missing: ${profile.skeleton.templates}`, { field: 'skeleton.templates' })
  }
  return { file, profile, templatesRoot }
}

exports.loadProfile = loadProfile;
})
__modules.set(16, (exports, __require) => {
const { existsSync, readFileSync, realpathSync, statSync } = __nodeRequire('node:fs');
const { basename, join } = __nodeRequire('node:path');
const { fail } = __require(1);
const { resolveWithin } = __require(4);

const VERSION_PATTERN = /(\d+\.\d+\.\d+)/u

function normalizeVersion(value) {
  if (typeof value !== 'string') return undefined
  return VERSION_PATTERN.exec(value)?.[1]
}

function versionFromFiles(root) {
  for (const name of ['version.txt', 'VERSION', 'Version.txt', 'Release_Notes.txt', 'README.md']) {
    const file = join(root, name)
    if (!existsSync(file) || !statSync(file).isFile()) continue
    const match = /(?:version|release)\s*[:=]?\s*[vV]?(\d+\.\d+\.\d+)/iu.exec(readFileSync(file, 'utf8'))
    if (match) return match[1]
    const fallback = VERSION_PATTERN.exec(readFileSync(file, 'utf8'))
    if (fallback) return fallback[1]
  }
  return undefined
}

function detectSdkVersion(root) {
  return normalizeVersion(basename(root)) ?? versionFromFiles(root)
}

function sdkPaths(profile) {
  const paths = []
  const add = (relative, kind) => {
    if (relative !== undefined) paths.push({ relative, kind })
  }
  add(profile.sdk?.drivers, 'directory')
  add(profile.sdk?.system, 'file')
  for (const library of Object.values(profile.libraries ?? {})) {
    for (const tree of library.copyTrees ?? []) add(tree.source, 'directory')
    for (const source of library.sources ?? []) add(source, 'file')
  }
  for (const part of Object.values(profile.parts ?? {})) {
    for (const startup of Object.values(part.startup ?? {})) add(startup.source, 'file')
    for (const linker of Object.values(part.linker ?? {})) {
      if (linker.kind === 'sdk') add(linker.source, 'file')
    }
  }
  return paths
}

function preflightSdk({ sdkRoot, sdkVersion, profile }) {
  let root
  try {
    root = realpathSync.native(sdkRoot)
  } catch (error) {
    fail('invalid_input', `sdkRoot is not readable: ${error instanceof Error ? error.message : String(error)}`, { field: 'sdkRoot' })
  }
  if (!statSync(root).isDirectory()) fail('invalid_input', 'sdkRoot must be a directory', { field: 'sdkRoot' })

  const detected = detectSdkVersion(root)
  if (detected === undefined) {
    fail('sdk_mismatch', 'SDK version evidence is missing; expected a version directory name or version file', { field: 'sdkRoot' })
  }
  const requested = normalizeVersion(sdkVersion)
  if (requested === undefined || requested !== detected) {
    fail('sdk_mismatch', `requested SDK version ${sdkVersion} does not match detected ${detected}`, { field: 'sdkVersion' })
  }
  if (profile.sdk.version !== detected) {
    fail('sdk_mismatch', `profile SDK version ${profile.sdk.version} does not match detected ${detected}`, { field: 'sdk.version' })
  }

  const drivers = resolveWithin(root, profile.sdk.drivers, 'sdk.drivers')
  if (!existsSync(drivers) || !statSync(drivers).isDirectory()) {
    fail('sdk_mismatch', `SDK Drivers directory is missing: ${profile.sdk.drivers}`, { field: 'sdkRoot' })
  }
  for (const item of sdkPaths(profile)) {
    const target = resolveWithin(root, item.relative, `sdk.${item.relative}`)
    if (!existsSync(target)) fail('sdk_mismatch', `SDK path is missing: ${item.relative}`, { field: 'sdkRoot' })
    if (item.kind === 'directory' && !statSync(target).isDirectory()) {
      fail('sdk_mismatch', `SDK path must be a directory: ${item.relative}`, { field: 'sdkRoot' })
    }
    if (item.kind === 'file' && !statSync(target).isFile()) {
      fail('sdk_mismatch', `SDK path must be a file: ${item.relative}`, { field: 'sdkRoot' })
    }
  }
  return { root, version: detected, drivers, warnings: [] }
}



exports.preflightSdk = preflightSdk;
exports.detectSdkVersion = detectSdkVersion;
exports.normalizeVersion = normalizeVersion;
})
__modules.set(17, (exports, __require) => {
const { createHash } = __nodeRequire('node:crypto');
const { readFileSync, readdirSync, readlinkSync } = __nodeRequire('node:fs');
const { join, relative, sep } = __nodeRequire('node:path');

function sha256Bytes(bytes) {
  return `sha256:${createHash('sha256').update(bytes).digest('hex')}`
}

function sha256Text(text) {
  return sha256Bytes(Buffer.from(text, 'utf8'))
}

function sha256File(file) {
  return sha256Bytes(readFileSync(file))
}

function sha256Tree(root) {
  const hash = createHash('sha256')
  const visit = (directory) => {
    const entries = readdirSync(directory, { withFileTypes: true })
      .sort((left, right) => left.name.localeCompare(right.name))
    for (const entry of entries) {
      const full = join(directory, entry.name)
      const rel = relative(root, full).split(sep).join('/')
      if (entry.isSymbolicLink()) {
        hash.update(`L\0${rel}\0${readlinkSync(full)}\0`)
      } else if (entry.isDirectory()) {
        hash.update(`D\0${rel}\0`)
        visit(full)
      } else if (entry.isFile()) {
        const bytes = readFileSync(full)
        hash.update(`F\0${rel}\0${bytes.length}\0`)
        hash.update(bytes)
      }
    }
  }
  visit(root)
  return `sha256:${hash.digest('hex')}`
}

exports.sha256Bytes = sha256Bytes;
exports.sha256Text = sha256Text;
exports.sha256File = sha256File;
exports.sha256Tree = sha256Tree;
})
__modules.set(18, (exports, __require) => {
const { extname } = __nodeRequire('node:path');

const patterns = {
  '.s': {
    stackSize: /^([ \t]*Stack_Size[ \t]+EQU[ \t]+)(0x[\da-f]+)\b/imu,
    heapSize: /^([ \t]*Heap_Size[ \t]+EQU[ \t]+)(0x[\da-f]+)\b/imu,
  },
  '.ld': {
    stackSize: /^([ \t]*_Min_Stack_Size[ \t]*=[ \t]*)(0x[\da-f]+)(?=[ \t]*;)/imu,
    heapSize: /^([ \t]*_Min_Heap_Size[ \t]*=[ \t]*)(0x[\da-f]+)(?=[ \t]*;)/imu,
  },
  '.icf': {
    stackSize: /^([ \t]*define[ \t]+symbol[ \t]+__ICFEDIT_size_cstack__[ \t]*=[ \t]*)(0x[\da-f]+)(?=[ \t]*;)/imu,
    heapSize: /^([ \t]*define[ \t]+symbol[ \t]+__ICFEDIT_size_heap__[ \t]*=[ \t]*)(0x[\da-f]+)(?=[ \t]*;)/imu,
  },
}

const hexSize = (value) => `0x${value.toString(16).toUpperCase().padStart(8, '0')}`

function patchMemorySizes(file, content) {
  const fields = patterns[extname(file.target).toLowerCase()]
  if (fields === undefined) return content
  return Object.entries(fields).reduce((text, [name, pattern]) =>
    text.replace(pattern, (_match, prefix) => `${prefix}${hexSize(file.patch[name])}`), content)
}

function matchesMemorySizes(file, content) {
  const fields = patterns[extname(file.target).toLowerCase()]
  return fields !== undefined && Object.entries(fields).every(([name, pattern]) =>
    Number.parseInt(pattern.exec(content)?.[2], 16) === file.patch[name])
}

exports.patchMemorySizes = patchMemorySizes;
exports.matchesMemorySizes = matchesMemorySizes;
})
__modules.set(19, (exports, __require) => {
const { importProject } = __require(20);
const { fail } = __require(1);

function importConfig({ request }) {
  if (request === null || typeof request !== 'object' || typeof request['projectRoot'] !== 'string') {
    fail('invalid_input', 'projectRoot must be provided', { field: 'projectRoot' })
  }
  try {
    const result = importProject({
      projectRoot: request['projectRoot'],
      configurator: request['configurator'],
      packageName: request['package'],
      library: request['library'],
      knowledgePack: request['knowledgePack'],
      clock: request['clock'],
      onTargetChange: request['onTargetChange'],
      expectedSha256: request['expectedSha256'],
      expectedConfiguratorSha256: request['expectedConfiguratorSha256'],
      outFile: request['outFile'],
      write: request['write'] === true,
    })
    return {
      status: 'ok',
      command: 'import',
      contractVersion: 'project-generate/1',
      projectRoot: result.projectRoot,
      configuratorFile: result.configuratorFile,
      configuratorSha256: result.configuratorSha256,
      existingSha256: result.existingSha256,
      outFile: result.outFile,
      wrote: result.wrote,
      targetChanged: result.targetChanged,
      dropped: result.dropped,
      warnings: result.warnings,
      projectDescriptor: result.descriptor,
      merged: result.merged,
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    if (message.includes('no .mcustudio file')) fail('no_configurator', message, { field: 'projectRoot' })
    fail('invalid_input', message)
  }
}

exports.importConfig = importConfig;
})
__modules.set(20, (exports, __require) => {
/**
 * Import an existing configurator project (`<project>.mcustudio`) into the
 * stable MCU Studio project descriptor (`mcustudio.json`).
 *
 * The configurator file remains the source of truth for pins, peripheral
 * parameters and raw clock selections. This tool only writes the stable
 * identity/toolchain/SDK/generator summary and preserves everything else in
 * an existing mcustudio.json.
 */
const { createHash, randomUUID } = __nodeRequire('node:crypto');
const { existsSync, linkSync, mkdirSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } = __nodeRequire('node:fs');
const { dirname, join, resolve } = __nodeRequire('node:path');

const TOOLCHAINS = new Map([
  ['MDK-ARM', 'MDK-ARM'],
  ['IAR', 'IAR'],
  ['EIDE', 'EIDE'],
  ['GCC', 'Makefile'],
  ['Makefile', 'Makefile'],
  ['CMake', 'CMake'],
])
const LIBRARIES = new Set(['HAL', 'LL'])
const LIBRARY_COPY = new Set(['need', 'all'])
const REQUIRED_CONFIGURATOR_FIELDS = [
  'name', 'platform', 'vendor', 'series', 'chip', 'firmversion', 'frameWork',
  'minstack', 'minheap', 'ramSize', 'flashSize', 'library_copy', 'appVersion',
  'templateVersion',
]

const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value)
const sha256Bytes = bytes => `sha256:${createHash('sha256').update(bytes).digest('hex')}`
const text = (value, field) => {
  if (typeof value !== 'string' || value.trim() === '') throw new Error(`${field} must be a non-empty string`)
  return value.trim()
}

function parseHexBytes(value, field) {
  if (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0) return value
  if (typeof value !== 'string') throw new Error(`${field} must be a byte size`)
  const source = value.trim()
  const parsed = /^0x[0-9a-f]+$/i.test(source)
    ? Number.parseInt(source.slice(2), 16)
    : /^[0-9]+$/.test(source) ? Number.parseInt(source, 10) : Number.NaN
  if (!Number.isSafeInteger(parsed) || parsed < 0) throw new Error(`${field} must be a byte size`)
  return parsed
}

function findConfigurator(projectRoot, explicit) {
  if (explicit !== undefined) {
    const file = resolve(projectRoot, explicit)
    if (!existsSync(file) || !statSync(file).isFile()) throw new Error(`configurator not found: ${file}`)
    return file
  }
  const found = readdirSync(projectRoot)
    .filter(name => name.toLowerCase().endsWith('.mcustudio'))
    .map(name => join(projectRoot, name))
    .filter(file => statSync(file).isFile())
  if (found.length === 0) throw new Error(`no .mcustudio file in ${projectRoot}`)
  if (found.length > 1) throw new Error(`multiple .mcustudio files in ${projectRoot}; pass --configurator`)
  return found[0]
}

function readConfigurator(file) {
  const bytes = readFileSync(file)
  let value
  try {
    value = JSON.parse(bytes.toString('utf8'))
  } catch (error) {
    throw new Error(`configurator is not valid JSON: ${error instanceof Error ? error.message : String(error)}`)
  }
  if (!isRecord(value)) throw new Error('configurator top level must be an object')
  for (const field of REQUIRED_CONFIGURATOR_FIELDS) {
    if (value[field] === undefined || value[field] === null || value[field] === '') {
      throw new Error(`configurator.${field} is required`)
    }
  }
  const platform = text(value['platform'], 'configurator.platform')
  const toolchain = TOOLCHAINS.get(platform)
  if (toolchain === undefined) throw new Error(`unsupported configurator.platform: ${platform}`)
  const libraryCopy = text(value['library_copy'], 'configurator.library_copy')
  if (!LIBRARY_COPY.has(libraryCopy)) throw new Error(`unsupported configurator.library_copy: ${libraryCopy}`)
  return {
    value,
    file,
    sha256: `sha256:${createHash('sha256').update(bytes).digest('hex')}`,
    toolchain,
  }
}

function generatedAt(value) {
  const timestamp = value?.['createTime']
  if (typeof timestamp === 'number' && Number.isFinite(timestamp) && timestamp > 0) {
    const date = new Date(timestamp)
    if (!Number.isNaN(date.getTime())) return date.toISOString()
  }
  return new Date().toISOString()
}

function buildDescriptor({ configurator, packageName, library, clock, knowledgeTargets, knowledgeSkills }) {
  const value = configurator.value
  if (typeof packageName !== 'string' || packageName.trim() === '') throw new Error('packageName is required')
  if (!LIBRARIES.has(library)) throw new Error('library must be HAL or LL')
  const hardware = {
    part: text(value['chip'], 'configurator.chip'),
    packageName: packageName.trim(),
  }
  const descriptor = {
    schemaVersion: 1,
    hardware,
    project: {
      name: text(value['name'], 'configurator.name'),
      vendor: text(value['vendor'], 'configurator.vendor'),
      series: text(value['series'] ?? value['serial'], 'configurator.series'),
      chip: text(value['chip'], 'configurator.chip'),
      framework: text(value['frameWork'], 'configurator.frameWork'),
      memory: {
        flashBytes: parseHexBytes(value['flashSize'], 'configurator.flashSize'),
        ramBytes: parseHexBytes(value['ramSize'], 'configurator.ramSize'),
      },
      stack: {
        minBytes: parseHexBytes(value['minstack'], 'configurator.minstack'),
        heapBytes: parseHexBytes(value['minheap'], 'configurator.minheap'),
      },
      library,
      libraryCopy: text(value['library_copy'], 'configurator.library_copy'),
      toolchain: configurator.toolchain,
      sdk: { version: text(value['firmversion'], 'configurator.firmversion') },
      origin: 'configurator',
      generator: {
        appVersion: text(value['appVersion'], 'configurator.appVersion'),
        ...(typeof value['gitHash'] === 'string' && value['gitHash'] !== '' ? { gitHash: value['gitHash'] } : {}),
        templateVersion: Number.isSafeInteger(value['templateVersion'])
          ? value['templateVersion']
          : Number.parseInt(String(value['templateVersion']), 10),
        configuratorFile: configurator.file.split(/[\\/]/).pop(),
        configuratorSha256: configurator.sha256,
        generatedAt: generatedAt(value),
      },
    },
    ...(clock === undefined ? {} : { clock: tagClock(clock, hardware) }),
    ...(knowledgeTargets === undefined ? {} : { knowledgeTargets }),
    ...(knowledgeSkills === undefined ? {} : { knowledgeSkills }),
  }
  return descriptor
}

const TARGET_BOUND_TOP_LEVEL = ['clock', 'knowledgeTargets', 'knowledgeSkills']
const TARGET_BOUND_PROJECT = ['peripherals']
const TARGET_CHANGE_MODES = new Set(['reject', 'replace'])

function targetKey(value) {
  if (!isRecord(value) || typeof value['part'] !== 'string' || typeof value['packageName'] !== 'string') return undefined
  return `${value['part']}\u0000${value['packageName']}`
}

function sameTarget(left, right) {
  const a = targetKey(left)
  return a !== undefined && a === targetKey(right)
}

function deepMerge(base, patch) {
  if (!isRecord(base) || !isRecord(patch)) return patch
  const merged = { ...base }
  for (const [key, value] of Object.entries(patch)) {
    merged[key] = isRecord(value) && isRecord(base[key]) ? deepMerge(base[key], value) : value
  }
  return merged
}

function tagClock(clock, hardware) {
  if (!isRecord(clock)) throw new Error('clock must be an object')
  if (!isRecord(hardware) || typeof hardware['part'] !== 'string' || typeof hardware['packageName'] !== 'string') {
    throw new Error('hardware is required to tag clock')
  }
  const part = clock['part'] ?? hardware['part']
  const packageName = clock['packageName'] ?? hardware['packageName']
  if (part !== hardware['part'] || packageName !== hardware['packageName']) {
    throw new Error('clock target does not match hardware')
  }
  return { ...clock, part, packageName }
}

function keepExistingClock(clock, hardware) {
  if (clock === undefined) return undefined
  if (!isRecord(clock)) return undefined
  if (clock['part'] !== undefined && clock['part'] !== hardware?.['part']) return undefined
  if (clock['packageName'] !== undefined && clock['packageName'] !== hardware?.['packageName']) return undefined
  if (clock['part'] === undefined && clock['packageName'] === undefined && hardware !== undefined) {
    return tagClock(clock, hardware)
  }
  return clock
}

function mergeDescriptor(existing, descriptor, options = {}) {
  const base = isRecord(existing) ? existing : {}
  const schemaVersion = base['schemaVersion']
  if (schemaVersion !== undefined && schemaVersion !== 1) {
    throw new Error(`unsupported mcustudio.json schemaVersion: ${String(schemaVersion)}`)
  }
  if (!isRecord(descriptor) || !isRecord(descriptor['hardware']) || !isRecord(descriptor['project'])) {
    throw new Error('descriptor must contain hardware and project objects')
  }
  const onTargetChange = options.onTargetChange ?? 'reject'
  if (!TARGET_CHANGE_MODES.has(onTargetChange)) {
    throw new Error('onTargetChange must be reject or replace')
  }
  const hasExistingTarget = targetKey(base['hardware']) !== undefined
  const targetChanged = hasExistingTarget && !sameTarget(base['hardware'], descriptor['hardware'])
  if (targetChanged && onTargetChange !== 'replace') {
    throw new Error(`target_conflict: ${targetKey(base['hardware']).replace('\u0000', '/')} -> ${targetKey(descriptor['hardware']).replace('\u0000', '/')}; pass --on-target-change replace`)
  }
  const project = targetChanged
    ? { ...descriptor['project'] }
    : deepMerge(isRecord(base['project']) ? base['project'] : {}, descriptor['project'])
  if (targetChanged) {
    for (const field of TARGET_BOUND_PROJECT) delete project[field]
    if (descriptor['project'][TARGET_BOUND_PROJECT[0]] !== undefined) {
      project[TARGET_BOUND_PROJECT[0]] = descriptor['project'][TARGET_BOUND_PROJECT[0]]
    }
  }
  const clock = descriptor['clock'] === undefined
    ? (targetChanged ? undefined : keepExistingClock(base['clock'], base['hardware']))
    : tagClock(descriptor['clock'], descriptor['hardware'])
  const knowledgeTargets = descriptor['knowledgeTargets'] === undefined
    ? (targetChanged ? undefined : base['knowledgeTargets'])
    : descriptor['knowledgeTargets']
  const knowledgeSkills = descriptor['knowledgeSkills'] === undefined
    ? (targetChanged ? undefined : base['knowledgeSkills'])
    : descriptor['knowledgeSkills']
  const baseRest = { ...base }
  if (targetChanged) {
    delete baseRest['clock']
    delete baseRest['knowledgeTargets']
    delete baseRest['knowledgeSkills']
  }
  return {
    ...baseRest,
    schemaVersion: 1,
    hardware: descriptor['hardware'],
    project,
    ...(clock === undefined ? {} : { clock }),
    ...(knowledgeTargets === undefined ? {} : { knowledgeTargets }),
    ...(knowledgeSkills === undefined ? {} : { knowledgeSkills }),
  }
}

function readExisting(projectRoot, outFile) {
  const file = resolve(projectRoot, outFile)
  if (!existsSync(file)) return undefined
  const bytes = readFileSync(file)
  let value
  try {
    value = JSON.parse(bytes.toString('utf8'))
  } catch (error) {
    throw new Error(`existing mcustudio.json is not valid JSON: ${error instanceof Error ? error.message : String(error)}`)
  }
  if (!isRecord(value)) throw new Error('existing mcustudio.json top level must be an object')
  return { file, value, sha256: sha256Bytes(bytes) }
}

function previousPackage(existing) {
  const value = existing?.value
  const hardware = isRecord(value?.['hardware']) ? value['hardware'] : undefined
  return typeof hardware?.['packageName'] === 'string' && hardware['packageName'] !== ''
    ? hardware['packageName']
    : undefined
}

function previousLibrary(existing) {
  const value = existing?.value
  const project = isRecord(value?.['project']) ? value['project'] : undefined
  return typeof project?.['library'] === 'string' && LIBRARIES.has(project['library'])
    ? project['library']
    : undefined
}

function packageFromKnowledgePack(packRoot, part) {
  if (typeof packRoot !== 'string' || packRoot === '') return undefined
  const file = join(resolve(packRoot), 'data', 'devices', part, 'info.json')
  if (!existsSync(file)) return undefined
  const info = JSON.parse(readFileSync(file, 'utf8'))
  return typeof info?.['package'] === 'string' && info['package'] !== '' ? info['package'] : undefined
}

function importProject(options) {
  const projectRoot = realpathSync.native(resolve(options.projectRoot))
  if (!statSync(projectRoot).isDirectory()) throw new Error(`project root is not a directory: ${projectRoot}`)
  const configuratorFile = findConfigurator(projectRoot, options.configurator)
  const configurator = readConfigurator(configuratorFile)
  if (options.expectedConfiguratorSha256 !== undefined && configurator.sha256 !== options.expectedConfiguratorSha256) {
    throw new Error('stale_preview: configurator changed since preview; read it again')
  }
  const existing = readExisting(projectRoot, options.outFile ?? 'mcustudio.json')
  if (options.expectedSha256 !== undefined) {
    if (options.expectedSha256 === null) {
      if (existing !== undefined) throw new Error('stale_preview: mcustudio.json appeared since preview; read it again')
    } else if (existing === undefined || existing.sha256 !== options.expectedSha256) {
      throw new Error('stale_preview: mcustudio.json changed since preview; read it again')
    }
  }
  const packageName = options.packageName ?? previousPackage(existing)
    ?? packageFromKnowledgePack(options.knowledgePack, configurator.value['chip'])
  if (packageName === undefined) throw new Error('packageName is required; pass --package or register it in an existing mcustudio.json')
  const library = options.library ?? previousLibrary(existing)
  if (library === undefined) throw new Error('library is required; pass --library HAL or --library LL')
  const onTargetChange = options.onTargetChange ?? 'reject'
  const targetChanged = existing !== undefined && !sameTarget(existing.value['hardware'], {
    part: configurator.value['chip'],
    packageName,
  })
  const descriptor = buildDescriptor({
    configurator,
    packageName,
    library,
    clock: options.clock,
    knowledgeTargets: options.knowledgeTargets,
    knowledgeSkills: options.knowledgeSkills,
  })
  const merged = mergeDescriptor(
    existing?.value ?? { knowledgeTargets: [], knowledgeSkills: [] },
    descriptor,
    { onTargetChange },
  )
  const dropped = targetChanged
    ? TARGET_BOUND_TOP_LEVEL.filter(field => existing.value[field] !== undefined && merged[field] === undefined)
    : []
  const outFile = resolve(projectRoot, options.outFile ?? 'mcustudio.json')
  if (options.write === true) {
    const current = readExisting(projectRoot, options.outFile ?? 'mcustudio.json')
    if (current?.sha256 !== existing?.sha256) {
      throw new Error('stale_preview: mcustudio.json changed since preview; read it again')
    }
    mkdirSync(dirname(outFile), { recursive: true })
    const temporary = `${outFile}.${process.pid}.${randomUUID()}.tmp`
    const serialized = `${JSON.stringify(merged, null, 2)}\n`
    try {
      writeFileSync(temporary, serialized, { encoding: 'utf8', flag: 'wx' })
      if (current === undefined) {
        // Publish exclusively so a concurrent creator cannot be overwritten.
        linkSync(temporary, outFile)
        rmSync(temporary, { force: true })
      } else {
        renameSync(temporary, outFile)
      }
    } catch (error) {
      try { rmSync(temporary, { force: true }) } catch { /* Preserve the write failure. */ }
      throw new Error(`write_failed: ${error instanceof Error ? error.message : String(error)}`)
    }
  }
  return {
    status: 'ok',
    projectRoot,
    configuratorFile,
    configuratorSha256: configurator.sha256,
    existingSha256: existing?.sha256 ?? null,
    outFile,
    wrote: options.write === true,
    targetChanged,
    dropped,
    warnings: targetChanged
      ? ['target changed; target-bound clock, knowledgeTargets, knowledgeSkills and project.peripherals were cleared unless explicitly provided']
      : [],
    descriptor,
    merged,
  }
}

exports.parseHexBytes = parseHexBytes;
exports.findConfigurator = findConfigurator;
exports.readConfigurator = readConfigurator;
exports.buildDescriptor = buildDescriptor;
exports.sameTarget = sameTarget;
exports.mergeDescriptor = mergeDescriptor;
exports.readExisting = readExisting;
exports.importProject = importProject;
})
__modules.set(21, (exports, __require) => {
const { existsSync, readdirSync, realpathSync, statSync } = __nodeRequire('node:fs');
const { isAbsolute, join, resolve } = __nodeRequire('node:path');
const { fail } = __require(1);

const existsDir = (path) => existsSync(path) && statSync(path).isDirectory()

function scan({ request }) {
  if (typeof request?.projectRoot !== 'string' || !isAbsolute(request.projectRoot)) {
    fail('invalid_input', 'projectRoot must be an absolute path', { field: 'projectRoot' })
  }
  const projectRoot = realpathSync.native(resolve(request.projectRoot))
  if (!statSync(projectRoot).isDirectory()) fail('invalid_input', 'projectRoot must be a directory', { field: 'projectRoot' })

  const toolchains = []
  const ideRoots = {}
  const mdk = join(projectRoot, 'MDK-ARM')
  if (existsDir(mdk) && readdirSync(mdk).some((name) => name.endsWith('.uvprojx'))) {
    toolchains.push('MDK-ARM')
    ideRoots['MDK-ARM'] = mdk
  }
  const iar = join(projectRoot, 'EWARM')
  if (existsDir(iar) && readdirSync(iar).some((name) => name.endsWith('.ewp'))) {
    toolchains.push('IAR')
    ideRoots.IAR = iar
  }
  const eide = join(projectRoot, 'EIDE')
  if (existsDir(eide) && readdirSync(eide).some((name) => name.endsWith('.code-workspace'))) {
    toolchains.push('EIDE')
    ideRoots.EIDE = eide
  }
  if (existsSync(join(projectRoot, 'Makefile'))) toolchains.push('Makefile')
  if (existsSync(join(projectRoot, 'CMakeLists.txt'))) toolchains.push('CMake')

  const coreRoot = join(projectRoot, 'Core')
  const coreEntries = existsDir(coreRoot) ? readdirSync(coreRoot) : []
  const coreDirs = ['src', 'inc'].flatMap((expected) => coreEntries
    .filter((name) => name.toLowerCase() === expected && existsDir(join(coreRoot, name)))
    .map((name) => `Core/${name}`))
  const sourceDirs = [...coreDirs, 'Src', 'Inc', 'App', 'Drivers', 'Middlewares']
    .map((name) => ({ name, path: join(projectRoot, name) }))
    .filter(({ path }) => existsDir(path))
    .map(({ name }) => name)
  const includeDirs = [...coreDirs.filter((name) => name.toLowerCase() === 'core/inc'), 'Inc', 'include']
    .map((name) => join(projectRoot, name))
    .filter((path) => existsDir(path))
    .map((path) => path.replaceAll('\\', '/'))

  const sdkRoot = existsDir(join(projectRoot, 'Drivers')) ? projectRoot : undefined
  return {
    status: 'ok',
    command: 'scan',
    projectRoot,
    toolchains,
    ideRoots,
    sourceDirs,
    includeDirs,
    sdk: sdkRoot === undefined ? null : { root: sdkRoot, version: null },
    gaps: [
      ...(sdkRoot === undefined ? ['SDK root not detected'] : ['SDK version cannot be inferred from a generated project']),
      'Existing instances and IDE group details are not parsed in the P1 scan slice',
    ],
  }
}

exports.scan = scan;
})
__modules.set(22, (exports, __require) => {
const { existsSync, readFileSync, statSync } = __nodeRequire('node:fs');
const { resolve } = __nodeRequire('node:path');
const { fail } = __require(1);
const { plan } = __require(5);
const { matchesMemorySizes } = __require(18);

function readTarget(file) {
  return readFileSync(file, 'utf8')
}

function generatedCheck(file, target) {
  const content = readTarget(target)
  const path = file.target.replaceAll('\\', '/')
  if (path.endsWith('.uvprojx')) return /<Project[\s>]/.test(content) && content.includes('<TargetName>')
  if (path.endsWith('.uvoptx')) return /<ProjectOpt[\s>]/.test(content)
  if (path.endsWith('.sct')) return content.includes('LR_IROM1')
  if (path.endsWith('Makefile')) return content.includes('TARGET =')
  if (path.endsWith('CMakeLists.txt')) return content.includes('project(')
  if (path.endsWith('.code-workspace') || path.endsWith('.eide/eide.json') || path.endsWith('CMakePresets.json')) {
    JSON.parse(content)
    return true
  }
  if (path.endsWith('.ewp')) return content.includes('<project>')
  if (path.endsWith('.eww')) return content.includes('<workspace>')
  return true
}

function verify({ request, packRoot, dataRoot }) {
  const planned = plan({ request, packRoot, dataRoot, allowNonEmpty: true })
  if (request?.expectedPlanHash !== undefined && request.expectedPlanHash !== planned.planHash) {
    fail('plan_mismatch', 'expectedPlanHash does not match the current plan', { field: 'expectedPlanHash' })
  }
  const checks = []
  const gaps = []
  for (const file of planned.files) {
    const target = resolve(planned.projectRoot, file.target)
    if (!existsSync(target)) {
      checks.push({ path: file.target, status: 'failed', reason: 'missing' })
      gaps.push(`${file.target}: missing`)
      continue
    }
    const info = statSync(target)
    if (file.kind === 'tree' ? !info.isDirectory() : !info.isFile()) {
      checks.push({ path: file.target, status: 'failed', reason: 'wrong-type' })
      gaps.push(`${file.target}: wrong type`)
      continue
    }
    try {
      if (file.kind === 'file' && file.render?.mode === 'placeholders') {
        const content = readTarget(target)
        if (content.includes('{{')) throw new Error('unresolved template placeholder')
      }
      if (file.kind === 'generated' && !generatedCheck(file, target)) throw new Error('invalid generated file')
      if (file.patch !== undefined && !matchesMemorySizes(file, readTarget(target))) {
        throw new Error('stack/heap patch mismatch')
      }
      checks.push({ path: file.target, status: 'ok' })
    } catch (error) {
      checks.push({ path: file.target, status: 'failed', reason: error instanceof Error ? error.message : String(error) })
      gaps.push(`${file.target}: ${error instanceof Error ? error.message : String(error)}`)
    }
  }
  const failed = checks.some((check) => check.status !== 'ok')
  return {
    status: failed ? 'verify_failed' : 'ok',
    command: 'verify',
    contractVersion: planned.contractVersion,
    planHash: planned.planHash,
    projectRoot: planned.projectRoot,
    checks,
    warnings: planned.warnings,
    gaps,
  }
}

exports.verify = verify;
})

__require(0)
