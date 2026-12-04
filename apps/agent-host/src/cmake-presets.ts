import { lstatSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { workspacePath } from '@agent-desktop/workspace-fs'

type Preset = {
  name?: unknown
  inherits?: unknown
  configurePreset?: unknown
  binaryDir?: unknown
  targets?: unknown
  cleanFirst?: unknown
  toolchainFile?: unknown
}

export function readBuildInput(file: string): Buffer {
  const stat = lstatSync(file)
  if (!stat.isFile() || stat.size > 2 * 1024 * 1024) throw new Error('build input cannot be read within limits')
  return readFileSync(file)
}

export function readCmakePresets(root: string, directory: string) {
  const files: string[] = []
  const configure: Preset[] = []
  const build: Preset[] = []
  let projectConfigure: readonly Preset[] = []
  for (const filename of ['CMakePresets.json', 'CMakeUserPresets.json']) {
    const file = workspacePath(root, join(directory, filename))
    if (lstatSync(file, { throwIfNoEntry: false }) === undefined) continue
    const document = JSON.parse(readBuildInput(file).toString('utf8')) as {
      include?: unknown
      configurePresets?: Preset[]
      buildPresets?: Preset[]
    }
    if (document.include !== undefined) return undefined
    if (filename === 'CMakePresets.json') projectConfigure = document.configurePresets ?? []
    configure.push(...(document.configurePresets ?? []))
    build.push(...(document.buildPresets ?? []))
    files.push(file)
  }
  return { files, configure, build, projectConfigure }
}

export function cmakePresetNamed(presets: readonly Preset[], name: string, visited: readonly string[] = []): Preset | undefined {
  if (visited.length >= 16 || visited.includes(name)) return undefined
  const matches = presets.filter(preset => preset.name === name)
  const preset = matches[0]
  if (matches.length !== 1 || preset === undefined) return undefined
  if (preset.inherits === undefined) return preset
  if (typeof preset.inherits !== 'string') return undefined
  const parent = cmakePresetNamed(presets, preset.inherits, [...visited, name])
  return parent === undefined ? undefined : { ...parent, ...preset }
}
