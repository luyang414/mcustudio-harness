import { basename, dirname, join } from 'node:path'
import { lstatSync } from 'node:fs'
import { nativeOutput, nativeTarget, projectPath, readBuildInput, record, within, type BuildInputFile, type NativeBuildPlan } from './native-build-paths.js'

interface Preset {
  name: string
  file: string
  fields: Record<string, unknown>
}

type PresetKind = 'configure' | 'build'

function presetName(value: unknown): value is string {
  return nativeTarget(value) && /^[A-Za-z0-9_.-]+$/u.test(value)
}

function strings(value: unknown, label: string): string[] {
  if (typeof value === 'string') return [value]
  if (Array.isArray(value) && value.every(item => typeof item === 'string')) return value
  throw new Error('CMake Preset 的 ' + label + ' 无效')
}

/** Extended from embeddedskills @ 5d61e96268f10249b3dc1513aa253df86c8ef263,
 * gcc/scripts/gcc_project.py (list_presets) and workflow/scripts/workflow.py (plan_cmake).
 * MIT, Copyright (c) 2026 luhao200. See THIRD_PARTY_NOTICES.md.
 */
export function readCMakePresetGraph(root: string, cwd: string) {
  const entry = readBuildInput(root, cwd, 'CMakeLists.txt')
  const inputs = new Map<string, BuildInputFile>([[entry.input.path, entry.input]])
  const presets = { configure: new Map<string, Preset>(), build: new Map<string, Preset>() }
  const includes = new Map<string, Set<string>>()
  const visiting = new Set<string>()
  const shared = join(cwd, 'CMakePresets.json')
  const user = join(cwd, 'CMakeUserPresets.json')

  function visit(path: string, depth: number): Set<string> {
    if (visiting.has(path)) throw new Error('CMake Preset include 存在循环 ' + path)
    const existing = includes.get(path)
    if (existing !== undefined) return existing
    if (depth > 16 || inputs.size >= 31) throw new Error('CMake Preset include 超出读取范围')
    visiting.add(path)
    const { input, source } = readBuildInput(root, dirname(path), path)
    inputs.set(input.path, input)
    const manifest: unknown = JSON.parse(source)
    const version = record(manifest) ? manifest.version : undefined
    if (!record(manifest) || typeof version !== 'number' || !Number.isInteger(version) || version < 2 || version > 10) {
      throw new Error('只支持 CMake Preset schema 2–10 ' + path)
    }
    const visible = new Set([path])
    if (path === user && lstatSync(shared, { throwIfNoEntry: false }) !== undefined) {
      for (const dependency of visit(shared, depth + 1)) visible.add(dependency)
    }
    if (manifest.include !== undefined) {
      if (version < 4 || !Array.isArray(manifest.include)) throw new Error('CMake Preset include 无效 ' + path)
      for (const include of strings(manifest.include, 'include')) {
        // Only literal in-project includes can be checked before CMake reads the tree.
        const included = projectPath(root, dirname(path), include)
        if (included === user) throw new Error('不能显式 include CMakeUserPresets.json')
        for (const dependency of visit(included, depth + 1)) visible.add(dependency)
      }
    }
    for (const kind of ['configure', 'build'] as const) {
      const declarations = manifest[kind + 'Presets']
      if (declarations === undefined) continue
      if (!Array.isArray(declarations)) throw new Error('CMake Preset 列表无效 ' + path)
      for (const fields of declarations) {
        if (!record(fields) || !presetName(fields.name) || presets[kind].has(fields.name)
          || (fields.hidden !== undefined && typeof fields.hidden !== 'boolean') || presets[kind].size >= 256) {
          throw new Error('CMake Preset 名称无效、重复或超出读取范围 ' + path)
        }
        presets[kind].set(fields.name, { name: fields.name, file: path, fields })
      }
    }
    visiting.delete(path)
    includes.set(path, visible)
    return visible
  }

  for (const path of [shared, user]) {
    if (lstatSync(path, { throwIfNoEntry: false }) !== undefined) visit(path, 0)
  }

  return { inputs, presets, includes }
}

type PresetGraph = ReturnType<typeof readCMakePresetGraph>

function effectivePreset(graph: PresetGraph, kind: PresetKind, preset: Preset, cache = new Map<string, Record<string, unknown>>(),
  stack = new Set<string>()): Record<string, unknown> {
  const computed = cache.get(preset.name)
  if (computed !== undefined) return computed
  if (stack.has(preset.name) || stack.size >= 32) throw new Error('CMake Preset 继承存在循环或层级过深 ' + preset.name)
  stack.add(preset.name)
  const parents = preset.fields.inherits === undefined ? [] : strings(preset.fields.inherits, 'inherits')
  const result: Record<string, unknown> = Object.create(null) as Record<string, unknown>
  const cacheVariables: Record<string, unknown> = Object.create(null) as Record<string, unknown>
  for (const name of [...parents].reverse()) {
    const parent = graph.presets[kind].get(name)
    if (parent === undefined || !graph.includes.get(preset.file)?.has(parent.file)) {
      throw new Error('找不到当前清单可见的 CMake 父 Preset ' + name)
    }
    const { cacheVariables: inheritedVariables, ...fields } = effectivePreset(graph, kind, parent, cache, stack)
    Object.assign(result, fields)
    Object.assign(cacheVariables, inheritedVariables)
  }
  Object.assign(result, preset.fields)
  // CMake does not inherit these fields.
  for (const field of ['name', 'hidden', 'displayName', 'description', 'inherits']) delete result[field]
  if (preset.fields.cacheVariables !== undefined && !record(preset.fields.cacheVariables)) {
    throw new Error('CMake cacheVariables 无效 ' + preset.name)
  }
  Object.assign(cacheVariables, preset.fields.cacheVariables)
  result.cacheVariables = cacheVariables
  stack.delete(preset.name)
  cache.set(preset.name, result)
  return result
}

function checkedPreset(graph: PresetGraph, kind: PresetKind, name: string): Preset {
  const preset = graph.presets[kind].get(name)
  if (preset === undefined || preset.fields.hidden === true) throw new Error('找不到可用的 CMake ' + kind + ' Preset ' + name)
  return preset
}

function expandPath(value: string, cwd: string, preset: Preset): string {
  const macros: Record<string, string> = {
    sourceDir: cwd, sourceParentDir: dirname(cwd), sourceDirName: basename(cwd), presetName: preset.name,
  }
  return value.replace(/\$\{([^}]+)\}/gu, (match, name: string) => Object.hasOwn(macros, name) ? macros[name]! : match)
}

export function cmakeBuildPlan(root: string, cwd: string, target: string): NativeBuildPlan {
  const graph = readCMakePresetGraph(root, cwd)
  const build = checkedPreset(graph, 'build', target)
  const buildFields = effectivePreset(graph, 'build', build)
  if (typeof buildFields.configurePreset !== 'string') throw new Error('CMake Build Preset 缺少 configurePreset ' + target)
  const configure = checkedPreset(graph, 'configure', buildFields.configurePreset)
  if (!graph.includes.get(build.file)?.has(configure.file)) throw new Error('Configure Preset 不在 Build Preset 可见的清单中')
  const configureFields = effectivePreset(graph, 'configure', configure)
  if (process.platform === 'win32'
    && (configureFields.generator === 'Ninja' || configureFields.generator === 'Ninja Multi-Config')) {
    throw new Error('当前 Windows ACL 构建执行器与 Ninja 生成器不兼容。请选择使用 MSYS Makefiles 等兼容生成器的 Build Preset。')
  }
  for (const [preset, fields] of [[build, buildFields], [configure, configureFields]] as const) {
    if (fields.condition === false) throw new Error('CMake Preset 被条件禁用 ' + preset.name)
    // The native list evaluates conditions. Environment-dependent conditions may change
    // between the read-only probe and the build's restricted process.
    if (/\$(?:env|penv)\{/u.test(JSON.stringify(fields.condition) ?? '')) {
      throw new Error('CMake Preset 条件依赖进程环境 ' + preset.name)
    }
  }
  const { targets, configuration, jobs, cleanFirst, nativeToolOptions, verbose } = buildFields
  const staticName = (value: unknown): boolean => typeof value === 'string'
    && !value.includes('$') && nativeTarget(value)
  if ((targets !== undefined && !strings(targets, 'targets').every(staticName))
    || (configuration !== undefined && !staticName(configuration))
    || (jobs !== undefined && (typeof jobs !== 'number' || !Number.isSafeInteger(jobs) || jobs < 0))
    || (cleanFirst !== undefined && typeof cleanFirst !== 'boolean')
    || (verbose !== undefined && typeof verbose !== 'boolean')) {
    throw new Error('无法确定 CMake Build Preset 的构建参数 ' + target)
  }
  if (!supportedNativeOptions(configureFields.generator, nativeToolOptions)) {
    throw new Error('CMake Build Preset 使用了无法核验输出范围的 nativeToolOptions ' + target)
  }
  if (typeof configureFields.binaryDir !== 'string' || configureFields.binaryDir === '') {
    throw new Error('CMake Configure Preset 必须明确声明 binaryDir ' + configure.name)
  }
  const inputs = [...graph.inputs.values()]
  const outputDirectory = nativeOutput(root, cwd, expandPath(configureFields.binaryDir, cwd, configure), inputs)
  const cache = configureFields.cacheVariables as Record<string, unknown>
  for (const [key, entry] of Object.entries(cache)) {
    if (entry === null || !/^CMAKE_(?:RUNTIME|LIBRARY|ARCHIVE)_OUTPUT_DIRECTORY(?:_|$)/u.test(key)) continue
    const value = record(entry) ? entry.value : entry
    if (typeof value !== 'string' || value.includes(';')) throw new Error('无法解析 CMake 输出设置 ' + key)
    const path = projectPath(root, outputDirectory, expandPath(value, cwd, configure))
    if (!within(outputDirectory, path)) throw new Error('CMake 输出设置超出 binaryDir ' + key)
  }
  const cacheToolchain = cache.CMAKE_TOOLCHAIN_FILE
  const toolchain = configureFields.toolchainFile ?? (record(cacheToolchain) ? cacheToolchain.value : cacheToolchain)
  if (toolchain !== null && toolchain !== undefined) {
    if (typeof toolchain !== 'string') throw new Error('无法确定 CMake toolchainFile')
    const value = expandPath(toolchain, cwd, configure)
    const binaryPath = projectPath(root, outputDirectory, value)
    const input = readBuildInput(root, lstatSync(binaryPath, { throwIfNoEntry: false }) === undefined ? cwd : outputDirectory, value).input
    if (within(outputDirectory, input.path)) throw new Error('CMake 工具链配置位于输出目录中')
    if (!graph.inputs.has(input.path)) inputs.push(input)
  }
  return {
    configureArgv: ['--preset', configure.name],
    argv: ['--build', '--preset', target],
    outputDirectory,
    inputFiles: inputs.sort((left, right) => left.path.localeCompare(right.path)),
  }
}

function supportedNativeOptions(generator: unknown, options: unknown): boolean {
  if (options === undefined) return true
  if (!Array.isArray(options)) return false
  if (options.length === 0) return true
  if (generator !== 'Ninja' && generator !== 'Ninja Multi-Config') return false
  const debugModes = new Set(['keepdepfile', 'keeprsp', 'explain', 'stats'])
  for (let index = 0; index < options.length; index += 1) {
    if (options[index] === '-v') continue
    if (options[index] !== '-d' || !debugModes.has(options[++index])) return false
  }
  return true
}

export function assertCMakeListsPlan(list: string, plan: NativeBuildPlan): void {
  const available = { configure: new Set<string>(), build: new Set<string>() }
  let section: PresetKind | undefined
  for (const line of list.split(/\r?\n/u)) {
    if (line === 'Available configure presets:') section = 'configure'
    else if (line === 'Available build presets:') section = 'build'
    else if (/^\S/u.test(line)) section = undefined
    else {
      const name = /^\s+"([^"]+)"/u.exec(line)?.[1]
      if (name !== undefined && section !== undefined) available[section].add(name)
    }
  }
  if (!available.configure.has(plan.configureArgv?.[1] ?? '') || !available.build.has(plan.argv[2] ?? '')) {
    throw new Error('本机 CMake 未列出所选 Build Preset 或关联的 Configure Preset。')
  }
}
