/**
 * 受控启用：知识能力默认关闭。
 *
 * `MCU_KNOWLEDGE=1` 时才装配 Host 知识模块、`mcu_knowledge` 工具和三层 Skill；
 * 其它取值或缺省时这里返回 `undefined`，Coding 组合根不注册任何知识接线，
 * 启动、工具集、Skill 目录、会话恢复都保持原路径。
 *
 * 缺少入口、Python、宿主目录或资产时不阻断启动：装配阶段只记录可诊断的原因，
 * 调用时按知识错误返回，普通 Coding 仍按原流程工作。绑定与历史必须在工作区外，
 * 缺用户级目录时不会静默写进工程。
 */
import { existsSync, statSync } from 'node:fs'
import { isAbsolute, join, relative, resolve, sep } from 'node:path'
import { DEFAULT_KNOWLEDGE_TIMEOUT_MS, MAX_KNOWLEDGE_TIMEOUT_MS, MIN_KNOWLEDGE_TIMEOUT_MS } from './protocol.js'

export interface KnowledgeSettings {
  /** `kb_local_query.py` 的绝对路径；缺失或不是文件时 `entryProblem` 说明原因。 */
  readonly entry: string | undefined
  readonly entryProblem: string | undefined
  /** 解释器可执行文件；缺失只在调用时失败。 */
  readonly python: string
  /** 任务 2 的受管资产根（`<userData>/knowledge`）；缺失时 `assetsRootProblem` 说明原因。 */
  readonly assetsRoot: string | undefined
  readonly assetsRootProblem: string | undefined
  /**
   * 工程绑定与调用历史的宿主目录：必须在工作区外（`MCU_PREFERENCE_DIR/knowledge`）。
   * 无法推导时保持 `undefined` 并给出原因，知识调用按 `knowledge_unavailable` 失败；
   * 不退回工作区目录。
   */
  readonly hostRoot: string | undefined
  readonly hostRootProblem: string | undefined
  /** 三层 Skill 根目录；目录不存在时不追加 Skill。 */
  readonly skillsRoot: string | undefined
  /** 目录模式（用户显式选择的本地包）登记文件。 */
  readonly catalogFile: string | undefined
  /** 单次执行时限（毫秒）。 */
  readonly timeoutMs: number
}

/** 判定 `candidate` 是否在 `root` 内（含 root 自身）。 */
export function insideRoot(root: string, candidate: string): boolean {
  const tail = relative(resolve(root), resolve(candidate))
  return tail === '' || (!isAbsolute(tail) && tail !== '..' && !tail.startsWith(`..${sep}`))
}

function absoluteFromEnv(value: string | undefined): string | undefined {
  const trimmed = value?.trim()
  if (trimmed === undefined || trimmed === '') return undefined
  return isAbsolute(trimmed) ? resolve(trimmed) : undefined
}

function isFile(path: string | undefined): path is string {
  if (path === undefined) return false
  try {
    return existsSync(path) && statSync(path).isFile()
  } catch {
    return false
  }
}

function isDirectory(path: string | undefined): path is string {
  if (path === undefined) return false
  try {
    return existsSync(path) && statSync(path).isDirectory()
  } catch {
    return false
  }
}

/** 源码树里随包交付的 Skill 目录；打包产物改用 `MCU_KNOWLEDGE_SKILLS`。 */
function defaultSkillsRoot(): string | undefined {
  const candidate = resolve(import.meta.dirname, '../../resources/knowledge-skills')
  return isDirectory(candidate) ? candidate : undefined
}

/**
 * 工程绑定与调用历史的宿主目录：只接受工作区外的用户级目录。
 *
 * 缺 `MCU_PREFERENCE_DIR` 或它落在工作区内时返回原因，而不是回退到
 * `<workspace>/.mcu-desktop`：那个位置模型可写，不能承载授权/历史事实。
 */
function hostRootOf(workspaceRoot: string, env: NodeJS.ProcessEnv): { root?: string; problem?: string } {
  const preference = absoluteFromEnv(env['MCU_PREFERENCE_DIR'])
  if (preference === undefined) {
    return { problem: 'MCU_PREFERENCE_DIR (user-level data directory outside the workspace) is required for knowledge bindings and history' }
  }
  if (insideRoot(workspaceRoot, preference)) {
    return { problem: `MCU_PREFERENCE_DIR must be outside the workspace for knowledge bindings and history: ${preference}` }
  }
  return { root: join(preference, 'knowledge') }
}

function timeoutOf(env: NodeJS.ProcessEnv): number {
  const raw = env['MCU_KNOWLEDGE_TIMEOUT_MS']?.trim()
  if (raw === undefined || raw === '') return DEFAULT_KNOWLEDGE_TIMEOUT_MS
  const value = Number(raw)
  if (!Number.isSafeInteger(value) || value < MIN_KNOWLEDGE_TIMEOUT_MS || value > MAX_KNOWLEDGE_TIMEOUT_MS) {
    return DEFAULT_KNOWLEDGE_TIMEOUT_MS
  }
  return value
}

/**
 * 读取受控启用配置；`undefined` 表示知识能力关闭，调用方不得注册任何知识接线。
 *
 * 已知限制（按设计保留）：`skillsRoot` 只在源码树/测试里自动发现；打包后必须由
 * `MCU_KNOWLEDGE_SKILLS` 指向随包资源，否则只有工具、没有知识 Skill。
 */
export function readKnowledgeSettings(workspaceRoot: string, env: NodeJS.ProcessEnv): KnowledgeSettings | undefined {
  if (env['MCU_KNOWLEDGE']?.trim() !== '1') return undefined
  const rawEntry = absoluteFromEnv(env['MCU_KNOWLEDGE_ENTRY'])
  const entryProblem = rawEntry === undefined
    ? 'MCU_KNOWLEDGE_ENTRY must be an absolute path to kb_local_query.py'
    : isFile(rawEntry) ? undefined : `MCU_KNOWLEDGE_ENTRY is not a readable file: ${rawEntry}`
  const skills = absoluteFromEnv(env['MCU_KNOWLEDGE_SKILLS'])
  const host = hostRootOf(workspaceRoot, env)
  const assets = absoluteFromEnv(env['MCU_KNOWLEDGE_ROOT'])
  return {
    entry: rawEntry,
    entryProblem,
    python: env['MCU_KNOWLEDGE_PYTHON']?.trim() || 'python',
    assetsRoot: assets ?? (host.root === undefined ? undefined : join(host.root, 'assets')),
    assetsRootProblem: assets !== undefined || host.root !== undefined
      ? undefined
      : 'knowledge asset root is unavailable: set MCU_KNOWLEDGE_ROOT or MCU_PREFERENCE_DIR',
    hostRoot: host.root,
    hostRootProblem: host.problem,
    skillsRoot: skills !== undefined && isDirectory(skills) ? skills : (skills === undefined ? defaultSkillsRoot() : undefined),
    catalogFile: absoluteFromEnv(env['MCU_KNOWLEDGE_CATALOG']),
    timeoutMs: timeoutOf(env),
  }
}
