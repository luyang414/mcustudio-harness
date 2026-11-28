/** Pi 提示词模板（`.md` → `/name` 命令）的本地文件管理。Main 是唯一写入者。 */
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, dirname, join } from 'node:path'

export type PromptTemplateScope = 'global' | 'project'

export interface PromptTemplateView {
  name: string
  description: string
  argumentHint: string
  body: string
  scope: PromptTemplateScope
  path: string
}

export interface PromptTemplatesStatus {
  globalDir: string
  projectDir: string
  templates: readonly PromptTemplateView[]
  error?: string
}

const NAME_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/u
const MAX_TEMPLATE_BYTES = 128 * 1024

/** 全局目录跟随 Pi 的 agent 目录；项目目录固定在工作区 `.pi/prompts`。 */
export function promptTemplateDirs(workspaceRoot: string, agentDir?: string): { globalDir: string; projectDir: string } {
  const configured = process.env.MCU_PI_AGENT_DIR
  const piConfigured = process.env.PI_AGENT_DIR
  const root = agentDir !== undefined && agentDir.trim() !== '' ? agentDir
    : configured !== undefined && configured.trim() !== '' ? configured
      : piConfigured !== undefined && piConfigured.trim() !== '' ? piConfigured
        : join(homedir(), '.pi', 'agent')
  return { globalDir: join(root, 'prompts'), projectDir: join(workspaceRoot, '.pi', 'prompts') }
}

function unquote(value: string): string {
  const trimmed = value.trim()
  if (trimmed.length >= 2 && ((trimmed.startsWith('"') && trimmed.endsWith('"')) || (trimmed.startsWith("'") && trimmed.endsWith("'")))) {
    return trimmed.slice(1, -1)
  }
  return trimmed
}

function parseTemplate(text: string, path: string, scope: PromptTemplateScope): PromptTemplateView {
  const name = basename(path).replace(/\.md$/iu, '')
  let body = text.replace(/^\uFEFF/u, '')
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
  return { name, description, argumentHint, body, scope, path }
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
      templates.push(parseTemplate(readFileSync(path, 'utf8'), path, scope))
    }
    return { templates: templates.sort((left, right) => left.name.localeCompare(right.name)) }
  } catch (error) {
    return { templates: [], error: error instanceof Error ? error.message : String(error) }
  }
}

export function listPromptTemplates(workspaceRoot: string, agentDir?: string): PromptTemplatesStatus {
  const { globalDir, projectDir } = promptTemplateDirs(workspaceRoot, agentDir)
  const global = readDir(globalDir, 'global')
  const project = readDir(projectDir, 'project')
  return {
    globalDir,
    projectDir,
    templates: [...global.templates, ...project.templates],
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

function templateText(input: { description?: unknown; argumentHint?: unknown; body?: unknown }): string {
  const description = typeof input.description === 'string' ? input.description.replace(/[\r\n]+/gu, ' ').trim() : ''
  const argumentHint = typeof input.argumentHint === 'string' ? input.argumentHint.replace(/[\r\n]+/gu, ' ').trim() : ''
  const body = typeof input.body === 'string' ? input.body : ''
  if (Buffer.byteLength(body, 'utf8') > MAX_TEMPLATE_BYTES) throw new Error('模板正文超过 128 KiB。')
  const header = [
    ...(description === '' ? [] : [`description: ${description}`]),
    ...(argumentHint === '' ? [] : [`argument-hint: ${argumentHint}`]),
  ]
  return header.length === 0 ? body : `---\n${header.join('\n')}\n---\n${body}`
}

export function savePromptTemplate(
  scope: PromptTemplateScope,
  workspaceRoot: string,
  input: { name?: unknown; description?: unknown; argumentHint?: unknown; body?: unknown },
  agentDir?: string,
): PromptTemplatesStatus {
  const name = validateName(input.name)
  const dir = directoryFor(scope, workspaceRoot, agentDir)
  mkdirSync(dir, { recursive: true })
  const file = join(dir, `${name}.md`)
  const temporary = `${file}.tmp`
  writeFileSync(temporary, templateText(input), 'utf8')
  renameSync(temporary, file)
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
