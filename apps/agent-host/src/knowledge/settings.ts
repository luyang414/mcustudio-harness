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
import { existsSync, readFileSync, statSync } from 'node:fs'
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
  /** 三层通用 Skill 根目录；目录不存在时不追加 Skill。 */
  readonly skillsRoot: string | undefined
  /** 项目知识库 Skill 根目录；每个子目录是一套独立的系列 Skill。目录不存在时不追加。 */
  readonly projectSkillsRoot: string | undefined
  /** 目录模式（用户显式选择的本地包）登记文件。 */
  readonly catalogFile: string | undefined
  /**
   * 随包资源清单声明的分发指纹（`mcu-desktop-knowledge-resources/0.1`）。
   * 存在时追加到执行档案，使历史重放同时核对受管运行时与依赖发行清单。
   */
  readonly distribution: KnowledgeDistribution | undefined
  /** 配置了 `MCU_KNOWLEDGE_MANIFEST` 但清单不可用时说明原因；知识调用失败关闭。 */
  readonly distributionProblem: string | undefined
  /** 单次执行时限（毫秒）。 */
  readonly timeoutMs: number
}

/** 随包资源分发身份：运行时发行物 + 固定依赖 + 执行器/Schema/Skill 的文件指纹。 */
export interface KnowledgeDistribution {
  readonly id: string
  readonly version: string
  readonly content_fingerprint: string
}

/** 与 `scripts/knowledge-resources.ts` 的清单格式一致。 */
const RESOURCE_FORMAT = 'mcu-desktop-knowledge-resources/0.1'
const SHA256_FIELD = /^sha256:[a-f0-9]{64}$/u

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

/** 源码树里随包交付的通用 Skill 目录；打包产物改用 `MCU_KNOWLEDGE_SKILLS`。 */
function defaultSkillsRoot(): string | undefined {
  const candidate = resolve(import.meta.dirname, '../../resources/knowledge-skills')
  return isDirectory(candidate) ? candidate : undefined
}

/** 项目内软件管理的知识库 Skill 根；外部安装时用 `MCU_KNOWLEDGE_PROJECT_SKILLS` 覆盖。 */
function defaultProjectSkillsRoot(workspaceRoot: string): string | undefined {
  const candidate = resolve(workspaceRoot, '.agent')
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

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/**
 * 读取随包资源清单的分发身份。
 *
 * 清单是安装目录里的唯一布局与指纹来源（见 `scripts/knowledge-resources.ts`）。
 * 未配置 `MCU_KNOWLEDGE_MANIFEST`（源码树开发）时没有分发指纹，保持原执行档案；
 * 配置了但不可用时失败关闭，避免历史重放漏校验运行时与依赖。
 */
function distributionOf(env: NodeJS.ProcessEnv): { distribution?: KnowledgeDistribution; problem?: string } {
  const path = absoluteFromEnv(env['MCU_KNOWLEDGE_MANIFEST'])
  if (path === undefined) {
    const configured = env['MCU_KNOWLEDGE_MANIFEST']?.trim()
    if (configured !== undefined && configured !== '') {
      return { problem: `MCU_KNOWLEDGE_MANIFEST must be an absolute path to the packaged knowledge manifest: ${configured}` }
    }
    return {}
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(readFileSync(path, 'utf8'))
  } catch (error) {
    return { problem: `packaged knowledge manifest is unreadable: ${path}: ${error instanceof Error ? error.message : String(error)}` }
  }
  if (!isRecord(parsed) || parsed['format'] !== RESOURCE_FORMAT) {
    return { problem: `packaged knowledge manifest must declare format ${RESOURCE_FORMAT}: ${path}` }
  }
  const id = parsed['id']
  const version = parsed['version']
  const fingerprints = parsed['fingerprints']
  const fingerprint = isRecord(fingerprints) ? fingerprints['runtime'] : undefined
  if (typeof id !== 'string' || id === '' || typeof version !== 'string' || version === '') {
    return { problem: `packaged knowledge manifest must declare id and version: ${path}` }
  }
  if (typeof fingerprint !== 'string' || !SHA256_FIELD.test(fingerprint)) {
    return { problem: `packaged knowledge manifest must declare fingerprints.runtime as "sha256:<hex>": ${path}` }
  }
  return { distribution: { id, version, content_fingerprint: fingerprint } }
}

/**
 * 读取受控启用配置；`undefined` 表示知识能力关闭，调用方不得注册任何知识接线。
 *
 * `skillsRoot` 缺省时按源码树 `resources/knowledge-skills` 发现；打包后由 Main 按安装
 * 目录清单注入 `MCU_KNOWLEDGE_SKILLS`（见 `apps/desktop/src/knowledge-resources.ts`），
 * 未注入时只有工具、没有知识 Skill，启动与普通 Coding 不受影响。
 */
export function readKnowledgeSettings(workspaceRoot: string, env: NodeJS.ProcessEnv): KnowledgeSettings | undefined {
  if (env['MCU_KNOWLEDGE']?.trim() !== '1') return undefined
  const rawEntry = absoluteFromEnv(env['MCU_KNOWLEDGE_ENTRY'])
  const entryProblem = rawEntry === undefined
    ? 'MCU_KNOWLEDGE_ENTRY must be an absolute path to kb_local_query.py'
    : isFile(rawEntry) ? undefined : `MCU_KNOWLEDGE_ENTRY is not a readable file: ${rawEntry}`
  const skills = absoluteFromEnv(env['MCU_KNOWLEDGE_SKILLS'])
  const projectSkills = absoluteFromEnv(env['MCU_KNOWLEDGE_PROJECT_SKILLS'])
  const host = hostRootOf(workspaceRoot, env)
  const assets = absoluteFromEnv(env['MCU_KNOWLEDGE_ROOT'])
  const distribution = distributionOf(env)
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
    projectSkillsRoot: projectSkills !== undefined && isDirectory(projectSkills)
      ? projectSkills
      : (projectSkills === undefined ? defaultProjectSkillsRoot(workspaceRoot) : undefined),
    catalogFile: absoluteFromEnv(env['MCU_KNOWLEDGE_CATALOG']),
    distribution: distribution.distribution,
    distributionProblem: distribution.problem,
    timeoutMs: timeoutOf(env),
  }
}
