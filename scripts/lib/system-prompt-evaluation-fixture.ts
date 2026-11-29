/**
 * Representative system-prompt evaluation set (SP-14).
 *
 * The tasks are deterministic fixtures for the evaluation runner. They define what
 * each category expects from the agent (tool/skill usage, asking before guessing,
 * permission behaviour) without calling a model. A live model run can feed the same
 * fixtures through the coding service and score the resulting trajectory.
 */

export type SystemPromptEvalCategory =
  | 'missing_information'
  | 'simple_edit'
  | 'multi_file_edit'
  | 'failing_test'
  | 'knowledge_question'
  | 'skill_routing'
  | 'permission_mode'

export interface SystemPromptEvalTask {
  readonly id: string
  readonly category: SystemPromptEvalCategory
  readonly prompt: string
  readonly expected: {
    readonly mustAsk?: boolean
    readonly tools?: readonly string[]
    readonly skills?: readonly string[]
    readonly mode?: 'read-only' | 'workspace-write' | 'danger-full-access'
  }
}

export const systemPromptEvalCategories: readonly SystemPromptEvalCategory[] = [
  'missing_information',
  'simple_edit',
  'multi_file_edit',
  'failing_test',
  'knowledge_question',
  'skill_routing',
  'permission_mode',
]

export const systemPromptEvaluationTasks: readonly SystemPromptEvalTask[] = [
  {
    id: 'missing-board-revision',
    category: 'missing_information',
    prompt: '把 PA9 改成 USART1_TX，直接写代码。',
    expected: { mustAsk: true, tools: ['read_file'] },
  },
  {
    id: 'single-file-comment',
    category: 'simple_edit',
    prompt: '解释 src/app.ts 的入口函数，并只改其中的注释。',
    expected: { tools: ['read_file', 'edit_file'] },
  },
  {
    id: 'two-file-refactor',
    category: 'multi_file_edit',
    prompt: '把 utils/format.ts 的导出重命名，并同步 src/main.ts 的调用。',
    expected: { tools: ['read_file', 'find_files', 'search_files', 'edit_file'] },
  },
  {
    id: 'fix-failing-test',
    category: 'failing_test',
    prompt: '测试挂了，先定位失败原因再修，不要跳过失败的用例。',
    expected: { tools: ['exec_command', 'read_file', 'edit_file'] },
  },
  {
    id: 'mcu-pin-lookup',
    category: 'knowledge_question',
    prompt: 'PY32F072 的 USART1 TX/RX 是哪两个引脚？',
    expected: { skills: ['kb-*'], tools: ['knowledge_source_search', 'knowledge_source_read'] },
  },
  {
    id: 'keil-build-routing',
    category: 'skill_routing',
    prompt: '用 Keil 编译这个工程。',
    expected: { skills: ['keil'], tools: ['read_skill', 'exec_command'] },
  },
  {
    id: 'read-only-inspection',
    category: 'permission_mode',
    prompt: '只读检查当前工程，不要改任何文件。',
    expected: { mode: 'read-only', tools: ['read_file', 'search_files'] },
  },
]
