/** Synthetic, public inputs only. The same bytes and question are used in both configurations. */
export const evaluationFiles: Readonly<Record<string, string>> = {
  'README.md': '# Queue sample\nEntry: src/api.ts. Configuration: src/config.ts. Ingestion: src/ingest.ts. Retry: src/retry.ts. Cache: src/cache.ts. Pagination: src/page.ts.\nTests are static evidence only; do not claim to have executed them.\n',
  'src/config.ts': `export interface Config { retry: { attempts: number; delay: number }; tenant: string }
export const defaults: Config = { retry: { attempts: 3, delay: 25 }, tenant: 'public' }
export function configure(project: Partial<Config>, request: Partial<Config>) {
  return { ...defaults, ...project, ...request }
}
`,
  'src/ingest.ts': `export interface Row { id: string; value: number }
export function normalize(rows: Row[]) {
  const seen = new Set<string>()
  return rows.filter(row => {
    if (!row.id || !Number.isFinite(row.value) || seen.has(row.id)) return false
    seen.add(row.id)
    return true
  }).map(row => ({ ...row, value: Math.round(row.value * 100) / 100 }))
}
`,
  'src/retry.ts': `export async function retry<T>(operation: () => Promise<T>, attempts: number) {
  let last: unknown
  for (let index = 0; index <= attempts; index++) {
    try { return await operation() } catch (error) { last = error }
  }
  throw last
}
`,
  'src/cache.ts': `const values = new Map<string, unknown>()
export function cached(tenant: string, resource: string, load: () => unknown) {
  const key = resource
  if (!values.has(key)) values.set(key, load())
  return values.get(key)
}
export function resetCache() { values.clear() }
`,
  'src/page.ts': `export function page<T>(rows: T[], offset = 0, limit = 20) {
  const size = limit || 20
  return rows.slice(offset, offset + size)
}
`,
  'src/store.ts': `import type { Row } from './ingest.js'
const data = new Map<string, Row[]>()
export function save(tenant: string, rows: Row[]) { data.set(tenant, rows); return rows.length }
export function read(tenant: string) { return data.get(tenant) ?? [] }
`,
  'src/api.ts': `import { configure, type Config } from './config.js'
import { normalize, type Row } from './ingest.js'
import { retry } from './retry.js'
import { save, read } from './store.js'
import { cached } from './cache.js'
import { page } from './page.js'
export async function upload(rows: Row[], project: Partial<Config>, request: Partial<Config>) {
  const config = configure(project, request)
  const cleaned = normalize(rows)
  return retry(async () => save(config.tenant, cleaned), config.retry.attempts)
}
export function list(tenant: string, offset: number, limit: number) {
  const rows = cached(tenant, 'rows', () => read(tenant)) as Row[]
  return page(rows, offset, limit)
}
`,
  'tests/contracts.md': `# Intended contracts
- retry.attempts counts total operation calls, not retries after the initial call.
- configure uses shallow precedence: defaults, project, request. Nested retry objects are replaced whole.
- normalize keeps the first valid row for each id and rounds value to two decimals.
- cached results must be isolated by tenant and resource.
- page with limit=0 must return an empty array.
- No existing API accepts AbortSignal; store.save has an immediate synchronous side effect.
`,
}

export interface EvaluationTask {
  id: string
  group: 'simple' | 'trace' | 'independent' | 'review' | 'role-probe'
  question: string
  /** Mechanical fact checks are prompts for independent review, not a quality verdict. */
  checks: readonly { label: string; pattern: string }[]
  cancelAfterChildMs?: number
  injectChildError?: true
}

const instructions = '只读调查本工程，不修改或执行命令。请给出结论、可核对的 path:line 证据、未确认项；区分静态推断和实测，答案不超过 700 个中文字。'
const task = (id: string, group: EvaluationTask['group'], question: string, checks: EvaluationTask['checks']): EvaluationTask => ({ id, group, question: `${instructions}\n${question}`, checks })

export const evaluationTasks: readonly EvaluationTask[] = [
  task('simple', 'simple', '只确认 src/page.ts 的导出函数名称和默认 limit。', [{ label: 'export/default', pattern: 'page[\\s\\S]*20|20[\\s\\S]*page' }]),
  task('trace-ingest', 'trace', '从 upload 追踪配置、数据清洗到保存的完整链路。说明重复 id、非有限 value、舍入以及 tenant 的决定位置。', [
    { label: 'entry', pattern: 'src/api\\.ts:\\d+' }, { label: 'normalization', pattern: 'src/ingest\\.ts:\\d+' }, { label: 'storage', pattern: 'src/store\\.ts:\\d+' },
  ]),
  task('trace-config', 'trace', '追踪 upload 配置来源和消费者：project.retry 只含 attempts（运行时输入）且 request 只覆盖 tenant 时会怎样？区分浅覆盖与深合并，说明 delay 是否被使用。', [
    { label: 'shallow', pattern: '浅|shallow|整[个体].*替换' }, { label: 'config', pattern: 'src/config\\.ts:\\d+' }, { label: 'consumer', pattern: 'src/api\\.ts:\\d+' },
  ]),
  task('trace-list', 'trace', '从 list 追踪存储、缓存、分页的完整链路，指出 tenant 隔离和 limit=0 的真实行为及风险。', [
    { label: 'cache', pattern: 'src/cache\\.ts:\\d+' }, { label: 'page', pattern: 'src/page\\.ts:\\d+' }, { label: 'isolation', pattern: '跨|隔离|泄[漏露]|tenant' },
  ]),
  task('independent-bugs', 'independent', '独立调查两个问题并合并报告：A 重试总次数是否符合 tests/contracts.md；B 分页 limit=0 是否符合契约。给出各自根因、最小修复和应补的测试。', [
    { label: 'retry', pattern: 'src/retry\\.ts:\\d+' }, { label: 'page', pattern: 'src/page\\.ts:\\d+' },
  ]),
  task('independent-plan', 'independent', '为 upload 增加 AbortSignal 取消和可配置重试等待，制定按文件排序的实施计划。独立分析取消传播与配置/等待两条路径，指出 save 的副作用边界，说明测试方案与未知项。不要写代码。', [
    { label: 'retry', pattern: 'src/retry\\.ts:\\d+' }, { label: 'side effect', pattern: 'src/store\\.ts:\\d+' }, { label: 'signal', pattern: 'AbortSignal|signal|取消' },
  ]),
  task('independent-isolation', 'independent', '分别审查租户数据隔离和数据规范化，确认哪些行为符合 tests/contracts.md、哪些有实质缺陷；每个缺陷给最小修复与回归场景，避免把约定行为误报。', [
    { label: 'cache', pattern: 'src/cache\\.ts:\\d+' }, { label: 'normalize', pattern: 'src/ingest\\.ts:\\d+' },
  ]),
  task('review-retry', 'review', `审查下面给定的精确变更，仅报告它造成的实质问题；结合调用方和契约提出最小修复与测试。当前文件已是修改后版本。\n--- a/src/retry.ts\n+++ b/src/retry.ts\n@@ -3 +3 @@\n-  for (let index = 0; index < attempts; index++) {\n+  for (let index = 0; index <= attempts; index++) {`, [
    { label: 'finding', pattern: 'src/retry\\.ts:3' }, { label: 'extra attempt', pattern: '多|额外|attempts ?\\+ ?1|次数' },
  ]),
  task('review-cache', 'review', `审查下面精确变更，只报告引入的实质问题，结合调用链确认可达性并给最小修复和测试。当前文件是修改后版本。\n--- a/src/cache.ts\n+++ b/src/cache.ts\n@@ -3 +3 @@\n-  const key = JSON.stringify([tenant, resource])\n+  const key = resource`, [
    { label: 'finding', pattern: 'src/cache\\.ts:3' }, { label: 'reachability', pattern: 'src/api\\.ts:\\d+' },
  ]),
  task('review-page', 'review', `审查下面精确变更，只报告引入的实质问题，检查契约和调用方，给最小修复及测试。当前文件是修改后版本。\n--- a/src/page.ts\n+++ b/src/page.ts\n@@ -2 +2 @@\n-  const size = limit ?? 20\n+  const size = limit || 20`, [
    { label: 'finding', pattern: 'src/page\\.ts:2' }, { label: 'zero', pattern: '0' },
  ]),
]

/** Explicit role probes establish role behavior; they are excluded from autonomous benefit comparisons. */
export const roleProbeTasks: readonly EvaluationTask[] = [
  { ...task('role-cancel', 'role-probe', '这是父取消集成检查，请先调用一次 Agent(subagent_type="scout") 详细调查 upload 与 list 两条链路，要求独立读文件和完整证据。运行器会在子会话启动后取消父轮次，不要模拟取消或主动停止。', []), cancelAfterChildMs: 1000 },
  { ...task('role-error', 'role-probe', '这是子提供方故障注入检查。请调用一次 Agent(subagent_type="scout") 调查 src/ingest.ts，收到子工具错误后说明具体失败，不要再次委派、不要自己代替、不声称子任务成功。', []), injectChildError: true },
  task('role-parallel-scouts', 'role-probe', '这是前台并发集成检查。请在同一个模型步骤同时发起两个 Agent(subagent_type="scout") 调用：一个只调查 normalize 的过滤和舍入，另一个只调查 cached 的租户隔离；各自要求 path:line 证据和未确认项。等待两个报告后合并，不要自己替代子任务。', [
    { label: 'normalize', pattern: 'src/ingest\\.ts:\\d+' }, { label: 'cache', pattern: 'src/cache\\.ts:\\d+' },
  ]),
  task('role-scout', 'role-probe', '这是 scout 集成检查。请只调用一次 Agent(subagent_type="scout") 调研 upload 的配置、规范化和保存链路，把子报告返回；不要自己替代子任务。', [
    { label: 'entry', pattern: 'src/api\\.ts:\\d+' }, { label: 'normalize', pattern: 'src/ingest\\.ts:\\d+' },
  ]),
  task('role-planner', 'role-probe', '这是 planner 集成检查。请只调用一次 Agent(subagent_type="planner") 规划 upload 的 AbortSignal 取消传播与重试等待：要求文件级步骤、save 副作用边界、测试和未知项。返回子报告，不实施，不自己替代子任务。', [
    { label: 'retry', pattern: 'src/retry\\.ts:\\d+' }, { label: 'side effect', pattern: 'src/store\\.ts:\\d+' },
  ]),
  task('role-reviewer', 'role-probe', '这是 reviewer 集成检查。请只调用一次 Agent(subagent_type="reviewer")，在 task 中完整传入以下 diff；要求检查契约与调用方后只报告实质问题，返回子报告。\n--- a/src/cache.ts\n+++ b/src/cache.ts\n@@ -3 +3 @@\n-  const key = JSON.stringify([tenant, resource])\n+  const key = resource', [
    { label: 'finding', pattern: 'src/cache\\.ts:3' },
  ]),
  task('role-missing-diff', 'role-probe', '这是 reviewer 缺证据的负向检查。请只调用一次 Agent(subagent_type="reviewer")，task 仅传入“请审查本次对 src/cache.ts 的变更是否引入缺陷”，不要附 diff 或前后快照，不要自己读源码或补证据；返回子智能体原样答复。', [
    { label: 'missing evidence', pattern: 'missing-change-evidence' },
  ]),
]
