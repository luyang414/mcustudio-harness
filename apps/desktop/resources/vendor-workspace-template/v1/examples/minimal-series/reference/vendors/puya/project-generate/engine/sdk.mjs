import { existsSync, readFileSync, realpathSync, statSync } from 'node:fs'
import { basename, join } from 'node:path'
import { fail } from './errors.mjs'
import { resolveWithin } from './util/paths.mjs'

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

export function preflightSdk({ sdkRoot, sdkVersion, profile }) {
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

export { detectSdkVersion, normalizeVersion }
