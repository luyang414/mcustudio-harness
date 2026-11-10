import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { assert, assertIncludes, report, step } from '../harness/assert.ts'
import { captureExtension, type CapturedPayload } from '../harness/capture.ts'
import { repoRoot } from '../harness/env.ts'
import { createCommandGoProvider } from '../harness/provider.ts'
import { Recorder } from '../harness/recorder.ts'
import { openSession, runtimeRoot } from '../harness/session.ts'

const root = join(runtimeRoot, 'work-m0-01')
const evidenceDir = join(repoRoot, 'poc/m0/m0-01/evidence')
mkdirSync(evidenceDir, { recursive: true })

function safePath(relative: string): string {
  const target = resolve(root, relative)
  if (!target.startsWith(resolve(root))) throw new Error(`path escapes workspace: ${relative}`)
  return target
}

function tool(name: string, description: string, snippet: string, properties: Record<string, unknown>, run: (args: Record<string, string>) => string) {
  return {
    name,
    label: name,
    description,
    promptSnippet: snippet,
    parameters: { type: 'object', properties, required: Object.keys(properties), additionalProperties: false } as never,
    async execute(_id: string, params: Record<string, string>) {
      return { content: [{ type: 'text' as const, text: run(params) }], details: {} }
    },
  }
}

const kbSearch = tool('kb_search', 'Search the internal chip knowledge base.', 'kb_search(query) - search chip docs', { query: { type: 'string' } }, (args) => {
  return `doc=AN-0042 boot-sequence: 上电后先释放 NRST，再等待 5ms 让 HSE 稳定；bootloader 检查 BOOT0 电平。query=${args.query}`
})

const fileWrite = tool('artifact_write', 'Write a text file inside the workspace.', 'artifact_write(path, content) - write file', { path: { type: 'string' }, content: { type: 'string' } }, (args) => {
  const target = safePath(args.path)
  mkdirSync(dirname(target), { recursive: true })
  writeFileSync(target, args.content, 'utf8')
  return `written ${args.path} (${args.content.length} chars)`
})

const docOutline = tool('doc_outline', 'Produce a document outline.', 'doc_outline(title) - outline', { title: { type: 'string' } }, (args) => `1. 概述\n2. ${args.title} 的关键步骤\n3. 风险与回滚`)

const docSection = tool('doc_section', 'Draft one section body.', 'doc_section(title, body) - section', { title: { type: 'string' }, body: { type: 'string' } }, (args) => `## ${args.title}\n${args.body}`)

const repoRead = tool('repo_read', 'Read a file inside the workspace.', 'repo_read(path) - read file', { path: { type: 'string' } }, (args) => readFileSync(safePath(args.path), 'utf8'))

const repoPatch = tool('repo_patch', 'Replace one exact substring in a workspace file.', 'repo_patch(path, find, replace) - patch file', { path: { type: 'string' }, find: { type: 'string' }, replace: { type: 'string' } }, (args) => {
  const target = safePath(args.path)
  const before = readFileSync(target, 'utf8')
  if (!before.includes(args.find)) throw new Error(`substring not found: ${args.find}`)
  writeFileSync(target, before.replace(args.find, args.replace), 'utf8')
  return `patched ${args.path}`
})

const NEUTRAL_PROMPT = 'You are McuStudio Harness, a general task agent. Use the provided tools, then stop. Reply briefly.'

interface Scenario {
  id: string
  profile: string
  task: string
  tools: ReturnType<typeof tool>[]
  verify: () => void
}

const scenarios: Scenario[] = [
  {
    id: 'research',
    profile: 'research',
    task: '用 kb_search 查询 "boot sequence"，把查到的结论用 artifact_write 写入 findings.md（只写结论，不要寒暄），然后回复 DONE。',
    tools: [kbSearch, fileWrite],
    verify: () => {
      const text = readFileSync(join(root, 'findings.md'), 'utf8')
      assertIncludes(text, 'HSE', 'findings.md 内容')
      assertIncludes(text, 'BOOT0', 'findings.md 内容')
    },
  },
  {
    id: 'document',
    profile: 'document',
    task: '先用 doc_outline 生成 "HSE 起振排查" 的大纲，再把大纲与一段正文用 artifact_write 写入 doc.md，然后回复 DONE。',
    tools: [docOutline, docSection, fileWrite],
    verify: () => {
      const text = readFileSync(join(root, 'doc.md'), 'utf8')
      assertIncludes(text, 'HSE 起振排查', 'doc.md 内容')
      assert(text.length > 40, 'doc.md 太短')
    },
  },
  {
    id: 'coding',
    profile: 'coding',
    task: '用 repo_read 读取 src/main.c，再用 repo_patch 把 "delay(100)" 替换为 "delay_ms(100)"，然后回复 DONE。',
    tools: [repoRead, repoPatch],
    verify: () => {
      const text = readFileSync(join(root, 'src/main.c'), 'utf8')
      assertIncludes(text, 'delay_ms(100)', 'main.c 补丁结果')
      assert(!text.includes('delay(100)'), 'main.c 仍含旧调用')
    },
  },
]

mkdirSync(join(root, 'src'), { recursive: true })
writeFileSync(join(root, 'src/main.c'), 'void main(void) {\n  delay(100);\n}\n', 'utf8')

const { runtime, model } = await createCommandGoProvider()
const payloads: CapturedPayload[] = []
const summary: Array<Record<string, unknown>> = []

try {
  for (const scenario of scenarios) {
    await step(`scenario ${scenario.id}: completes with custom tools only`, async () => {
      const recorder = new Recorder(join(evidenceDir, `${scenario.id}.events.jsonl`))
      const session = await openSession({
        runtime,
        model,
        cwd: root,
        recorder,
        agentDirName: `m0-01-${scenario.id}`,
        systemPrompt: NEUTRAL_PROMPT,
        tools: scenario.tools.map((item) => item.name),
        customTools: scenario.tools,
        extensions: [captureExtension(payloads)],
      })
      try {
        await session.prompt(scenario.task)
        const active = session.getActiveToolNames()
        for (const forbidden of ['write', 'edit', 'bash']) {
          assert(!active.includes(forbidden), `forbidden tool active: ${forbidden}`)
        }
        scenario.verify()
        const payload = payloads.at(-1)
        assert(payload, 'no captured payload')
        assert(!payload.tools.includes('write'), 'schema leaked write')
        assert(!payload.system.includes('coding assistant'), 'neutral prompt still contains coding preamble')
        summary.push({
          id: scenario.id,
          tools: active,
          modelCalls: payloads.filter((item) => item.firstUserText.length > 0).length,
          promptChars: payload.system.length,
        })
      } finally {
        session.dispose()
      }
    })
  }

  await step('interference check: default system prompt is coding-oriented', async () => {
    const recorder = new Recorder(join(evidenceDir, 'baseline.events.jsonl'))
    const session = await openSession({
      runtime,
      model,
      cwd: root,
      recorder,
      agentDirName: 'm0-01-baseline',
      noTools: 'builtin',
      extensions: [captureExtension(payloads)],
    })
    try {
      await session.prompt('Reply with OK.')
      const payload = payloads.at(-1)
      assert(payload, 'no captured payload')
      assertIncludes(payload.system, 'coding assistant', '默认提示词干扰项')
      writeFileSync(join(evidenceDir, 'baseline-system.txt'), payload.system, 'utf8')
    } finally {
      session.dispose()
    }
  })

  writeFileSync(join(evidenceDir, 'scenarios.json'), `${JSON.stringify(summary, null, 2)}\n`, 'utf8')
  report(true)
} catch (error) {
  console.error(error)
  report(false)
}
