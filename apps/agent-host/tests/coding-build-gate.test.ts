import { copyFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { codingFixture } from './coding-fixture.ts'

const fixture = codingFixture()

it('blocks toolchain flashing after cleanup and accepts a subsequent successful rebuild', async () => {
  const root = fixture.temp()
  const tools = fixture.temp()
  const python = join(tools, process.platform === 'win32' ? 'python.exe' : 'python')
  copyFileSync(process.execPath, python)
  writeFileSync(join(root, 'Makefile'), 'all:\n\t@true\n', 'utf8')
  writeFileSync(join(root, 'keil_build.py'), "console.log(process.argv[2])\n", 'utf8')
  const call = (id: string, action: string) => ({
    toolCalls: [{ id, name: 'exec_command', arguments: {
      command: python, args: ['keil_build.py', action],
      sandboxMode: 'danger-full-access', justification: 'Run an isolated fixture process',
    } }],
  })
  const service = await fixture.open(root, [
    call('flash-before-build', 'flash'),
    call('clean', 'clean'),
    call('flash-after-clean', 'flash'),
    call('rebuild', 'rebuild'),
    call('flash-after-build', 'flash'),
    { text: 'Fixture finished.' },
  ])
  await service.start()
  const approved: string[] = []
  let settled = false
  const prompt = service.prompt('Build the current sources and run the fixture flash command.').finally(() => { settled = true })
  try {
    await expect.poll(() => {
      const pending = service.snapshot().pending[0]
      if (pending?.toolCallId !== undefined && service.decide(pending.id, 'approved')) approved.push(pending.toolCallId)
      return settled
    }, { timeout: 10_000 }).toBe(true)
    expect(await prompt).toBe(true)
    expect(approved).toEqual(['clean', 'rebuild', 'flash-after-build'])
    const calls = service.snapshot().coding?.toolCalls ?? []
    for (const id of ['flash-before-build', 'flash-after-clean']) {
      expect(calls.find(item => item.id === id)).toMatchObject({
        status: 'failed', result: expect.stringContaining('build_before_flash'),
      })
    }
    expect(calls.find(item => item.id === 'rebuild')).toMatchObject({ exitCode: 0 })
    expect(calls.find(item => item.id === 'flash-after-build')).toMatchObject({ exitCode: 0 })
  } finally {
    await service.abort()
    await prompt
  }
})
