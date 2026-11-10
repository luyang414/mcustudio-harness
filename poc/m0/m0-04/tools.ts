import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { assert, report, step } from '../harness/assert.ts'
import { captureExtension, type CapturedPayload } from '../harness/capture.ts'
import { repoRoot } from '../harness/env.ts'
import { createCommandGoProvider } from '../harness/provider.ts'
import { Recorder } from '../harness/recorder.ts'
import { openSession, runtimeRoot } from '../harness/session.ts'

const cwd = join(runtimeRoot, 'work-m0-04')
mkdirSync(cwd, { recursive: true })

const kbSearch = {
  name: 'kb_search',
  label: 'KB Search',
  description: 'Search the chip knowledge base and return matching documents.',
  promptSnippet: 'kb_search(query: string) - search chip documents',
  parameters: {
    type: 'object',
    properties: { query: { type: 'string' } },
    required: ['query'],
    additionalProperties: false,
  } as never,
  async execute(_id: string, params: { query: string }) {
    return { content: [{ type: 'text' as const, text: `doc:boot-sequence ${params.query}` }], details: {} }
  },
}

const docOutline = {
  name: 'doc_outline',
  label: 'Doc Outline',
  description: 'Create an outline for a document.',
  promptSnippet: 'doc_outline(title: string) - create document outline',
  parameters: {
    type: 'object',
    properties: { title: { type: 'string' } },
    required: ['title'],
    additionalProperties: false,
  } as never,
  async execute(_id: string, params: { title: string }) {
    return { content: [{ type: 'text' as const, text: `outline:${params.title}` }], details: {} }
  },
}

const { runtime, model } = await createCommandGoProvider()
const recorder = new Recorder(join(repoRoot, 'poc/m0/m0-04/evidence/events.jsonl'))
const payloads: CapturedPayload[] = []

const session = await openSession({
  runtime,
  model,
  cwd,
  recorder,
  agentDirName: 'm0-04-full',
  tools: ['read', 'grep', 'find', 'ls', 'kb_search', 'doc_outline'],
  customTools: [kbSearch, docOutline],
  extensions: [captureExtension(payloads)],
})

try {
  await step('allowlist exposes builtin+custom, hides write/edit/bash', async () => {
    const active = session.getActiveToolNames()
    for (const name of ['read', 'grep', 'find', 'ls', 'kb_search', 'doc_outline']) {
      assert(active.includes(name), `expected active tool ${name}; got ${active.join(',')}`)
    }
    for (const name of ['write', 'edit', 'bash', 'apply_patch']) {
      assert(!active.includes(name), `forbidden tool ${name} is active`)
    }
  })

  await step('model-side tool schema matches allowlist', async () => {
    await session.prompt('Call kb_search with query "boot". Then reply with the single word DONE.')
    const payload = payloads.at(-1)
    assert(payload, 'no captured payload')
    assert(payload.tools.includes('kb_search'), `schema missing kb_search: ${payload.tools.join(',')}`)
    assert(payload.tools.includes('doc_outline'), 'schema missing doc_outline')
    assert(!payload.tools.includes('write'), 'schema leaked write')
    assert(!payload.tools.includes('bash'), 'schema leaked bash')
  })

  const negRecorder = new Recorder()
  const negativeSession = await openSession({
    runtime,
    model,
    cwd,
    recorder: negRecorder,
    agentDirName: 'm0-04-neg',
    tools: ['read'],
    customTools: [kbSearch, docOutline],
    extensions: [captureExtension(payloads)],
  })
  await step('negative control: read-only allowlist hides custom tools', async () => {
    assert(payloads.length > 0, 'no payload yet')
    await negativeSession.prompt('Call kb_search with query "boot". If the tool is unavailable, reply NO_TOOL.')
    const payload = payloads.at(-1)
    assert(payload, 'no captured payload')
    assert(!payload.tools.includes('kb_search'), 'kb_search leaked into read-only schema')
    assert(payload.tools.length === 1 && payload.tools[0] === 'read', `unexpected schema: ${payload.tools.join(',')}`)
    const called = negRecorder.types().filter((type) => type === 'tool_execution_start').length
    assert(called === 0, `negative session must not execute kb_search (tool executions=${called})`)
  })
  negativeSession.dispose()

  console.log('CONCLUSION: custom tool names participate in the tools allowlist; no _applyToolLoadout patch required.')
  report(true)
} catch (error) {
  console.error(error)
  report(false)
} finally {
  session.dispose()
}
