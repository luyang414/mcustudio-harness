/**
 * 本机绑定：把工程声明解析成本机可执行的 Make 命令与工具身份。
 *
 * 绑定只存在于本机，不写进共享的 `mcustudio.json`。登记时必须给出真实的
 * `size` 与 `sha256`：派发闸口用它们比对，工具被换过就阻塞，而不是“版本号相同就放行”。
 */
import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { existsSync, lstatSync, readdirSync, readFileSync, realpathSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, delimiter, dirname, isAbsolute, join, resolve } from 'node:path'
import { resolveKeilBuildEntry, type ProjectBuildConfig } from './project-config.js'
import { assertCMakeListsPlan, cmakeBuildPlan } from './cmake-build-config.js'
import { iarBuildPlan } from './iar-build-config.js'
import { projectPath, record, within, type BuildInputFile, type NativeBuildPlan } from './native-build-paths.js'

export interface ToolIdentity {
  path: string
  version: string
  size: number
  sha256: string
}

export interface LocalBuildBinding {
  executable: ToolIdentity
  argv: string[]
  configureArgv?: string[]
  outputDirectory?: string
  outputBasename?: string
  listingDirectory?: string
  inputFiles?: BuildInputFile[]
  cwd: string
  /** 白名单变量的实际值；只经受信通道交给操作 Host，不落盘、不进计划。 */
  envValues: Record<string, string>
}

export interface BindingDependencies {
  exists(path: string): boolean
  statSize(path: string): number
  hashFile(path: string): string
  readVersion(path: string, cwd?: string): string | undefined
  readKeilVersion(path: string): string | undefined
  readIarVersion(path: string): string | undefined
  readIarRegistry(): unknown
  readCMakePresets(path: string, cwd: string, env: Record<string, string>): string
  canonicalExecutable(path: string): string | undefined
  env: Record<string, string | undefined>
  homeDir: string
}

export type BindingResult =
  | { ok: true; binding: LocalBuildBinding }
  | { ok: false; code: 'environment_missing' | 'project_config_error'; error: string }

const ALLOWED_ENV_NAMES = new Set(['GCC_PATH', 'PATH', 'TEMP', 'TMP', 'SystemRoot', 'COMSPEC', 'HOME', 'USERPROFILE', 'NUMBER_OF_PROCESSORS'])
const IAR_DISPLAY_NAME = '^IAR (?:Embedded Workbench for Arm|EWARM)(?:$|[ (])'

function systemPowerShell(): string {
  return join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
}

function readWindowsFileVersion(path: string): string | undefined {
  if (process.platform !== 'win32') return undefined
  try {
    const version = execFileSync(systemPowerShell(), [
      '-NoProfile', '-NonInteractive', '-Command',
      '[System.Diagnostics.FileVersionInfo]::GetVersionInfo($env:MCU_BUILD_VERSION_PATH).FileVersion',
    ], { env: { ...process.env, MCU_BUILD_VERSION_PATH: path }, encoding: 'utf8', timeout: 5_000, windowsHide: true }).trim()
    return version === '' ? undefined : version.slice(0, 64)
  } catch {
    return undefined
  }
}

function readIarRegistry(): unknown {
  if (process.platform !== 'win32') return []
  const registry = [
    '[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)',
    "$uninstall = 'Microsoft\\Windows\\CurrentVersion\\Uninstall'",
    '$entries = foreach ($hive in @("HKLM:", "HKCU:")) {',
    '  foreach ($software in @("SOFTWARE", "SOFTWARE\\WOW6432Node")) {',
    '    Get-ItemProperty -Path "$hive\\$software\\$uninstall\\*" -Name DisplayName,InstallLocation -ErrorAction SilentlyContinue |',
    "      Where-Object { $_.DisplayName -match '" + IAR_DISPLAY_NAME + "' } | Select-Object DisplayName,InstallLocation",
    '  }',
    '}',
    'ConvertTo-Json -Compress -InputObject @($entries | Select-Object -First 32)',
  ].join('\n')
  try {
    const output = execFileSync(systemPowerShell(), ['-NoProfile', '-NonInteractive', '-Command', registry], {
      encoding: 'utf8', timeout: 2_000, windowsHide: true, maxBuffer: 64 * 1024,
    })
    return JSON.parse(output)
  } catch {
    return []
  }
}

const defaultDependencies: BindingDependencies = {
  exists: path => existsSync(path),
  statSize: path => statSync(path).size,
  hashFile: path => createHash('sha256').update(readFileSync(path)).digest('hex'),
  readVersion: (path, cwd) => {
    try {
      const output = execFileSync(path, ['--version'], {
        ...(cwd === undefined ? {} : { cwd }), encoding: 'utf8', timeout: cwd === undefined ? 5_000 : 2_000, windowsHide: true,
      })
      const line = output.split(/\r?\n/u).map(text => text.trim()).find(text => text !== '')
      return line === undefined ? undefined : line.slice(0, 64)
    } catch {
      return undefined
    }
  },
  readKeilVersion: readWindowsFileVersion,
  readIarVersion: readWindowsFileVersion,
  readIarRegistry,
  readCMakePresets: (path, cwd, env) => execFileSync(path, ['-S', cwd, '--list-presets=all'], {
    cwd: dirname(path), env, encoding: 'utf8', timeout: 2_000, windowsHide: true, maxBuffer: 256 * 1024,
  }),
  canonicalExecutable: path => {
    const actual = realpathSync.native(path)
    return lstatSync(actual).isFile() ? actual : undefined
  },
  env: process.env,
  homeDir: homedir(),
}

/** EIDE 自带的 MSYS Make 是 D-04 工程的默认构建器；可用环境变量覆盖。 */
function defaultMakePath(deps: BindingDependencies): string {
  const configured = deps.env['MCU_BUILD_MAKE']?.trim()
  if (configured !== undefined && configured !== '') return configured
  return join(deps.homeDir, '.eide', 'bin', 'builder', 'msys', 'bin', 'make.exe')
}

function keilPath(deps: BindingDependencies): string {
  const configured = deps.env['MCU_BUILD_UV4']?.trim()
  if (configured) return configured
  return join(deps.env['LOCALAPPDATA'] ?? join(deps.homeDir, 'AppData', 'Local'), 'Keil_v5', 'UV4', 'UV4.exe')
}

function trustedPath(projectRoot: string, deps: BindingDependencies): string[] {
  return (deps.env['PATH'] ?? '').split(delimiter).flatMap(value => {
    const path = value.trim()
    if (!isAbsolute(path) || /^[\\/]{2}/u.test(path) || within(projectRoot, path)) return []
    try {
      const resolved = realpathSync.native(path)
      return within(projectRoot, resolved) || !lstatSync(resolved).isDirectory() ? [] : [resolved]
    } catch {
      return []
    }
  })
}

type NativeBackend = 'cmake-project' | 'iar-project'

function nativeExecutablePaths(root: string, entryType: NativeBackend, deps: BindingDependencies): string[] {
  const iar = entryType === 'iar-project'
  const name = iar ? 'IarBuild.exe' : 'cmake.exe'
  const configured = deps.env[iar ? 'MCU_BUILD_IAR' : 'MCU_BUILD_CMAKE']?.trim()
  const paths = configured ? [configured] : trustedPath(root, deps).map(path => join(path, name))
  if (!configured) {
    if (iar) {
      // Support installations outside Program Files, following embed-ai-tool's discovery strategy.
      for (const directory of [deps.env['IAR_ROOT']?.trim(), deps.env['EWARM_ROOT']?.trim()]) {
        if (directory && isAbsolute(directory)) paths.push(join(directory, 'common', 'bin', name))
      }
      const registered = deps.readIarRegistry()
      const displayName = new RegExp(IAR_DISPLAY_NAME, 'iu')
      if (Array.isArray(registered)) for (const entry of registered.slice(0, 32)) {
        if (!record(entry) || typeof entry.DisplayName !== 'string' || !displayName.test(entry.DisplayName)
          || typeof entry.InstallLocation !== 'string' || !isAbsolute(entry.InstallLocation)
          || (process.platform === 'win32' && !/^[A-Za-z]:[\\/]/u.test(entry.InstallLocation))
          || /[%*?"<>|\p{Cc}]/u.test(entry.InstallLocation)) continue
        paths.push(join(entry.InstallLocation, 'common', 'bin', name))
      }
    }
    for (const directory of new Set([deps.env['ProgramFiles'], deps.env['ProgramFiles(x86)']])) {
      if (directory === undefined || !isAbsolute(directory)) continue
      if (!iar) {
        paths.push(join(directory, 'CMake', 'bin', name))
        continue
      }
      for (const vendor of ['IAR Systems', 'IAR']) {
        const base = join(directory, vendor)
        try {
          if (!lstatSync(base, { throwIfNoEntry: false })?.isDirectory()) continue
          const installations = readdirSync(base, { withFileTypes: true })
            .filter(item => item.isDirectory()).sort((left, right) => left.name.localeCompare(right.name))
          for (const installation of installations.slice(0, 32)) {
            paths.push(join(base, installation.name, 'common', 'bin', name))
          }
        } catch {
          // A registered or PATH installation may still be usable.
        }
      }
    }
  }
  const unique = new Map<string, string>()
  for (const path of paths) {
    if (!isAbsolute(path) || /^[\\/]{2}/u.test(path) || within(root, path)
      || basename(path).toLowerCase() !== name.toLowerCase() || !deps.exists(path)) continue
    try {
      const actual = deps.canonicalExecutable(path)
      if (actual !== undefined && !within(root, actual) && !/^[\\/]{2}/u.test(actual)
        && basename(actual).toLowerCase() === name.toLowerCase()) unique.set(actual.toLowerCase(), actual)
    } catch {
      // The configured installation is unavailable.
    }
  }
  const found = [...unique.values()]
  return iar ? found : found.slice(0, 1)
}

export function findIarInstallations(projectRoot: string, overrides: Partial<BindingDependencies> = {}): string[] {
  return nativeExecutablePaths(realpathSync.native(projectRoot), 'iar-project', { ...defaultDependencies, ...overrides })
}

function resolveNativeBinding(
  input: { projectRoot: string; config: ProjectBuildConfig; selectedExecutable?: string },
  entryType: NativeBackend,
  deps: BindingDependencies,
): BindingResult {
  const iar = entryType === 'iar-project'
  try {
    const root = realpathSync.native(input.projectRoot)
    if (root !== resolve(input.projectRoot)) throw new Error('构建工程根必须使用普通目录的实际路径。')
    const cwd = projectPath(root, root, input.config.workdir)
    const entry = projectPath(root, root, input.config.entryPath)
    if (!lstatSync(cwd).isDirectory()) throw new Error('构建工作目录必须为普通目录。')
    if (dirname(entry) !== cwd) throw new Error('工程入口必须位于构建工作目录中。')
    let plan: NativeBuildPlan
    if (iar) {
      plan = iarBuildPlan(root, cwd, entry, input.config.target)
    } else {
      if (entry !== join(cwd, 'CMakeLists.txt')) throw new Error('CMake 入口必须是工作目录中的 CMakeLists.txt。')
      plan = cmakeBuildPlan(root, cwd, input.config.target)
    }
    const paths = nativeExecutablePaths(root, entryType, deps)
    const executablePath = input.selectedExecutable === undefined
      ? paths.length === 1 ? paths[0] : undefined
      : paths.find(path => path === input.selectedExecutable)
    if (executablePath === undefined) {
      const error = paths.length > 1 && input.selectedExecutable === undefined ? '请选择一个 IarBuild 安装版本。'
        : iar ? '请安装 IAR EWARM 或将 MCU_BUILD_IAR 指向可信的 IarBuild.exe。'
          : '请安装 CMake 或将 MCU_BUILD_CMAKE 指向可信的 cmake.exe。'
      return { ok: false, code: 'environment_missing', error }
    }
    let executable: ToolIdentity
    try {
      const size = deps.statSize(executablePath)
      const sha256 = deps.hashFile(executablePath)
      const version = iar ? deps.readIarVersion(executablePath) : deps.readVersion(executablePath, dirname(executablePath))
      if (!version || (!iar && !/^cmake version\b/iu.test(version))) throw new Error('构建工具版本不可读取。')
      executable = { path: executablePath, size, sha256, version }
    } catch {
      return { ok: false, code: 'environment_missing', error: '无法验证构建工具身份 ' + executablePath }
    }
    const envValues: Record<string, string> = {}
    for (const name of ['SystemRoot', 'USERPROFILE']) {
      const value = deps.env[name]?.trim()
      if (value) envValues[name] = value
    }
    if (!iar) {
      const path = trustedPath(root, deps)
      if (path.length !== 0) envValues['PATH'] = path.join(delimiter)
      // Listing presets reads manifests without configuring or building the project.
      const list = deps.readCMakePresets(executablePath, cwd, envValues)
      assertCMakeListsPlan(list, plan)
      const checked = cmakeBuildPlan(root, cwd, input.config.target)
      if (JSON.stringify(checked) !== JSON.stringify(plan)) throw new Error('列出 CMake Preset 期间工程输入发生变化。')
    }
    if (deps.hashFile(executablePath) !== executable.sha256) {
      return { ok: false, code: 'environment_missing', error: '构建工具在准备期间发生变化。' }
    }
    return { ok: true, binding: { ...plan, cwd, executable, envValues } }
  } catch (error) {
    return { ok: false, code: 'project_config_error', error: error instanceof Error ? error.message : String(error) }
  }
}

export function resolveBuildBinding(
  input: { projectRoot: string; config: ProjectBuildConfig; selectedExecutable?: string },
  overrides: Partial<BindingDependencies> = {},
): BindingResult {
  const deps: BindingDependencies = { ...defaultDependencies, ...overrides }
  const { entryType } = input.config
  if (entryType === 'cmake-project' || entryType === 'iar-project') return resolveNativeBinding(input, entryType, deps)
  const isKeil = input.config.entryType === 'keil-project'
  const executablePath = isKeil ? keilPath(deps) : defaultMakePath(deps)
  if (isKeil && (!isAbsolute(executablePath) || basename(executablePath).toLowerCase() !== 'uv4.exe')) {
    return { ok: false, code: 'environment_missing', error: 'MCU_BUILD_UV4 必须是 UV4.exe 的绝对路径。' }
  }
  if (isKeil && input.selectedExecutable !== undefined && executablePath !== input.selectedExecutable) {
    return { ok: false, code: 'environment_missing', error: 'Keil UV4 绑定已变化，请重新准备构建。' }
  }
  if (!deps.exists(executablePath)) {
    return { ok: false, code: 'environment_missing', error: `build tool is missing: ${executablePath}` }
  }
  let size: number
  let sha256: string
  try {
    size = deps.statSize(executablePath)
    sha256 = deps.hashFile(executablePath)
  } catch {
    return { ok: false, code: 'environment_missing', error: `build tool is not readable: ${executablePath}` }
  }
  const version = isKeil ? deps.readKeilVersion(executablePath) : deps.readVersion(executablePath)
  if (version === undefined || version === '') {
    return { ok: false, code: 'environment_missing', error: `build tool version cannot be read: ${executablePath}` }
  }
  const cwd = join(input.projectRoot, input.config.workdir)
  if (!deps.exists(cwd)) {
    return { ok: false, code: 'project_config_error', error: `build workdir is missing: ${cwd}` }
  }
  const envValues: Record<string, string> = {}
  for (const name of [isKeil ? 'USERPROFILE' : 'GCC_PATH', 'TEMP', 'TMP', 'SystemRoot']) {
    const value = deps.env[name]?.trim()
    if (value === undefined || value === '' || !ALLOWED_ENV_NAMES.has(name)) continue
    // MSYS Make 把变量拼进 shell 命令；反斜杠路径会被当成转义符吃掉。
    envValues[name] = name === 'GCC_PATH' ? value.replaceAll('\\', '/') : value
  }
  const binding = { executable: { path: executablePath, version, size, sha256 }, cwd, envValues }
  if (!isKeil) return { ok: true, binding: { ...binding, argv: ['-j1', input.config.target] } }
  try {
    const entry = resolveKeilBuildEntry(input.projectRoot, input.config)
    const argv = ['-r', basename(entry.inputFiles[0].path), '-t', input.config.target, '-j0']
    return { ok: true, binding: { ...binding, ...entry, argv } }
  } catch (error) {
    return { ok: false, code: 'project_config_error', error: error instanceof Error ? error.message : String(error) }
  }
}
