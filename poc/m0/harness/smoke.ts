import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { assert, assertIncludes, report, step } from './assert.ts'
import { repoRoot } from './env.ts'
import { createCommandGoProvider } from './provider.ts'
import { Recorder } from './recorder.ts'
import { openSession, runtimeRoot } from './session.ts'

const cwd = join(runtimeRoot, 'work-smoke')
mkdirSync(cwd, { recursive: true })

const recorder = new Recorder(join(repoRoot, 'poc/m0/harness/evidence/smoke.events.jsonl'))
const { runtime, model } = await createCommandGoProvider()

const session = await openSession({
  runtime,
  model,
  cwd,
  recorder,
  noTools: 'builtin',
  customTools: [
    {
      name: 'echo_value',
      label: 'Echo',
      description: 'Echo back the given integer value.',
      promptSnippet: 'echo_value(value: number) - echo an integer',
      parameters: {
        type: 'object',
        properties: { value: { type: 'number', description: 'integer to echo' } },
        required: ['value'],
        additionalProperties: false,
      } as never,
      async execute(_id: string, params: { value: number }) {
        return { content: [{ type: 'text' as const, text: `echo:${params.value}` }], details: {} }
      },
    },
  ],
})

try {
  await step('real-model tool call', async () => {
    await session.prompt('Call the echo_value tool exactly once with value 42. Then reply with the single word DONE.')
    const text = session.getLastAssistantText() ?? ''
    assertIncludes(text, 'DONE', 'assistant reply')
    const executed = recorder.events.filter((event) => String(event.type).includes('tool_execution_end'))
    assert(executed.length >= 1, 'expected at least one tool_execution_end event')
    const serialized = JSON.stringify(recorder.events)
    assertIncludes(serialized, 'echo:42', 'tool result payload')
  })
  console.log(`events=${recorder.events.length} types=${[...new Set(recorder.types())].join('|')}`)
  report(true)
} catch (error) {
  console.error(error)
  report(false)
} finally {
  session.dispose()
}
