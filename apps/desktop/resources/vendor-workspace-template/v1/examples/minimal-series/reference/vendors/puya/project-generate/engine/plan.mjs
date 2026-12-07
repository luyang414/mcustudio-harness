import { existsSync, readFileSync, statSync } from 'node:fs'
import { relative, resolve } from 'node:path'
import { buildGenerationModel, ContractError, renderPlaceholders } from '../contract/model.mjs'
import { CONTRACT_VERSION, normalizeRequest } from './contract.mjs'
import { createContext } from './context.mjs'
import { fail } from './errors.mjs'
import { createIdeFiles } from './ide/index.mjs'
import { loadProfile } from './profile.mjs'
import { preflightSdk } from './sdk.mjs'
import { sha256Bytes, sha256File, sha256Text, sha256Tree } from './util/hash.mjs'
import { isSafeRelative, pathInside, resolveWithin } from './util/paths.mjs'

export function resolveSource(source, roots) {
  return resolveWithin(roots[source.base], source.path, `source ${source.path}`)
}

function checkSource(file, roots) {
  if (file.kind === 'generated' && file.source === undefined) return
  if (file.source === undefined) fail('missing_template', `source metadata is missing for ${file.target}`, { field: 'files' })
  const source = resolveSource(file.source, roots)
  if (!existsSync(source)) {
    const code = file.source.base === 'sdk' ? 'sdk_mismatch' : 'missing_template'
    fail(code, `source is missing: ${file.source.path}`, { field: 'files' })
  }
  if (file.kind === 'tree' && !statSync(source).isDirectory()) {
    fail('missing_template', `source must be a directory: ${file.source.path}`, { field: 'files' })
  }
  if (file.kind !== 'tree' && !statSync(source).isFile()) {
    fail(file.source.base === 'sdk' ? 'sdk_mismatch' : 'missing_template', `source must be a file: ${file.source.path}`, { field: 'files' })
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

export function plan(input) {
  return preparePlan(input).preview
}

export function preparePlan(input) {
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
  const roots = { sdk: sdk.root, knowledge: context.dataRoot, template: context.packRoot }
  for (const file of model.files) checkSource(file, roots)
  const templateHashes = new Map()
  const readTemplate = (file) => {
    const source = resolveSource(file.source, roots)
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

  const library = model.request.library
  const { variant, hal, ll } = model.codegen
  const initialization = { base: 'template', path: `core/variants/${variant}/init-${library.toLowerCase()}.c` }
  checkSource({ kind: 'file', source: initialization }, roots)
  const initBytes = readFileSync(resolveSource(initialization, roots))
  const peripheralFiles = model.files.filter(file => file.role === 'peripheral-init'
    && file.target !== 'Core/SRC/rcc.c' && file.target !== 'Core/SRC/gpio.c')
  const peripheralNames = peripheralFiles.map(file => file.target.slice('Core/SRC/'.length, -2))
  const renderValues = {
    project: model.request.projectName,
    serial: model.profile.series.toLowerCase(),
    serialupper: model.profile.series.toUpperCase(),
    device: model.target.device,
    vendor: model.projectDescriptor.project.vendor,
    initialization: initBytes.toString('utf8').trimEnd(),
    peripheralheaders: peripheralNames.map(name => `\n#include "${name}.h"`).join(''),
    peripheralinit: peripheralNames.map(name => `\n  Studio_${name.toUpperCase()}_Init();`).join(''),
    libraryincludes: (library === 'HAL' ? [hal.header] : ll.headers).map(header => `#include "${header}"`).join('\n'),
    ...(library === 'HAL' ? {
      halheader: hal.header,
      haldefines: hal.modules.map(({ define, enabled }) => enabled ? `#define ${define}` : `/* #define ${define} */`).join('\n'),
      halincludes: hal.modules.map(({ define, header }) => `#ifdef ${define}\n#include "${header}"\n#endif /* ${define} */`).join('\n\n'),
      ...Object.fromEntries(Object.entries(hal.oscillators).map(([name, frequency]) => [name.toLowerCase(), frequency])),
    } : {}),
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
    if (file.render?.mode === 'placeholders') {
      const content = renderPlaceholders(readTemplate(file), renderValues)
      contents.set(file.target, content)
      return {
        target: file.target,
        sha256: templateHashes.get(file.target),
        renderedSha256: sha256Text(content),
        ...(file.role === 'entry' ? { initializationSha256: sha256Bytes(initBytes) } : {}),
      }
    }
    const source = resolveSource(file.source, roots)
    return { target: file.target, sha256: file.kind === 'tree' ? sha256Tree(source) : sha256File(source) }
  })
  const planHash = sha256Text(JSON.stringify({
    contractVersion: CONTRACT_VERSION,
    projectRoot: context.projectRoot,
    request: normalized,
    profileSha256: sha256File(loaded.file),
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
