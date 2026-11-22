/**
 * 由工程配置与本机绑定拼出不可变构建配置快照，交给操作 Host 登记。
 *
 * 这里是 Main→Host 的唯一构建参数来源：renderer 永远不参与。
 * `configDigest` 由 Host 计算并在回执里返回，Main 不自行伪造。
 */
import { join } from 'node:path'
import type { ProjectBuildConfig } from './project-config.js'
import type { LocalBuildBinding } from './local-binding.js'
import type { BuildInputFile } from './native-build-paths.js'

export interface BuildConfigSnapshotInput {
  projectId: string
  projectRoot: string
  buildConfigId: string
  revision: number
  displayName: string
  entryType: ProjectBuildConfig['entryType']
  entryPath: string
  workdir: string
  target: string
  toolchain: ProjectBuildConfig['toolchain']
  projectConfigRevision: number
  executable: { path: string; version: string; size: number; sha256: string }
  argv: string[]
  configureArgv?: string[]
  outputDirectory?: string
  outputBasename?: string
  listingDirectory?: string
  inputFiles?: BuildInputFile[]
  cwd: string
  envWhitelist: { name: string; valueRef: string }[]
  writeScopes: string[]
  outputScopeTemplate: string
  externalRoots: string[]
  macros: string[]
}

export interface BuildSnapshotRequest {
  snapshot: BuildConfigSnapshotInput
  envValues: Record<string, string>
}

export interface BuildSnapshotOptions {
  externalRoots?: readonly string[]
  macros?: readonly string[]
}

/** 归档目录固定在工程内的 `.mcu-desktop/mcu/builds/<operationId>/output`。 */
export function outputScopeTemplateFor(projectRoot: string): string {
  return join(projectRoot, '.mcu-desktop', 'mcu', 'builds', '{operationId}', 'output')
}

export function createBuildSnapshot(input: {
  projectId: string
  projectRoot: string
  config: ProjectBuildConfig
  binding: LocalBuildBinding
  projectConfigRevision: number
  options?: BuildSnapshotOptions
}): BuildSnapshotRequest {
  const { projectId, projectRoot, config, binding, projectConfigRevision } = input
  const envValues: Record<string, string> = { ...binding.envValues }
  const envWhitelist = Object.keys(envValues).sort().map(name => ({ name, valueRef: `binding:${name.toUpperCase()}` }))
  return {
    snapshot: {
      projectId,
      projectRoot,
      buildConfigId: config.id,
      revision: config.revision,
      displayName: config.displayName,
      entryType: config.entryType,
      entryPath: config.entryPath,
      workdir: config.workdir,
      target: config.target,
      toolchain: config.toolchain,
      projectConfigRevision,
      executable: { ...binding.executable },
      argv: [...binding.argv],
      ...(binding.configureArgv === undefined ? {} : { configureArgv: [...binding.configureArgv] }),
      ...(binding.outputDirectory === undefined ? {} : { outputDirectory: binding.outputDirectory }),
      ...(binding.outputBasename === undefined ? {} : { outputBasename: binding.outputBasename }),
      ...(binding.listingDirectory === undefined ? {} : { listingDirectory: binding.listingDirectory }),
      ...(binding.inputFiles === undefined ? {} : { inputFiles: binding.inputFiles.map(file => ({ ...file })) }),
      cwd: binding.cwd,
      envWhitelist,
      writeScopes: [projectRoot],
      outputScopeTemplate: outputScopeTemplateFor(projectRoot),
      externalRoots: [...(input.options?.externalRoots ?? [])],
      macros: [...(input.options?.macros ?? [])],
    },
    envValues,
  }
}

/** `MCU_BUILD_EXTERNAL_ROOTS` 用分号分隔；空项忽略，保持登记顺序之外的稳定顺序。 */
export function parseExternalRoots(value: string | undefined): string[] {
  if (value === undefined) return []
  return [...new Set(value.split(';').map(entry => entry.trim()).filter(entry => entry !== ''))]
}

/** `MCU_BUILD_MACROS` 用逗号分隔的宏名；只作输入证据，不参与命令拼装。 */
export function parseMacros(value: string | undefined): string[] {
  if (value === undefined) return []
  return [...new Set(value.split(',').map(entry => entry.trim()).filter(entry => entry !== ''))]
}
