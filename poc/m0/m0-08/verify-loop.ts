import { mkdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { assert, report, step } from '../harness/assert.ts'
import { repoRoot } from '../harness/env.ts'
import { createCommandGoProvider } from '../harness/provider.ts'
import { Recorder } from '../harness/recorder.ts'
import { openSession, runtimeRoot } from '../harness/session.ts'

const root = join(runtimeRoot, 'work-m0-08')
const evidenceDir = join(repoRoot, 'poc/m0/m0-08/evidence')
mkdirSync(root, { recursive: true })
mkdirSync(evidenceDir, { recursive: true })

const fileWrite = {
  name: 'file_write',
  label: 'File Write',
  description: 'Write a text file inside the workspace.',
  promptSnippet: 'file_write(path, content) - write file',
  parameters: {
    type: 'object',
    properties: { path: { type: 'string' }, content: { type: 'string' } },
    required: ['path', 'content'],
    additionalProperties: false,
  } as never,
  async execute(_id: string, params: { path: string; content: string }) {
    const target = resolve(root, params.path)
    assert(target.startsWith(resolve(root)), 'path escapes workspace')
    writeFileSync(target, params.content, 'utf8')
    return { content: [{ type: 'text' as const, text: `wrote ${params.path}` }], details: {} }
  },
}

interface RunState {
  status: 'running' | 'awaiting_user' | 'done' | 'failed'
  attempts: number
  continuations: number
  verifierRuns: number
}

function verifier(maxAttempts: number, alwaysFail: boolean, recorder: Recorder) {
  let state: RunState = { status: 'running', attempts: 0, continuations: 0, verifierRuns: 0 }
  let passedThisRun = false

  const extension = (pi: {
    on: (
      name: string,
      fn: (event: { entries?: unknown[] }) => unknown,
    ) => void
  }) => {
    pi.on('agent_before_settle', (event) => {
      if (passedThisRun || state.status !== 'running') {
        // 幂等守卫：同一 run 通过后不再重复执行
        recorder.record('verifier.skipped', { reason: 'already-decided' })
        return undefined
      }
      state.verifierRuns += 1
      state.attempts += 1
      const target = join(root, 'result.txt')
      const content = existsSync(target) ? readFileSync(target, 'utf8') : ''
      const passed = !alwaysFail && content.trim() === 'v2'
      recorder.record('verifier.completed', { attempt: state.attempts, passed, content })

      if (passed) {
        passedThisRun = true
        state.status = 'done'
        return undefined
      }
      if (state.attempts >= maxAttempts) {
        state.status = 'awaiting_user'
        recorder.record('verifier.exhausted', { attempts: state.attempts })
        return undefined
      }
      state.continuations += 1
      return {
        entries: [
          ...(event.entries ?? []),
          {
            type: 'custom_message',
            customType: 'repair-conditions',
            content: '验证未通过：result.txt 必须精确等于 v2。请用 file_write 覆盖写入 v2，不要写其他内容，然后停止。',
            display: false,
          },
        ],
        continue: true,
      }
    })
  }

  return { extension, get state() { return state } }
}

const { runtime, model } = await createCommandGoProvider()

try {
  await step('failed verification triggers one repair attempt, then passes', async () => {
    const recorder = new Recorder(join(evidenceDir, 'repair.events.jsonl'))
    const guard = verifier(3, false, recorder)
    const session = await openSession({
      runtime,
      model,
      cwd: root,
      recorder,
      agentDirName: 'm0-08-repair',
      noTools: 'builtin',
      customTools: [fileWrite],
      extensions: [guard.extension as never],
    })
    try {
      await session.prompt('Use file_write to create result.txt with content exactly: v1. Do not write v2.')
    } finally {
      session.dispose()
    }
    assert(guard.state.attempts >= 2, `expected >=2 verifier attempts, got ${guard.state.attempts}`)
    assert(guard.state.continuations === 1, `expected 1 continuation, got ${guard.state.continuations}`)
    assert(guard.state.status === 'done', `expected done, got ${guard.state.status}`)
    assert(readFileSync(join(root, 'result.txt'), 'utf8').trim() === 'v2', 'result.txt not repaired')
    assert(guard.state.verifierRuns === guard.state.attempts, 'verifier ran more than once per attempt')
  })

  await step('exhausted budget pauses as awaiting_user, never done', async () => {
    const recorder = new Recorder(join(evidenceDir, 'exhausted.events.jsonl'))
    const guard = verifier(1, true, recorder)
    const session = await openSession({
      runtime,
      model,
      cwd: root,
      recorder,
      agentDirName: 'm0-08-exhausted',
      noTools: 'builtin',
      customTools: [fileWrite],
      extensions: [guard.extension as never],
    })
    try {
      await session.prompt('Use file_write to create result.txt with content exactly: v1.')
    } finally {
      session.dispose()
    }
    assert(guard.state.status === 'awaiting_user', `expected awaiting_user, got ${guard.state.status}`)
    assert(guard.state.continuations === 0, 'must not request continuation after exhaustion')
  })

  report(true)
} catch (error) {
  console.error(error)
  report(false)
}
