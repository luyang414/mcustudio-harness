#!/usr/bin/env node
/**
 * Import an existing configurator project (`<project>.mcustudio`) into the
 * stable MCU Studio project descriptor (`mcustudio.json`).
 *
 * The configurator file remains the source of truth for pins, peripheral
 * parameters and raw clock selections. This tool only writes the stable
 * identity/toolchain/SDK/generator summary and preserves everything else in
 * an existing mcustudio.json.
 */
import { createHash, randomUUID } from 'node:crypto'
import {
  existsSync, linkSync, mkdirSync, readFileSync, readdirSync, realpathSync, renameSync,
  rmSync, statSync, writeFileSync,
} from 'node:fs'
import { dirname, join, resolve } from 'node:path'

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

export function parseHexBytes(value, field) {
  if (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0) return value
  if (typeof value !== 'string') throw new Error(`${field} must be a byte size`)
  const source = value.trim()
  const parsed = /^0x[0-9a-f]+$/i.test(source)
    ? Number.parseInt(source.slice(2), 16)
    : /^[0-9]+$/.test(source) ? Number.parseInt(source, 10) : Number.NaN
  if (!Number.isSafeInteger(parsed) || parsed < 0) throw new Error(`${field} must be a byte size`)
  return parsed
}

export function findConfigurator(projectRoot, explicit) {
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

export function readConfigurator(file) {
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

export function buildDescriptor({ configurator, packageName, library, clock, knowledgeTargets, knowledgeSkills }) {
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

export function sameTarget(left, right) {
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

export function mergeDescriptor(existing, descriptor, options = {}) {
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

export function readExisting(projectRoot, outFile) {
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

export function importProject(options) {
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
