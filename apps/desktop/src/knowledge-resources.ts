/**
 * 打包后知识资源的默认环境（任务 4）。
 *
 * 安装包把受管运行时、执行器、本地 Schema 与三层 Skill 放在
 * `resources/knowledge/`（布局由同目录 `manifest.json` 声明）。Main 是唯一知道
 * `process.resourcesPath` 的进程，因此由它把入口、解释器、Skill 根和清单路径注入
 * Agent Host 环境；随包资源可用时默认启用知识能力，`MCU_KNOWLEDGE=0` 可显式关闭。
 *
 * 缺清单、清单无效或指向安装目录外时这里不注入任何变量（返回 `problem` 说明原因），
 * 启动和普通 Coding 保持原路径，知识调用按配置原因失败。
 */
import { existsSync, readFileSync, statSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { isPathInside } from '@agent-desktop/agent-host/path-safety'

/** 与 `scripts/knowledge-resources.ts` 的清单格式一致；Host/Main 只认这个版本。 */
const RESOURCE_FORMAT = 'mcu-desktop-knowledge-resources/0.1'

export interface PackagedKnowledgeResources {
  /** 注入 Host 的环境变量；已显式设置的值不会被覆盖。 */
  readonly env: Record<string, string>
  readonly problem?: string
}

/**
 * 会话是否启用知识能力。
 *
 * 随包知识资源可用时默认启用；显式 `MCU_KNOWLEDGE=0` 关闭，显式 `1` 始终启用。
 * 源码树开发没有随包资源时保持关闭，避免没有入口/运行时的环境误注册知识工具。
 */
export function knowledgeEnabledForSession(env: NodeJS.ProcessEnv, packaged: PackagedKnowledgeResources): boolean {
  const explicit = env['MCU_KNOWLEDGE']?.trim()
  if (explicit === '1') return true
  if (explicit === '0') return false
  return Object.keys(packaged.env).length > 0
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function insideProblem(root: string, candidate: string, label: string): string | undefined {
  try {
    return isPathInside(root, candidate) ? undefined : `packaged knowledge ${label} escapes the install directory: ${candidate}`
  } catch {
    return `packaged knowledge ${label} cannot be verified against the install directory: ${candidate}`
  }
}

function isFile(path: string): boolean {
  try {
    return existsSync(path) && statSync(path).isFile()
  } catch {
    return false
  }
}

function isDirectory(path: string): boolean {
  try {
    return existsSync(path) && statSync(path).isDirectory()
  } catch {
    return false
  }
}

function absoluteString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() !== '' ? value : undefined
}

/**
 * 读取安装目录里的知识资源清单并生成 Host 环境变量。
 *
 * @param resourcesPath Electron `process.resourcesPath`（安装目录 `resources/`）。
 * @param env 现有环境；已设置的非空值优先，允许用户覆盖。
 */
export function packagedKnowledgeEnvironment(resourcesPath: string, env: NodeJS.ProcessEnv): PackagedKnowledgeResources {
  const root = join(resourcesPath, 'knowledge')
  const manifestPath = join(root, 'manifest.json')
  if (!isFile(manifestPath)) {
    return { env: {}, problem: `packaged knowledge resources are missing: ${manifestPath}` }
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(readFileSync(manifestPath, 'utf8'))
  } catch (error) {
    return { env: {}, problem: `packaged knowledge manifest is not valid JSON: ${error instanceof Error ? error.message : String(error)}` }
  }
  if (!isRecord(parsed) || parsed['format'] !== RESOURCE_FORMAT) {
    return { env: {}, problem: `packaged knowledge manifest format must be ${RESOURCE_FORMAT}: ${manifestPath}` }
  }
  const entry = isRecord(parsed['entry']) ? absoluteString(parsed['entry']['path']) : undefined
  const python = isRecord(parsed['python']) ? absoluteString(parsed['python']['path']) : undefined
  const skills = isRecord(parsed['skills']) ? absoluteString(parsed['skills']['root']) : undefined
  if (entry === undefined || python === undefined || skills === undefined) {
    return { env: {}, problem: `packaged knowledge manifest lacks entry/python/skills paths: ${manifestPath}` }
  }
  const entryPath = resolve(root, entry)
  const pythonPath = resolve(root, python)
  const skillsRoot = resolve(root, skills)
  for (const [label, path] of [['entry', entryPath], ['python', pythonPath]] as const) {
    const problem = insideProblem(root, path, label)
    if (problem !== undefined) return { env: {}, problem }
    if (!isFile(path)) return { env: {}, problem: `packaged knowledge ${label} is missing: ${path}` }
  }
  const skillsProblem = insideProblem(root, skillsRoot, 'skills root')
  if (skillsProblem !== undefined) return { env: {}, problem: skillsProblem }
  if (!isDirectory(skillsRoot)) return { env: {}, problem: `packaged knowledge skills root is missing: ${skillsRoot}` }

  const defaults: Record<string, string> = {
    MCU_KNOWLEDGE_ENTRY: entryPath,
    MCU_KNOWLEDGE_PYTHON: pythonPath,
    MCU_KNOWLEDGE_SKILLS: skillsRoot,
    MCU_KNOWLEDGE_MANIFEST: manifestPath,
  }
  const injected: Record<string, string> = {}
  for (const [name, value] of Object.entries(defaults)) {
    if ((env[name] ?? '').trim() === '') injected[name] = value
  }
  return { env: injected }
}
