import { createHash } from 'node:crypto'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { assert, report, step } from '../harness/assert.ts'
import { captureExtension, type CapturedPayload } from '../harness/capture.ts'
import { repoRoot } from '../harness/env.ts'
import { createCommandGoProvider } from '../harness/provider.ts'
import { Recorder } from '../harness/recorder.ts'
import { openSession, runtimeRoot } from '../harness/session.ts'

const cwd = join(runtimeRoot, 'work-m0-02')
const outDir = join(repoRoot, 'poc/m0/m0-02/evidence')
mkdirSync(cwd, { recursive: true })
mkdirSync(outDir, { recursive: true })

const SYSTEM_PROMPT = [
  'You are McuStudio Harness, a task agent for embedded engineers.',
  'Answer in one short sentence.',
  'Always end the answer with the marker PREFIX_OK.',
].join('\n')

function prefixBytes(payload: CapturedPayload): string {
  return JSON.stringify({ system: payload.system, tools: payload.tools, firstUser: payload.firstUserText })
}

function sha256(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex')
}

const { runtime, model } = await createCommandGoProvider()
const payloads: CapturedPayload[] = []

async function runOnce(agentDirName: string, systemPrompt: string, prompt: string): Promise<CapturedPayload> {
  const session = await openSession({
    runtime,
    model,
    cwd,
    recorder: new Recorder(),
    agentDirName,
    systemPrompt,
    noTools: 'builtin',
    extensions: [captureExtension(payloads)],
  })
  try {
    await session.prompt(prompt)
  } finally {
    session.dispose()
  }
  const payload = payloads.at(-1)
  assert(payload, 'no captured payload')
  return payload
}

try {
  await step('two sessions produce identical prefix bytes', async () => {
    const first = await runOnce('m0-02-a', SYSTEM_PROMPT, 'Say OK.')
    const second = await runOnce('m0-02-b', SYSTEM_PROMPT, 'Say OK.')
    const a = prefixBytes(first)
    const b = prefixBytes(second)
    writeFileSync(join(outDir, 'prefix-a.txt'), a, 'utf8')
    writeFileSync(join(outDir, 'prefix-b.txt'), b, 'utf8')
    writeFileSync(join(outDir, 'prefix.sha256'), `${sha256(a)}\n${sha256(b)}\n`, 'utf8')
    assert(a === b, `prefix bytes drifted: ${sha256(a)} != ${sha256(b)}`)
    assert(first.system.includes('Always end the answer with the marker PREFIX_OK.'), 'override not applied')
  })

  await step('negative control: inject timestamp into prefix -> hash differs', async () => {
    const drifted = await runOnce('m0-02-c', `${SYSTEM_PROMPT}\nSession started at ${new Date().toISOString()}.`, 'Say OK.')
    const base = prefixBytes(payloads[0])
    const changed = prefixBytes(drifted)
    writeFileSync(join(outDir, 'prefix-drift.txt'), changed, 'utf8')
    assert(base !== changed, 'drift was not detected')
  })

  console.log(`prefixHash=${sha256(prefixBytes(payloads[0]))}`)
  report(true)
} catch (error) {
  console.error(error)
  report(false)
}
