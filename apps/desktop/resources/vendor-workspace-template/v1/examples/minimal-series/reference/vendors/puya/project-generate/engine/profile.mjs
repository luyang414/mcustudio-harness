import { existsSync, readdirSync, statSync } from 'node:fs'
import { basename, join } from 'node:path'
import { validateProfile } from '../contract/model.mjs'
import { fail } from './errors.mjs'
import { isRecord, readJsonFile } from './util/json.mjs'
import { resolveWithin } from './util/paths.mjs'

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

export function loadProfile({ dataRoot, series, part, packageName }) {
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
  return { file, profile }
}
