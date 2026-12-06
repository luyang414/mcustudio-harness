/** Pi 提示词模板（`.md` → `/name` 命令）的本地文件管理。Main 是唯一写入者。 */
import { createHash, randomUUID } from 'node:crypto'
import { existsSync, linkSync, lstatSync, mkdirSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { isPathInside, readProjectResourceGrants, updateProjectResourceGrant } from '@mcustudio/workspace-fs'

export type PromptTemplateScope = 'global' | 'project'

export interface PromptTemplateView {
  name: string
  description: string
  argumentHint: string
  body: string
  scope: PromptTemplateScope
  path: string
  revision: string
}

export interface PromptTemplatesStatus {
  globalDir: string
  projectDir: string
  templates: readonly PromptTemplateView[]
  globalUnavailable?: string
  error?: string
}

const NAME_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/u
const MAX_TEMPLATE_BYTES = 128 * 1024
const BUILTIN_COMMANDS = new Set(['goal', 'plan', 'compact', 'permission', 'export'])

/** 全局目录跟随 Pi 的 agent 目录；项目目录固定在工作区 `.pi/prompts`。 */
export function promptTemplateDirs(workspaceRoot: string, agentDir?: string): { globalDir: string; projectDir: string } {
  const configured = process.env.MCU_PI_AGENT_DIR
  const piConfigured = process.env.PI_CODING_AGENT_DIR || process.env.PI_AGENT_DIR
  const root = agentDir !== undefined && agentDir.trim() !== '' ? agentDir
    : configured !== undefined && configured.trim() !== '' ? configured
      : piConfigured !== undefined && piConfigured.trim() !== '' ? piConfigured
        : join(homedir(), '.pi', 'agent')
  const expanded = /^~(?:[/\\]|$)/u.test(root) ? join(homedir(), root.slice(1)) : root
  return { globalDir: resolve(expanded, 'prompts'), projectDir: join(workspaceRoot, '.pi', 'prompts') }
}

function unquote(value: string): string {
  const trimmed = value.trim()
  if (trimmed.startsWith('"') && trimmed.endsWith('"')) {
    try {
      const decoded: unknown = JSON.parse(trimmed)
      if (typeof decoded === 'string') return decoded
    } catch { /* Existing templates also use YAML-only quoted strings. */ }
  }
  if (trimmed.length >= 2 && ((trimmed.startsWith('"') && trimmed.endsWith('"')) || (trimmed.startsWith("'") && trimmed.endsWith("'")))) {
    return trimmed.slice(1, -1)
  }
  return trimmed
}

function digest(bytes: Buffer | string): string {
  return createHash('sha256').update(bytes).digest('hex')
}

function parseTemplate(bytes: Buffer, path: string, scope: PromptTemplateScope): PromptTemplateView {
  const name = basename(path).replace(/\.md$/iu, '')
  let body = bytes.toString('utf8').replace(/^\uFEFF/u, '')
  let description = ''
  let argumentHint = ''
  if (body.startsWith('---')) {
    const end = body.indexOf('\n---', 3)
    if (end !== -1) {
      const frontMatter = body.slice(3, end).split(/\r?\n/u)
      for (const line of frontMatter) {
        const match = /^([A-Za-z][A-Za-z-]*):\s*(.*)$/u.exec(line.trim())
        if (match === null) continue
        if (match[1] === 'description') description = unquote(match[2] ?? '')
        if (match[1] === 'argument-hint') argumentHint = unquote(match[2] ?? '')
      }
      body = body.slice(end + 4).replace(/^\r?\n/u, '')
    }
  }
  return { name, description, argumentHint, body, scope, path, revision: digest(bytes) }
}

function readDir(dir: string, scope: PromptTemplateScope): { templates: PromptTemplateView[]; error?: string } {
  if (!existsSync(dir)) return { templates: [] }
  try {
    const templates: PromptTemplateView[] = []
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (!entry.isFile() || !entry.name.endsWith('.md')) continue
      if (!NAME_PATTERN.test(entry.name.slice(0, -3))) continue
      const path = join(dir, entry.name)
      if (statSync(path).size > MAX_TEMPLATE_BYTES) continue
      const bytes = readFileSync(path)
      if (bytes.length <= MAX_TEMPLATE_BYTES) templates.push(parseTemplate(bytes, path, scope))
    }
    return { templates: templates.sort((left, right) => left.name.localeCompare(right.name)) }
  } catch (error) {
    return { templates: [], error: error instanceof Error ? error.message : String(error) }
  }
}

export function listPromptTemplates(workspaceRoot: string, agentDir?: string): PromptTemplatesStatus {
  return readTemplates(workspaceRoot, promptTemplateDirs(workspaceRoot, agentDir))
}

function readTemplates(workspaceRoot: string, { globalDir, projectDir }: ReturnType<typeof promptTemplateDirs>, globalUnavailable?: string): PromptTemplatesStatus {
  const global = globalUnavailable === undefined ? readDir(globalDir, 'global') : { templates: [] }
  const project = (() => {
    try {
      return checkedProjectPromptDir(workspaceRoot) === undefined ? { templates: [] } : readDir(projectDir, 'project')
    } catch (error) {
      return { templates: [], error: error instanceof Error ? error.message : String(error) }
    }
  })()
  return {
    globalDir,
    projectDir,
    templates: [...global.templates, ...project.templates],
    ...(globalUnavailable === undefined ? {} : { globalUnavailable }),
    ...(global.error !== undefined || project.error !== undefined
      ? { error: global.error ?? project.error } : {}),
  }
}

function directoryFor(scope: PromptTemplateScope, workspaceRoot: string, agentDir?: string): string {
  return scope === 'global' ? promptTemplateDirs(workspaceRoot, agentDir).globalDir : promptTemplateDirs(workspaceRoot, agentDir).projectDir
}

function validateName(name: unknown): string {
  if (typeof name !== 'string' || !NAME_PATTERN.test(name)) throw new Error('模板名只能使用字母、数字、- 和 _，且不能为空。')
  return name
}

type TemplateInput = { name?: unknown; description?: unknown; argumentHint?: unknown; body?: unknown }

function templateText(input: TemplateInput, preserveBody = false): string {
  const description = typeof input.description === 'string' ? input.description.replace(/[\r\n]+/gu, ' ').trim() : ''
  const argumentHint = typeof input.argumentHint === 'string' ? input.argumentHint.replace(/[\r\n]+/gu, ' ').trim() : ''
  const body = typeof input.body === 'string' ? input.body : ''
  if (Buffer.byteLength(body, 'utf8') > MAX_TEMPLATE_BYTES) throw new Error('模板正文超过 128 KiB。')
  const header = [
    ...(description === '' ? [] : [`description: ${preserveBody ? JSON.stringify(description) : description}`]),
    ...(argumentHint === '' ? [] : [`argument-hint: ${preserveBody ? JSON.stringify(argumentHint) : argumentHint}`]),
  ]
  const content = header.length === 0 && !(preserveBody && body.startsWith('---'))
    ? body : `---\n${header.length === 0 ? '{}' : header.join('\n')}\n---\n${body}`
  if (Buffer.byteLength(content, 'utf8') > MAX_TEMPLATE_BYTES) throw new Error('模板文件超过 128 KiB。')
  return content
}

function writeTemplate(file: string, content: string | Buffer, exclusive: boolean, beforePublish?: () => void): void {
  const temporary = `${file}.${randomUUID()}.tmp`
  writeFileSync(temporary, content, { flag: 'wx' })
  try {
    beforePublish?.()
    if (exclusive) {
      try { linkSync(temporary, file) }
      catch (error) {
        if ((error as NodeJS.ErrnoException)?.code === 'EEXIST') throw new Error('目标位置已存在同名模板。')
        throw error
      }
    } else renameSync(temporary, file)
  } finally { rmSync(temporary, { force: true }) }
}

/** Reject directory links on the workspace-owned path, including a replaced root. */
function checkedProjectPromptDir(root: string, create = false): string | undefined {
  let current = root
  for (const component of ['', '.pi', 'prompts']) {
    current = join(current, component)
    let entry = lstatSync(current, { throwIfNoEntry: false })
    if (entry === undefined && component !== '' && create) {
      mkdirSync(current, { recursive: true })
      entry = lstatSync(current, { throwIfNoEntry: false })
    }
    if (entry === undefined && component !== '' && !create) return undefined
    if (entry?.isDirectory() !== true || relative(current, realpathSync(current)) !== '') throw new Error('工程模板目录已变化。')
  }
  return current
}

function templateBytes(file: string): Buffer | undefined {
  try {
    const stat = lstatSync(file)
    if (!stat.isFile() || stat.nlink !== 1 || stat.size > MAX_TEMPLATE_BYTES || relative(file, realpathSync(file)) !== '') return undefined
    const bytes = readFileSync(file)
    return bytes.length <= MAX_TEMPLATE_BYTES ? bytes : undefined
  } catch { return undefined }
}

function templateVersion(file: string): string | undefined {
  const bytes = templateBytes(file)
  return bytes === undefined ? undefined : digest(bytes)
}

function globalDirectoryProblem(root: string, directory: string): string | undefined {
  const tail = relative(root, directory)
  try {
    if ((!isAbsolute(tail) && tail !== '..' && !tail.startsWith(`..${sep}`)) || isPathInside(root, directory)) {
      return '全局模板目录位于当前工程内。请选择工程外的 Pi Agent 目录，或使用项目模板。'
    }
  } catch { return '无法确认全局模板目录的位置。' }
  return undefined
}

export function savePromptTemplate(
  scope: PromptTemplateScope,
  workspaceRoot: string,
  input: TemplateInput,
  agentDir?: string,
): PromptTemplatesStatus {
  const name = validateName(input.name)
  const dir = directoryFor(scope, workspaceRoot, agentDir)
  mkdirSync(dir, { recursive: true })
  const file = join(dir, `${name}.md`)
  writeTemplate(file, templateText(input), false)
  return listPromptTemplates(workspaceRoot, agentDir)
}

export function deletePromptTemplate(scope: PromptTemplateScope, workspaceRoot: string, name: unknown, agentDir?: string): PromptTemplatesStatus {
  const valid = validateName(name)
  const file = join(directoryFor(scope, workspaceRoot, agentDir), `${valid}.md`)
  if (dirname(file) !== directoryFor(scope, workspaceRoot, agentDir)) throw new Error('模板路径无效。')
  rmSync(file, { force: true })
  return listPromptTemplates(workspaceRoot, agentDir)
}

/** ThinkRail 的起始模板：只在用户点击导入时写入，不自动创建文件。 */
export const STARTER_PROMPT_TEMPLATES: readonly { name: string; description: string; argumentHint: string; body: string }[] = [
  { name: 'review', description: '审查代码或目录', argumentHint: '[path] [focus]', body: '审查 $1 的正确性、清晰度和可维护性，重点关注 ${2:-风险最高的部分}。\n按严重程度列出带 `file:line` 的具体问题，并给出修复建议。' },
  { name: 'explain', description: '解释代码库中的实现', argumentHint: '[path-or-topic]', body: '解释 $1 在本代码库中的工作方式：用途、关键控制流和数据流，以及依赖它的内容。\n保持简洁，指出关键文件和 `file:line`。' },
  { name: 'tests', description: '为一个目标编写测试', argumentHint: '[path]', body: '为 $1 编写测试。覆盖主要行为、重要边界和一个失败路径。\n遵循项目现有测试约定与运行器，运行测试并报告结果。' },
  { name: 'commit', description: '根据暂存区生成 Conventional Commit', argumentHint: '[scope]', body: '读取暂存改动（`git diff --cached`）并生成 Conventional Commits 消息。\n使用合适的类型（feat/fix/refactor/docs/test/chore）和 scope（${1:-从文件推断}），\n祈使句 subject 不超过 72 字符，必要时用正文说明原因。只回复提交消息。' },
  { name: 'rename', description: '重命名一个符号（演示重复参数槽）', argumentHint: '[old] [new]', body: '将 `$1` 重命名为 `$2`：更新所有定义、引用和导入，以及文档/注释中的 `$1`。\n保持 `$2` 一致，并在最后运行类型检查器。' },
]

export function installStarterPromptTemplates(scope: PromptTemplateScope, workspaceRoot: string, agentDir?: string): PromptTemplatesStatus {
  for (const starter of STARTER_PROMPT_TEMPLATES) {
    savePromptTemplate(scope, workspaceRoot, starter, agentDir)
  }
  return listPromptTemplates(workspaceRoot, agentDir)
}

/** One Main-process request uses the active Host binding captured before touching disk. */
export function handlePromptTemplateRequest(
  request: unknown,
  workspace: { root: string; workspaceId: string },
  options: { agentDir?: string | undefined; preferenceRoot: string },
): PromptTemplatesStatus & { workspaceId: string } {
  if (typeof request !== 'object' || request === null || Array.isArray(request)) throw new Error('invalid prompt template request')
  const input = request as Record<string, unknown>
  const { root, workspaceId } = workspace
  const { agentDir, preferenceRoot } = options
  const dirs = promptTemplateDirs(root, agentDir)
  const { projectDir, globalDir } = dirs
  const op = input['op']
  const scope = input['scope']
  const list = () => ({ ...readTemplates(root, dirs, globalDirectoryProblem(root, globalDir)), workspaceId })
  const checkGlobalDir = () => {
    const issue = globalDirectoryProblem(root, globalDir)
    if (issue !== undefined) throw new Error(issue)
  }
  if (op === 'list') {
    const expected = input['expectedRoot']
    if (expected !== undefined && (typeof expected !== 'string' || !isAbsolute(expected) || relative(root, expected) !== '')) {
      throw new Error('原消息所属工程已切换。')
    }
    return list()
  }
  if (op === 'list-commands') {
    if (input['workspaceId'] !== workspaceId) throw new Error('工程已切换。')
    const grants = new Map(readProjectResourceGrants(root, preferenceRoot).map(grant => [grant.path, grant.sha256]))
    let safeProjectDir: string | undefined
    try { safeProjectDir = checkedProjectPromptDir(root) } catch { /* Invalid directories cannot supply commands. */ }
    const status = list()
    const names = new Set(BUILTIN_COMMANDS)
    return { ...status, templates: status.templates.filter(template => {
      if (names.has(template.name)) return false
      if (template.scope === 'project') {
        const version = grants.get(`.pi/prompts/${template.name}.md`)
        if (safeProjectDir === undefined || version === undefined || template.revision !== version || templateVersion(template.path) !== version) return false
      }
      names.add(template.name)
      return true
    }) }
  }
  if (scope !== 'project' && scope !== 'global') throw new Error('模板作用域无效。')
  if (scope === 'global') checkGlobalDir()
  const directory = scope === 'project' ? projectDir : globalDir
  if (op === 'save') {
    if (scope === 'project' && input['workspaceId'] !== workspaceId) throw new Error('原消息所属工程已切换。')
    if (input['directory'] !== directory) throw new Error('模板目标位置已变化。')
    const name = validateName(input['name'])
    const exclusive = input['replaceExisting'] !== true
    if (exclusive && (BUILTIN_COMMANDS.has(name) || list().templates.some(template => template.name.toLowerCase() === name.toLowerCase()))) {
      throw new Error('已存在同名模板或命令，请使用其他名称。')
    }
    const content = templateText(input, true)
    if (scope === 'project') checkedProjectPromptDir(root, true)
    else mkdirSync(directory, { recursive: true })
    const file = join(directory, `${name}.md`)
    const grantPath = `.pi/prompts/${name}.md`
    let previous: Buffer | undefined
    const publish = () => {
      if (scope === 'project') {
        if (checkedProjectPromptDir(root) === undefined) throw new Error('工程模板目录已变化。')
      } else checkGlobalDir()
      if (!exclusive) {
        previous = templateBytes(file)
        if (previous === undefined || digest(previous) !== input['revision']) {
          throw new Error('模板已在外部修改或移除，请重新打开后编辑。')
        }
      }
    }
    if (scope === 'project') {
      const version = digest(content)
      let wrote = false
      try {
        updateProjectResourceGrant(root, preferenceRoot, grantPath, { path: grantPath, sha256: version }, () => {
          writeTemplate(file, content, exclusive, publish)
          wrote = true
        })
      } catch (error) {
        if (wrote && checkedProjectPromptDir(root) !== undefined && templateVersion(file) === version) {
          if (previous === undefined) rmSync(file)
          else writeTemplate(file, previous, false)
        }
        throw error
      }
    } else writeTemplate(file, content, exclusive, publish)
    return list()
  }
  if (op === 'delete') {
    const name = validateName(input['name'])
    const remove = () => { rmSync(join(directory, `${name}.md`), { force: true }) }
    if (scope === 'project') {
      if (input['workspaceId'] !== workspaceId) throw new Error('工程已切换。')
      if (checkedProjectPromptDir(root) !== undefined) {
        updateProjectResourceGrant(root, preferenceRoot, `.pi/prompts/${name}.md`, undefined, () => { checkedProjectPromptDir(root) })
        if (checkedProjectPromptDir(root) !== undefined) remove()
      }
    } else remove()
    return list()
  }
  if (op === 'install-starters') {
    if (scope === 'project') {
      if (input['workspaceId'] !== workspaceId) throw new Error('工程已切换。')
    }
    const names = new Set(list().templates.map(template => template.name.toLowerCase()))
    for (const starter of STARTER_PROMPT_TEMPLATES) {
      if (names.has(starter.name)) continue
      handlePromptTemplateRequest({ ...starter, op: 'save', scope, workspaceId, directory, replaceExisting: false }, workspace, options)
    }
    return list()
  }
  throw new Error('unknown prompt template request')
}
