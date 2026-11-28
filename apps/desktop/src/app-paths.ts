import { mkdirSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { assertOwnedStateRoot, isPathInside, optionalAbsolutePath } from '@agent-desktop/agent-host/path-safety'

/** 桌面端所有可写路径的唯一来源。Electron profile 与应用数据根分开。 */
export interface AppPaths {
  readonly home: string
  readonly electronProfile: string
  readonly workspacesDir: string
  readonly workspacesIndex: string
  readonly projectRootsIndex: string
  readonly sessionStateDir: string
  readonly mcpTrustFile: string
  readonly permissionGrantsFile: string
  readonly projectResourceGrantsFile: string
  readonly settingsDocumentDir: string
  readonly knowledgeDir: string
  readonly knowledgeAssetsDir: string
  readonly draftsDir: string
  readonly credentialsDir: string
  readonly logsDir: string
  readonly embeddedSkillsDir: string
  readonly evidenceKeyDir: string
  readonly backupsDir: string
  readonly cacheDir: string
}

function userDataDirFromArgv(argv: readonly string[] | undefined): string | undefined {
  const prefix = '--user-data-dir='
  const value = argv?.find(argument => argument.startsWith(prefix))?.slice(prefix.length)
  return value === undefined || value === '' ? undefined : optionalAbsolutePath('--user-data-dir', value)
}

export function resolveAppPaths(input: {
  readonly appData: string
  readonly userHome?: string
  readonly env?: NodeJS.ProcessEnv
  readonly argv?: readonly string[]
}): AppPaths {
  const env = input.env ?? process.env
  const defaultProfile = join(resolve(input.appData), 'McuStudio Harness')
  // E2E 的临时 profile 必须由显式 --user-data-dir 决定，不能被继承的
  // MCU_ELECTRON_PROFILE 覆盖；生产环境仍保留环境变量优先。
  const electronProfile = env.MCU_DESKTOP_E2E === '1'
    ? userDataDirFromArgv(input.argv)
      ?? optionalAbsolutePath('MCU_ELECTRON_PROFILE', env.MCU_ELECTRON_PROFILE)
      ?? defaultProfile
    : optionalAbsolutePath('MCU_ELECTRON_PROFILE', env.MCU_ELECTRON_PROFILE)
      ?? userDataDirFromArgv(input.argv)
      ?? defaultProfile
  // E2E 通过 --user-data-dir 隔离 profile，并强制把 profile 作为本轮数据根；
  // 外部 MCUSTUDIO_HOME 不得把临时 profile 与实际数据根拆开。生产环境仍使用
  // MCUSTUDIO_HOME，默认 ~/.mcustudio-harness。
  const home = env.MCU_DESKTOP_E2E === '1'
    ? electronProfile
    : optionalAbsolutePath('MCUSTUDIO_HOME', env.MCUSTUDIO_HOME)
      ?? join(input.userHome ?? homedir(), '.mcustudio-harness')
  return {
    home,
    electronProfile,
    workspacesDir: join(home, 'workspaces'),
    workspacesIndex: join(home, 'workspaces.json'),
    projectRootsIndex: join(home, 'mcu-project-roots.json'),
    sessionStateDir: home,
    mcpTrustFile: join(home, 'mcp-trust.json'),
    permissionGrantsFile: join(home, 'permission-grants.json'),
    projectResourceGrantsFile: join(home, 'project-resource-grants.json'),
    settingsDocumentDir: home,
    knowledgeDir: join(home, 'knowledge'),
    knowledgeAssetsDir: join(home, 'knowledge', 'assets'),
    draftsDir: join(home, 'drafts'),
    credentialsDir: join(home, 'credentials'),
    logsDir: join(home, 'logs'),
    embeddedSkillsDir: join(home, 'embeddedskills'),
    evidenceKeyDir: join(home, 'secrets'),
    backupsDir: join(home, 'backups'),
    cacheDir: join(home, 'cache'),
  }
}

/** 工程根不能包含、也不能位于应用数据根或 Electron profile 内。 */
export function assertWorkspaceRootOutsideData(workspaceRoot: string, paths: AppPaths): void {
  if (isPathInside(workspaceRoot, paths.home) || isPathInside(paths.home, workspaceRoot)) {
    throw new Error('Workspace must not contain or be inside MCUSTUDIO_HOME')
  }
  if (isPathInside(workspaceRoot, paths.electronProfile) || isPathInside(paths.electronProfile, workspaceRoot)) {
    throw new Error('Workspace must not contain or be inside the Electron profile')
  }
}

/** 创建应用数据根、Electron profile、工作区状态根和日志目录；其余目录按需创建。 */
export function prepareAppPaths(paths: AppPaths): void {
  for (const path of [paths.home, paths.electronProfile, paths.workspacesDir, paths.logsDir]) {
    mkdirSync(path, { recursive: true })
  }
}

/** 新布局唯一的工作区状态根；旧 `<workspace>/.mcu-desktop` 不自动导入。 */
export function stateRootForWorkspace(paths: AppPaths, workspaceId: string): string {
  return join(paths.workspacesDir, workspaceId)
}

/**
 * 校验状态根归属：以解析后的应用数据根为锚，逐级核对 `workspaces` 和
 * `workspaceId`，拒绝任何一级的 junction/symlink 或重定向。
 * 目标尚未创建时仍核对已存在的父级，不能提前返回。
 */
export function assertWorkspaceStateRootOwned(paths: AppPaths, workspaceId: string): string {
  return assertOwnedStateRoot(paths.home, workspaceId)
}

/** 读取路径：新布局只使用 stateRoot，不自动回退旧目录。 */
export function readableWorkspaceStateRoot(input: {
  readonly paths: AppPaths
  readonly workspaceId: string
}): string {
  return assertWorkspaceStateRootOwned(input.paths, input.workspaceId)
}
