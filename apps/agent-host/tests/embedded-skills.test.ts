import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve, sep } from 'node:path'
import { CommandExecutor } from '@agent-desktop/sandbox'
import { expect, it, vi } from 'vitest'
import { codingFixture } from './coding-fixture.js'
import { resolveEmbeddedPython } from '../src/embedded-python.js'

const fixture = codingFixture()

const bundledNames = [
  'altium-board-import', 'can-bus', 'eide', 'embedded-product-planning', 'esp-idf', 'firmware-workflow', 'gcc', 'iar',
  'instrument-control', 'jlink', 'keil', 'logic-analyzer', 'makefile', 'memory-analysis', 'modbus',
  'network-debug', 'openocd', 'platformio', 'probe-rs', 'pyocd', 'rtos-debug', 'serial',
  'static-analysis', 'terminal-session',
]

it.skipIf(process.platform !== 'win32')('keeps a named terminal process inside the Windows command Job until stopped', async ({ skip }) => {
  const root = fixture.temp()
  const python = await resolveEmbeddedPython({ path: process.env.PATH ?? '', workspace: root })
  if (python === undefined) return skip()
  const script = resolve(import.meta.dirname, '../resources/embeddedskills/terminal-session/scripts/terminal.py')
  const executor = new CommandExecutor(root, {
    allowlist: ['python'], mode: 'danger-full-access', allowUnrestricted: true, allowUnrestrictedCommands: true,
    dangerApproval: { authorize: () => 'approved' },
  })
  const run = (...args: string[]) => executor.run(python, ['-B', script, '--json', ...args])
  const controller = new AbortController()
  const job = executor.run(python, ['-B', script, '--json', 'start', 'local', '--name', 'debug', '--keep-alive',
    '--', python, '-u', '-c', 'import sys\nfor line in sys.stdin: print(line.strip(), flush=True)'],
  controller.signal, { background: true })
  // Consume a rejected job even if a preceding assertion fails.
  void job.catch(() => undefined)
  try {
    await vi.waitFor(async () => expect((await run('status', 'debug')).exitCode).toBe(0), { timeout: 5000 })
    for (const line of ['first', 'second']) {
      expect((await run('send', 'debug', line, '--eol', 'lf')).exitCode).toBe(0)
      expect((await run('read', 'debug', '--timeout', '1')).stdout).toContain(line)
    }
    expect((await run('stop', 'debug')).exitCode).toBe(0)
    expect(await job).toMatchObject({ exitCode: 0, timedOut: false })
  } finally {
    controller.abort()
    await Promise.allSettled([job])
    executor.dispose()
  }
}, 15_000)

it('runs bundled diagnostics from workspace-write only after an explicit command approval', async ({ skip }) => {
  const root = fixture.temp()
  const python = await resolveEmbeddedPython({ path: process.env.PATH ?? '', workspace: root })
  if (python === undefined) return skip()
  const preferences = fixture.temp()
  const toolConfig = join(preferences, 'embeddedskills', 'tools.json')
  mkdirSync(dirname(toolConfig), { recursive: true })
  writeFileSync(toolConfig, JSON.stringify({ tools: { uv4: process.execPath } }))
  const script = resolve(import.meta.dirname, '../resources/embeddedskills/firmware-workflow/scripts/workflow.py')
  const args = ['-B', script, 'diagnose', '--tool-config', toolConfig, '--json']
  const command = { command: python, args, sandboxMode: 'danger-full-access', justification: 'Read bundled diagnostics and user tool paths' }
  const service = await fixture.open(root, [
    { toolCalls: [{ id: 'approved-diagnosis', name: 'exec_command', arguments: command }] },
    { text: 'Checked.' },
    { toolCalls: [{ id: 'denied-diagnosis', name: 'exec_command', arguments: command }] },
    { text: 'Denied.' },
  ], { env: { MCU_KNOWLEDGE: '0', MCU_PREFERENCE_DIR: preferences, MCU_PYTHON: python } })
  await service.start()
  for (const decision of ['approved', 'denied'] as const) {
    const toolCallId = `${decision}-diagnosis`
    const turn = service.prompt('检查本机嵌入式工具环境')
    try {
      const approval = await vi.waitFor(() => {
        const pending = service.snapshot().pending.find(item => item.toolCallId === toolCallId)
        expect(pending).toMatchObject({ command: python, args, sandboxMode: command.sandboxMode, justification: command.justification })
        return pending!
      }, { timeout: 5000 })
      expect(service.decide(approval.id, decision)).toBe(true)
      expect(await turn).toBe(true)
    } finally {
      for (const pending of service.snapshot().pending) service.decide(pending.id, 'denied')
    }
    const result = service.snapshot().coding?.messages.flatMap(message => message.blocks ?? [])
      .find(block => block.type === 'tool-call' && block.toolCallId === toolCallId)
    if (decision === 'approved') expect(result).toMatchObject({ result: expect.stringContaining('python_modules') })
    else {
      expect(result).toMatchObject({ result: expect.stringMatching(/denied/i) })
      expect(result).not.toMatchObject({ result: expect.stringContaining('python_modules') })
    }
  }
}, 15_000)

it('reads the Host-provided tool configuration under workspace-write', async ({ skip }) => {
  const root = fixture.temp()
  const python = await resolveEmbeddedPython({ path: process.env.PATH ?? '', workspace: root })
  if (python === undefined) return skip()
  const preferences = fixture.temp()
  const toolConfig = join(preferences, 'embeddedskills', 'tools.json')
  mkdirSync(dirname(toolConfig), { recursive: true })
  writeFileSync(toolConfig, JSON.stringify({ tools: { uv4: process.execPath } }))
  const script = resolve(import.meta.dirname, '../resources/embeddedskills/firmware-workflow/scripts/workflow.py')
  const args = ['-B', script, 'diagnose', '--tool-config', toolConfig, '--json']
  const command = { command: 'python', args, sandboxMode: 'workspace-write' }
  const service = await fixture.open(root, [
    { toolCalls: [{ id: 'workspace-diagnosis', name: 'exec_command', arguments: command }] },
    { text: 'Checked.' },
  ], { env: { MCU_KNOWLEDGE: '0', MCU_PREFERENCE_DIR: preferences, MCU_PYTHON: python } })
  await service.start()
  const turn = service.prompt('检查本机嵌入式工具环境')
  expect(await turn).toBe(true)
  expect(service.snapshot().pending).toHaveLength(0)
  const result = service.snapshot().coding?.messages.flatMap(message => message.blocks ?? [])
    .find(block => block.type === 'tool-call' && block.toolCallId === 'workspace-diagnosis')
  expect(result).toMatchObject({ result: expect.stringContaining('python_modules') })
  expect(result).toMatchObject({ result: expect.stringContaining('user:tools.uv4') })
}, 15_000)

it('discovers every bundled embeddedskills entry without the knowledge or managed build tools', async () => {
  const service = await fixture.open(fixture.temp(), [
    { toolCalls: [{ id: 'altium-guide', name: 'read_skill', arguments: { name: 'altium-board-import' } }] },
    { toolCalls: [{ id: 'build-guide', name: 'read_skill', arguments: { name: 'firmware-workflow', path: 'references/session-build.md' } }] },
    { toolCalls: [{ id: 'keil-guide', name: 'read_skill', arguments: { name: 'keil' } }] },
    { toolCalls: [{ id: 'execution-guide', name: 'read_skill', arguments: { name: 'firmware-workflow', path: 'references/execute.md' } }] },
    { toolCalls: [{ id: 'gdb-guide', name: 'read_skill', arguments: { name: 'firmware-workflow', path: 'references/gdb-sessions.md' } }] },
    { toolCalls: [{ id: 'serial-shell-guide', name: 'read_skill', arguments: { name: 'serial', path: 'references/shell.md' } }] },
    { toolCalls: [{ id: 'pyocd-guide', name: 'read_skill', arguments: { name: 'pyocd' } }] },
    { text: 'Ready.' },
  ], {
    env: { MCU_KNOWLEDGE: '0' },
    projectResources: [],
  })
  await service.start()
  const { workspaceId, sessionId } = service.snapshot().coding!
  const catalog = await service.codingQuery({
    kind: 'skills',
    context: { hostInstanceId: 'fixture', workspaceId, sessionId },
  }, [])

  expect(catalog.kind).toBe('skills')
  if (catalog.kind !== 'skills') return
  const root = resolve(import.meta.dirname, '../resources/embeddedskills')
  const bundled = catalog.skills.filter(skill => skill.filePath.startsWith(root + sep))
    .sort((left, right) => left.name.localeCompare(right.name))
  expect(bundled).toMatchObject(bundledNames.map(name => ({
    name,
    filePath: resolve(root, name, 'SKILL.md'),
    disableModelInvocation: false,
  })))
  expect(await service.prompt('Build and debug the firmware')).toBe(true)
  const results = service.snapshot().coding?.messages.flatMap(message => message.blocks ?? [])
  expect(results).toEqual(expect.arrayContaining([
    expect.objectContaining({ toolCallId: 'altium-guide', result: expect.stringContaining('Netlist For Project') }),
    expect.objectContaining({ toolCallId: 'build-guide', result: expect.stringContaining('用 `exec_command` 执行') }),
    expect.objectContaining({ toolCallId: 'keil-guide', result: expect.stringContaining('scripts/keil_build.py') }),
    expect.objectContaining({ toolCallId: 'execution-guide', result: expect.stringContaining('构建、烧录和调试的执行顺序') }),
    expect.objectContaining({ toolCallId: 'gdb-guide', result: expect.stringContaining('附加到目标上已有的固件') }),
    expect.objectContaining({ toolCallId: 'serial-shell-guide', result: expect.stringContaining('设备串口 Shell') }),
    expect.objectContaining({ toolCallId: 'pyocd-guide', result: expect.stringContaining('scripts/pyocd_tool.py') }),
  ]))
})

it('discovers and runs a bundled Skill from the installed resources directory', async ({ skip }) => {
  const workspace = fixture.temp()
  const python = await resolveEmbeddedPython({ path: process.env.PATH ?? '', workspace })
  if (python === undefined) return skip()
  const embeddedSkillsRoot = join(fixture.temp(), 'resources', 'embeddedskills')
  const skillRoot = join(embeddedSkillsRoot, 'packaged-fixture')
  const skillFile = join(skillRoot, 'SKILL.md')
  const script = join(skillRoot, 'scripts', 'fixture.py')
  mkdirSync(dirname(script), { recursive: true })
  mkdirSync(join(skillRoot, 'references'))
  writeFileSync(skillFile, '---\nname: packaged-fixture\ndescription: A bundled diagnostic fixture.\n---\n')
  writeFileSync(join(skillRoot, 'references', 'guide.md'), 'Packaged reference.')
  writeFileSync(script, 'print("PACKAGED_SKILL_SCRIPT_OK")\n')
  const service = await fixture.open(workspace, [
    { toolCalls: [{ id: 'guide', name: 'read_skill', arguments: { name: 'packaged-fixture', path: 'references/guide.md' } }] },
    { toolCalls: [{ id: 'execute', name: 'exec_command', arguments: { command: 'python', args: ['-B', script], sandboxMode: 'workspace-write' } }] },
    { text: 'Ready.' },
  ], { env: { MCU_EMBEDDED_SKILLS_ROOT: embeddedSkillsRoot, MCU_PYTHON: python }, projectResources: [] })
  await service.start()
  const { workspaceId, sessionId } = service.snapshot().coding!
  const catalog = await service.codingQuery({ kind: 'skills', context: { hostInstanceId: 'fixture', workspaceId, sessionId } }, [])
  expect(catalog.kind).toBe('skills')
  if (catalog.kind !== 'skills') return
  expect(catalog.skills.find(skill => skill.name === 'packaged-fixture')?.filePath).toBe(skillFile)
  expect(await service.prompt('Run the bundled diagnostic fixture')).toBe(true)
  expect(service.snapshot().pending).toHaveLength(0)
  const blocks = service.snapshot().coding?.messages.flatMap(message => message.blocks ?? [])
  expect(blocks).toEqual(expect.arrayContaining([
    expect.objectContaining({ toolCallId: 'guide', result: expect.stringContaining(`Directory: ${skillRoot}\nFile: references/guide.md\nPackaged reference.`) }),
    expect.objectContaining({ toolCallId: 'execute', result: expect.stringContaining('PACKAGED_SKILL_SCRIPT_OK') }),
  ]))
}, 15_000)

it.each([128_000, 32_000])('keeps MCU entries in the provider request at %i tokens', async contextWindow => {
  const root = fixture.temp()
  const preview = fixture.temp()
  writeFileSync(join(preview, 'SKILL.md'), '---\nname: obsolete-preview\ndescription: Unused preview.\n---\n')
  const grants = Array.from({ length: 30 }, (_, index) => {
    const name = 'fixture-skill-' + index
    const path = join('.agents', 'skills', name, 'SKILL.md')
    mkdirSync(dirname(join(root, path)), { recursive: true })
    writeFileSync(join(root, path), '---\nname: ' + name + '\ndescription: ' + 'fixture description '.repeat(22) + '\n---\n')
    return path
  })
  const requests: unknown[] = []
  const service = await fixture.open(root, [
    { toolCalls: [{ id: 'search-serial', name: 'skill_search', arguments: { query: '串口' } }] },
    { toolCalls: [{ id: 'search-debug', name: 'skill_search', arguments: { query: '固件调试' } }] },
    { toolCalls: [{ id: 'search-build', name: 'skill_search', arguments: { query: '编译这个工程' } }] },
    { toolCalls: [{ id: 'search-multistage', name: 'skill_search', arguments: { query: '烧进去然后断在 main' } }] },
    { text: 'Ready.' },
  ], { env: { MCU_EMBED_AI_TOOL_ROOT: preview, MCU_KNOWLEDGE: '1' }, projectResources: grants, requests, contextWindow })
  await service.start()
  expect(await service.prompt('编译并烧录')).toBe(true)
  const [, context] = requests[0] as [unknown, { messages: Array<{
    role: string; sections?: Record<string, string>; toolsAdded?: { name: string }[]
  }> }]
  const system = context.messages.filter(message => message.role === 'system')
  const catalog = system.map(message => message.sections?.['skills'] ?? '').join('\n')
  for (const name of ['firmware-workflow', 'keil', 'gcc', 'iar', 'makefile', 'serial', 'openocd', 'terminal-session']) {
    expect(catalog).toContain('- ' + name + ':')
  }
  expect(catalog).toContain('omitted from this catalog')
  expect(catalog).not.toContain('obsolete-preview')
  expect(system.flatMap(message => message.toolsAdded ?? []).map(tool => tool.name)).not.toContain('mcu_build')
  const blocks = service.snapshot().coding?.messages.flatMap(message => message.blocks ?? [])
  expect(blocks).toEqual(expect.arrayContaining([
    expect.objectContaining({ toolCallId: 'search-serial', result: expect.stringContaining('"name":"serial"') }),
    expect.objectContaining({ toolCallId: 'search-debug', result: expect.stringContaining('"name":"firmware-workflow"') }),
    expect.objectContaining({ toolCallId: 'search-build', result: expect.stringContaining('"name":"firmware-workflow"') }),
    expect.objectContaining({ toolCallId: 'search-multistage', result: expect.stringContaining('"name":"firmware-workflow"') }),
  ]))
})
