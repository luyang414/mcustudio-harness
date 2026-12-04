import { createHash } from 'node:crypto'
import { lstatSync, readdirSync, realpathSync } from 'node:fs'
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path'
import { protectedWorkspaceName, workspacePath } from '@agent-desktop/agent-host'
import { isPathInside } from '@agent-desktop/agent-host/path-safety'
import { resolveExecutable } from '@agent-desktop/sandbox'
import type { ApprovalRequest } from '@agent-desktop/runtime-pi'
import { cmakePresetNamed, readBuildInput, readCmakePresets } from './cmake-presets.js'
import { classifyCommand, commandFileName, reusableBuildName, type BuildInvocation } from './command-operation.js'

export type BuildCommandApproval = { readonly key: string; readonly revision: string }

type BuildInputs = {
  readonly tool: string
  readonly files: readonly string[]
  readonly output?: string
}

const configurationFile = /(?:^CMakeLists\.txt$|^CMake(?:User)?Presets\.json$|^\.?makefile$|^mcustudio\.json$|\.(?:cmake|ewp|eww|uvprojx?|uvmpw|sct|ld|icf|sh|bat|cmd|ps1|py|js|mjs|cjs|lua|tcl|pl|rb|mk)$)/iu
const generatedBuildFile = /(?:^CMakeCache\.txt$|^makefile$|^link\.txt$|\.(?:ninja|make|rsp)$)/iu

function generatedCmakeFiles(output: string): string[] {
  return projectBuildFiles(output, undefined, name => generatedBuildFile.test(name) || configurationFile.test(name))
}

function sameToolStat(file: string): readonly (string | number)[] {
  const path = realpathSync.native(file)
  const stat = lstatSync(path)
  if (!stat.isFile()) throw new Error('build executable must be a file')
  return [path, stat.dev, stat.ino, stat.size, stat.mtimeMs, stat.ctimeMs]
}

function cmakeSource(root: string, output: string): string {
  const cache = workspacePath(root, join(output, 'CMakeCache.txt'))
  const source = readBuildInput(cache).toString('utf8').match(/^CMAKE_HOME_DIRECTORY:INTERNAL=(.+)$/mu)?.[1]?.trim()
  if (source === undefined || !isAbsolute(source)) throw new Error('CMake output lacks a source directory')
  const directory = workspacePath(root, source)
  if (isPathInside(output, directory)) throw new Error('CMake output contains the source directory')
  return directory
}

function cmakeInputs(root: string, tool: string, directory: string, output: string, action: 'configure' | 'build-preset' | 'gcc-build',
  extraFiles: readonly string[] = []): BuildInputs | undefined {
  if (isPathInside(output, directory)) return undefined
  const existing = lstatSync(output, { throwIfNoEntry: false })
  if (action !== 'configure' && relative(directory, cmakeSource(root, output)) !== '') return undefined
  const generated = existing === undefined ? [] : generatedCmakeFiles(output)
  return { tool, output, files: [join(directory, 'CMakeLists.txt'), ...extraFiles, ...generated] }
}

function cmakePreset(root: string, directory: string, tool: string, name: string, action: 'configure' | 'build-preset' | 'gcc-build'): BuildInputs | undefined {
  const presets = readCmakePresets(root, directory)
  if (presets === undefined) return undefined
  const files = [...presets.files]
  let configureName = name
  if (action === 'build-preset') {
    const preset = cmakePresetNamed(presets.build, name)
    if (preset === undefined || preset.targets !== undefined
      || preset.cleanFirst === true || !reusableBuildName(preset.configurePreset)) return undefined
    configureName = preset.configurePreset
  }
  const preset = cmakePresetNamed(presets.configure, configureName)
  if (preset === undefined || typeof preset.binaryDir !== 'string') return undefined
  if (action === 'gcc-build') {
    // gcc_build.py resolves binaryDir from the project preset or its immediate parent.
    const own = presets.projectConfigure.find(item => item.name === name)
    const parent = presets.projectConfigure.find(item => item.name === own?.inherits)
    if ((own?.binaryDir || parent?.binaryDir) !== preset.binaryDir) return undefined
  }
  const outputValue = preset.binaryDir.replaceAll('${sourceDir}', directory).replaceAll('${presetName}', configureName)
  if (outputValue.includes('$') || (action === 'gcc-build' && !isAbsolute(outputValue))) return undefined
  const output = workspacePath(root, resolve(directory, outputValue))
  if (isPathInside(output, directory)) return undefined
  if (preset.toolchainFile !== undefined) {
    if (typeof preset.toolchainFile !== 'string' || preset.toolchainFile.includes('$')) return undefined
    const binaryRelative = workspacePath(root, resolve(output, preset.toolchainFile))
    const sourceRelative = workspacePath(root, resolve(directory, preset.toolchainFile))
    files.push(lstatSync(binaryRelative, { throwIfNoEntry: false }) === undefined ? sourceRelative : binaryRelative)
  }
  return cmakeInputs(root, tool, directory, output, action, files)
}

function projectBuildFiles(root: string, output: string | undefined, matches = (name: string) => configurationFile.test(name)): string[] {
  const files: string[] = []
  const directories = [root]
  let inspected = 0
  while (directories.length > 0) {
    const directory = directories.pop()!
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      if (++inspected > 12_000) throw new Error('build configuration discovery limit exceeded')
      if (protectedWorkspaceName(entry.name)) continue
      const path = join(directory, entry.name)
      if (output !== undefined && relative(output, path) === '') continue
      if (entry.isSymbolicLink()) {
        throw new Error('build configuration links require one-shot approval')
      }
      if (entry.isDirectory()) directories.push(path)
      else if (entry.isFile() && matches(entry.name)) files.push(path)
    }
  }
  return files
}

function embeddedBuild(root: string, cwd: string, invocation: Extract<BuildInvocation, { type: 'wrapper' }>,
  skillsRoot: string, trustedPath: string): BuildInputs | undefined {
  const { wrapper, action, script, project, selector, log } = invocation
  if (relative(join(skillsRoot, wrapper, 'scripts', `${wrapper}_build.py`), script) !== '') return undefined
  const keil = wrapper === 'keil'
  const tool = resolveExecutable(invocation.tool, trustedPath)
  if (tool === undefined || commandFileName(tool) !== (keil ? 'uv4' : 'cmake')) return undefined
  const workspace = workspacePath(root, resolve(cwd, invocation.workspace))
  const buildPath = workspacePath(root, resolve(workspace, project))
  if (keil && !/\.uvprojx?$/iu.test(buildPath)) return undefined
  const logDirectory = workspacePath(root, resolve(workspace, log))
  const projectName = keil ? basename(buildPath).replace(/\.uvprojx?$/iu, '') : basename(buildPath)
  workspacePath(root, join(logDirectory, `${projectName}-${selector}-${action}.log`))
  const build = keil ? { tool, files: [buildPath] }
    : cmakePreset(root, buildPath, tool, selector, action === 'configure' ? 'configure' : 'gcc-build')
  if (build === undefined) return undefined
  const scriptPaths = projectBuildFiles(dirname(script), undefined)
  return { ...build, files: [...build.files, ...scriptPaths] }
}

function buildInputs(root: string, cwd: string, tool: string, invocation: BuildInvocation, skillsRoot: string, trustedPath: string): BuildInputs | undefined {
  switch (invocation.type) {
    case 'project':
      if (invocation.log !== undefined) workspacePath(root, resolve(cwd, invocation.log))
      return { tool, files: [workspacePath(root, resolve(cwd, invocation.project))] }
    case 'cmake-configure': {
      const source = workspacePath(root, resolve(cwd, invocation.source))
      const output = workspacePath(root, resolve(cwd, invocation.output))
      return cmakeInputs(root, tool, source, output, 'configure')
    }
    case 'cmake-build': {
      const output = workspacePath(root, resolve(cwd, invocation.output))
      const source = cmakeSource(root, output)
      return { tool, output, files: [join(source, 'CMakeLists.txt'), ...generatedCmakeFiles(output)] }
    }
    case 'cmake-preset':
      return cmakePreset(root, cwd, tool, invocation.name, invocation.configure ? 'configure' : 'build-preset')
    case 'wrapper':
      return embeddedBuild(root, cwd, invocation, skillsRoot, trustedPath)
  }
}

/** A remembered decision authorizes a fixed build invocation and its checked inputs. */
export function buildCommandApproval(root: string, request: ApprovalRequest, skillsRoot: string, trustedPath: string): BuildCommandApproval | undefined {
  const { executable, args, command, sandboxMode, timeoutMs } = request
  if (request.toolName !== 'exec_command' || executable === null || command === null || request.background === true) return undefined
  try {
    const cwd = workspacePath(root, request.cwd ?? '.')
    const invocation = classifyCommand({ command, args }, undefined, executable).build
    if (invocation === undefined) return undefined
    const input = buildInputs(root, cwd, executable, invocation, skillsRoot, trustedPath)
    if (input === undefined || isPathInside(root, executable) || isPathInside(root, input.tool)) return undefined
    const files = [...new Set([...input.files, ...projectBuildFiles(root, input.output)])].sort()
    const paths = [sameToolStat(executable), sameToolStat(input.tool)]
    const revision = createHash('sha256').update(JSON.stringify([paths, input.output, trustedPath]))
    let totalBytes = 0
    for (const file of files) {
      const safe = isPathInside(root, file) ? workspacePath(root, file) : workspacePath(skillsRoot, file)
      const bytes = readBuildInput(safe)
      totalBytes += bytes.length
      if (totalBytes > 16 * 1024 * 1024) return undefined
      revision.update(JSON.stringify([relative(root, file), createHash('sha256').update(bytes).digest('hex')]))
    }
    return { key: JSON.stringify([root, cwd, executable, args, sandboxMode, timeoutMs]), revision: revision.digest('hex') }
  } catch {
    return undefined
  }
}
