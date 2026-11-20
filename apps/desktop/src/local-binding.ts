/**
 * 本机绑定：把工程声明解析成本机可执行的 Make 命令与工具身份。
 *
 * 绑定只存在于本机，不写进共享的 `mcustudio.json`。登记时必须给出真实的
 * `size` 与 `sha256`：派发闸口用它们比对，工具被换过就阻塞，而不是“版本号相同就放行”。
 */
import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import type { ProjectBuildConfig } from './project-config.js'

export interface ToolIdentity {
  path: string
  version: string
  size: number
  sha256: string
}

export interface LocalBuildBinding {
  executable: ToolIdentity
  argv: string[]
  cwd: string
  /** 白名单变量的实际值；只经受信通道交给操作 Host，不落盘、不进计划。 */
  envValues: Record<string, string>
}

export interface BindingDependencies {
  exists(path: string): boolean
  statSize(path: string): number
  hashFile(path: string): string
  readVersion(path: string): string | undefined
  env: Record<string, string | undefined>
  homeDir: string
}

export type BindingResult =
  | { ok: true; binding: LocalBuildBinding }
  | { ok: false; code: 'environment_missing' | 'project_config_error'; error: string }

const ALLOWED_ENV_NAMES = new Set(['GCC_PATH', 'PATH', 'TEMP', 'TMP', 'SystemRoot', 'COMSPEC', 'HOME', 'USERPROFILE', 'NUMBER_OF_PROCESSORS'])

const defaultDependencies: BindingDependencies = {
  exists: path => existsSync(path),
  statSize: path => statSync(path).size,
  hashFile: path => createHash('sha256').update(readFileSync(path)).digest('hex'),
  readVersion: path => {
    try {
      const output = execFileSync(path, ['--version'], { encoding: 'utf8', timeout: 5_000, windowsHide: true })
      const line = output.split(/\r?\n/u).map(text => text.trim()).find(text => text !== '')
      return line === undefined ? undefined : line.slice(0, 64)
    } catch {
      return undefined
    }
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

export function resolveBuildBinding(
  input: { projectRoot: string; config: ProjectBuildConfig },
  overrides: Partial<BindingDependencies> = {},
): BindingResult {
  const deps: BindingDependencies = { ...defaultDependencies, ...overrides }
  const executablePath = defaultMakePath(deps)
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
  const version = deps.readVersion(executablePath)
  if (version === undefined || version === '') {
    return { ok: false, code: 'environment_missing', error: `build tool version cannot be read: ${executablePath}` }
  }
  const cwd = join(input.projectRoot, input.config.workdir)
  if (!deps.exists(cwd)) {
    return { ok: false, code: 'project_config_error', error: `build workdir is missing: ${cwd}` }
  }
  const envValues: Record<string, string> = {}
  for (const name of ['GCC_PATH', 'TEMP', 'TMP', 'SystemRoot']) {
    const value = deps.env[name]?.trim()
    if (value === undefined || value === '' || !ALLOWED_ENV_NAMES.has(name)) continue
    // MSYS Make 把变量拼进 shell 命令；反斜杠路径会被当成转义符吃掉。
    envValues[name] = name === 'GCC_PATH' ? value.replaceAll('\\', '/') : value
  }
  return {
    ok: true,
    binding: {
      executable: { path: executablePath, version, size, sha256 },
      argv: ['-j1', input.config.target],
      cwd,
      envValues,
    },
  }
}
