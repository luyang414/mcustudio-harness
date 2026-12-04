import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { loadSkillIndex } from '@agent-desktop/runtime-pi'
import { describe, expect, it, vi } from 'vitest'
import { codingFixture } from './coding-fixture.ts'

const fixture = codingFixture()
const embeddedRoot = resolve(import.meta.dirname, '../resources/embeddedskills')

/** L2 A/B: Skill assets are complete and the Host applies catalog, read, approval and isolation contracts. */

function bundledSkills() {
  return loadSkillIndex({ cwd: embeddedRoot, agentDir: embeddedRoot, skillPaths: [embeddedRoot], includeDefaults: false })
    .skills.filter(skill => skill.filePath.startsWith(embeddedRoot + sep))
}

function markdownFiles(directory: string): string[] {
  if (!existsSync(directory)) return []
  const files: string[] = []
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name)
    if (entry.isDirectory()) files.push(...markdownFiles(path))
    else if (entry.isFile() && entry.name.endsWith('.md')) files.push(path)
  }
  return files
}

function localLinks(markdown: string): string[] {
  const links: string[] = []
  for (const match of markdown.matchAll(/\[[^\]]*\]\(([^)\s]+)\)/gu)) {
    const raw = match[1]?.replace(/^<|>$/gu, '')
    if (raw === undefined || /^(?:https?:|mailto:|#)/iu.test(raw)) continue
    let decoded: string
    try { decoded = decodeURIComponent(raw) } catch { decoded = raw }
    const path = decoded.split('#')[0] ?? ''
    if (path !== '') links.push(path)
  }
  return links
}

function localScripts(markdown: string): string[] {
  return [...markdown.matchAll(/scripts\/[A-Za-z0-9_.\-/]+\.py/gu)].map(match => match[0])
}

function inside(directory: string, path: string): boolean {
  const rel = relative(directory, path)
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel))
}

/** Skills with a stop or confirmation condition must document it in their entry body. */
const stopContracts: Readonly<Record<string, RegExp>> = {
  'altium-board-import': /记不清导出范围，指导重导整工程/u,
  'firmware-workflow': /只读|不要跳过|先确认/u,
  'embedded-product-planning': /输出与停止|宿主确认机制|不得用经验补/u,
  keil: /高风险动作按宿主权限模式处理|flash.*必须确认/u,
  openocd: /高风险动作按宿主权限模式处理|脚本不自行确认/u,
  jlink: /高风险动作按宿主权限模式处理|脚本不自行确认/u,
  'probe-rs': /高风险动作按宿主权限模式处理|脚本不自行确认/u,
  pyocd: /仅在用户明确要求时执行/u,
  'can-bus': /停止执行|仅在用户明确要求/u,
  'instrument-control': /仅发送已获授权的消息|先确认型号/u,
  serial: /无法唯一判断|打开串口可能/u,
}

function toolCall(service: Awaited<ReturnType<typeof fixture.open>>, id: string) {
  return service.snapshot().coding?.toolCalls.find(call => call.id === id)
}

function blocks(service: Awaited<ReturnType<typeof fixture.open>>) {
  return service.snapshot().coding?.messages.flatMap(message => message.blocks ?? []) ?? []
}

describe('L2 A: Skill 内容契约', () => {
  it('每个内置 Skill 都有入口，所有本地链接与脚本可解析，关键 Skill 保留停止条件', () => {
    const skills = bundledSkills()
    expect(skills.map(skill => skill.name).sort()).toEqual([
      'altium-board-import', 'can-bus', 'eide', 'embedded-product-planning', 'esp-idf', 'firmware-workflow', 'gcc', 'iar',
      'instrument-control', 'jlink', 'keil', 'logic-analyzer', 'makefile', 'memory-analysis', 'modbus',
      'network-debug', 'openocd', 'platformio', 'probe-rs', 'pyocd', 'rtos-debug', 'serial',
      'static-analysis', 'terminal-session',
    ])
    for (const skill of skills) {
      const directory = dirname(skill.filePath)
      const text = readFileSync(skill.filePath, 'utf8').replaceAll('\r\n', '\n')
      expect(text, skill.name).toMatch(/^---\n/u)
      expect(text, skill.name).toContain(`name: ${skill.name}`)
      expect(skill.description.trim().length, skill.name).toBeGreaterThan(0)

      const links = localLinks(text)
      const scripts = localScripts(text)
      if (skill.name === 'altium-board-import') {
        expect(text).toContain('Netlist For Project → Protel2')
      } else {
        expect(links.length + scripts.length, `${skill.name} has no entry`).toBeGreaterThan(0)
      }
      for (const link of links) {
        const target = resolve(directory, link)
        expect(inside(directory, target), `${skill.name}: link escapes its directory: ${link}`).toBe(true)
        expect(existsSync(target), `${skill.name}: missing link target: ${link}`).toBe(true)
      }
      for (const script of scripts) {
        const target = resolve(directory, script)
        expect(inside(directory, target), `${skill.name}: script escapes its directory: ${script}`).toBe(true)
        expect(existsSync(target), `${skill.name}: missing script: ${script}`).toBe(true)
      }
      const stop = stopContracts[skill.name]
      if (stop !== undefined) expect(text, `${skill.name} lost its stop/confirmation contract`).toMatch(stop)
    }

    // Reference documents are part of the readable contract, not free-floating notes.
    for (const skill of skills) {
      const directory = dirname(skill.filePath)
      for (const file of markdownFiles(join(directory, 'references'))) {
        const text = readFileSync(file, 'utf8')
        for (const link of localLinks(text)) {
          const target = resolve(dirname(file), link)
          expect(inside(directory, target), `${relative(embeddedRoot, file)}: cross-directory link: ${link}`).toBe(true)
          expect(existsSync(target), `${relative(embeddedRoot, file)}: missing link target: ${link}`).toBe(true)
        }
      }
    }
  })

  it('read_skill loads every referenced operation file from its own Skill directory', async () => {
    const reads = bundledSkills().flatMap(skill => {
      const directory = dirname(skill.filePath)
      const paths = [...new Set(localLinks(readFileSync(skill.filePath, 'utf8').replaceAll('\r\n', '\n')))]
        .filter(path => inside(directory, resolve(directory, path)) && existsSync(resolve(directory, path)))
      return paths.map((path, index) => ({ id: `${skill.name}-${index}`, name: skill.name, path }))
    })
    expect(reads.length).toBeGreaterThan(20)
    const service = await fixture.open(fixture.temp(), [
      {
        toolCalls: reads.map(read => ({
          id: read.id,
          name: 'read_skill',
          arguments: { name: read.name, path: read.path },
        })),
      },
      { text: 'Loaded.' },
    ], { contextWindow: 200_000, env: { MCU_KNOWLEDGE: '0' } })
    await service.start()
    expect(await service.prompt('Load every referenced Skill operation file')).toBe(true)
    for (const read of reads) {
      const call = toolCall(service, read.id)
      const target = resolve(embeddedRoot, read.name, read.path)
      const sample = readFileSync(target, 'utf8').replaceAll('\r\n', '\n').split('\n')
        .map(line => line.trim()).find(line => line.length >= 20)
      expect(call, `${read.name}: ${read.path}`).toMatchObject({
        status: 'completed',
        result: expect.stringContaining(`Skill: ${read.name}`),
      })
      expect(call?.result, `${read.name}: ${read.path}`).toContain(`File: ${read.path}`)
      if (sample !== undefined) expect(call?.result, `${read.name}: ${read.path}`).toContain(sample.slice(0, 24))
    }
  })

  it('rejects cross-Skill and absolute references without leaking the target body', async () => {
    const crossSkillBody = readFileSync(resolve(embeddedRoot, 'firmware-workflow', 'references', 'gdb-sessions.md'), 'utf8')
    const sentinel = '多轮跟踪断点或单步'
    expect(crossSkillBody).toContain(sentinel)
    const service = await fixture.open(fixture.temp(), [
      {
        toolCalls: [
          { id: 'valid-reference', name: 'read_skill', arguments: { name: 'rtos-debug', path: 'references/gdb-evidence.md' } },
          { id: 'cross-skill', name: 'read_skill', arguments: { name: 'rtos-debug', path: '../firmware-workflow/references/gdb-sessions.md' } },
          { id: 'absolute-path', name: 'read_skill', arguments: { name: 'serial', path: resolve(embeddedRoot, 'firmware-workflow', 'SKILL.md') } },
        ],
      },
      { text: 'Checked.' },
    ], { env: { MCU_KNOWLEDGE: '0' } })
    await service.start()
    expect(await service.prompt('Read the RTOS evidence reference')).toBe(true)
    expect(toolCall(service, 'valid-reference')).toMatchObject({
      status: 'completed',
      result: expect.stringContaining('Skill: rtos-debug'),
    })
    for (const id of ['cross-skill', 'absolute-path']) {
      expect(toolCall(service, id), id).toMatchObject({
        status: 'failed',
        result: expect.stringMatching(/stay inside its directory|not a supported text file/iu),
      })
    }
    expect(toolCall(service, 'cross-skill')?.result).not.toContain(sentinel)
  })
})

describe('L2 B: 宿主契约', () => {
  it('resolves device-side output and host-side capture to different Skills', async () => {
    const service = await fixture.open(fixture.temp(), [
      { toolCalls: [
        { id: 'device-output', name: 'skill_search', arguments: { query: '做个串口打印中文', limit: 1 } },
        { id: 'host-capture', name: 'skill_search', arguments: { query: '帮我抓一下 COM3 串口日志', limit: 1 } },
      ] },
      { text: 'Ready.' },
    ], { env: { MCU_KNOWLEDGE: '0' } })
    await service.start()
    expect(await service.prompt('做个串口打印中文')).toBe(true)
    expect(toolCall(service, 'device-output')).toMatchObject({
      status: 'completed',
      result: expect.stringContaining('"name":"firmware-workflow"'),
    })
    expect(toolCall(service, 'host-capture')).toMatchObject({
      status: 'completed',
      result: expect.stringContaining('"name":"serial"'),
    })
  })

  it('32k catalog omits entries but skill_search retrieves them and read_skill injects the body', async () => {
    const requests: unknown[] = []
    const service = await fixture.open(fixture.temp(), [
      { toolCalls: [{ id: 'search-omitted', name: 'skill_search', arguments: { query: 'CMSIS-DAP 烧录' } }] },
      { toolCalls: [{ id: 'load-omitted', name: 'read_skill', arguments: { name: 'pyocd' } }] },
      { text: 'pyOCD uses CMSIS-DAP.' },
    ], { contextWindow: 32_000, requests, env: { MCU_KNOWLEDGE: '0' } })
    await service.start()
    expect(await service.prompt('这块板子只有 CMSIS-DAP，怎么烧录？')).toBe(true)

    const context = (requests[0] as [unknown, { messages: Array<{ role: string; sections?: Record<string, string> }> }])[1]
    const catalog = context.messages.filter(message => message.role === 'system')
      .map(message => message.sections?.['skills'] ?? '').join('\n')
    expect(catalog).not.toContain('- pyocd:')
    expect(catalog).toContain('omitted from this catalog')
    expect(toolCall(service, 'search-omitted')).toMatchObject({
      status: 'completed',
      result: expect.stringContaining('"name":"pyocd"'),
    })
    expect(toolCall(service, 'load-omitted')).toMatchObject({
      status: 'completed',
      result: expect.stringContaining('pyocd_tool.py'),
    })
    expect(JSON.stringify(requests.at(-1))).toContain('pyocd_tool.py')
  })

  it('rejects a shell line before approval and never dispatches it', async () => {
    const root = fixture.temp()
    writeFileSync(join(root, 'ran.txt'), 'untouched')
    const service = await fixture.open(root, [
      { toolCalls: [{ id: 'shell-line', name: 'exec_command', arguments: { command: 'node --version' } }] },
      { text: 'Invalid command.' },
    ], { env: { MCU_KNOWLEDGE: '0' } })
    await service.start()
    expect(await service.prompt('Check the toolchain')).toBe(true)
    expect(service.snapshot().pending).toHaveLength(0)
    expect(toolCall(service, 'shell-line')).toMatchObject({
      status: 'failed',
      result: expect.stringContaining('single executable'),
    })
    expect(toolCall(service, 'shell-line')?.exitCode).toBeUndefined()
    expect(readFileSync(join(root, 'ran.txt'), 'utf8')).toBe('untouched')
  })

  it('binds approval to the exact executable, arguments against the Host view, and preserves a nonzero exit', async () => {
    const root = fixture.temp()
    writeFileSync(join(root, 'exit3.cjs'), "console.log('partial'); console.error('boom'); process.exit(3)\n")
    const service = await fixture.open(root, [
      { toolCalls: [{ id: 'exit-three', name: 'exec_command', arguments: {
        command: 'node', args: ['exit3.cjs'], timeoutMs: 5_000,
        sandboxMode: 'danger-full-access', justification: '验证审批绑定实际参数',
      } }] },
      { text: 'Command failed.' },
    ], { env: { MCU_KNOWLEDGE: '0' } })
    await service.start()
    const running = service.prompt('Run the failing check')
    try {
      await expect.poll(() => service.snapshot().pending[0]?.toolCallId).toBe('exit-three')
      const pending = service.snapshot().pending[0]!
      expect(pending).toMatchObject({
        command: 'node',
        args: ['exit3.cjs'],
        sandboxMode: 'danger-full-access',
        timeoutMs: 5_000,
      })
      expect(pending.expiresAt).toBeDefined()
      expect(service.decide(pending.id, 'approved')).toBe(true)
      expect(await running).toBe(true)
    } finally {
      for (const pending of service.snapshot().pending) service.decide(pending.id, 'denied')
      await service.abort()
    }
    expect(toolCall(service, 'exit-three')).toMatchObject({
      status: 'failed',
      exitCode: 3,
      result: expect.stringContaining('boom'),
    })
  })

  it('does not reuse an authorized call for a different payload', async () => {
    const root = fixture.temp()
    writeFileSync(join(root, 'first.cjs'), "require('node:fs').writeFileSync('first.txt','first')\n")
    writeFileSync(join(root, 'second.cjs'), "require('node:fs').writeFileSync('second.txt','second')\n")
    const service = await fixture.open(root, [
      { toolCalls: [{ id: 'bound-call', name: 'exec_command', arguments: {
        command: 'node', args: ['first.cjs'], sandboxMode: 'danger-full-access', justification: '验证同一 toolCallId 不复用审批',
      } }] },
      { text: 'First command done.' },
      { toolCalls: [{ id: 'bound-call', name: 'exec_command', arguments: {
        command: 'node', args: ['second.cjs'], sandboxMode: 'danger-full-access', justification: '验证同一 toolCallId 不复用审批',
      } }] },
      { text: 'Second command denied.' },
    ], { env: { MCU_KNOWLEDGE: '0' } })
    await service.start()
    const first = service.prompt('Run the first command')
    try {
      await expect.poll(() => service.snapshot().pending[0]?.toolCallId).toBe('bound-call')
      expect(service.decide(service.snapshot().pending[0]!.id, 'approved')).toBe(true)
      expect(await first).toBe(true)
    } finally {
      for (const pending of service.snapshot().pending) service.decide(pending.id, 'denied')
    }
    expect(existsSync(join(root, 'first.txt'))).toBe(true)
    expect(toolCall(service, 'bound-call')).toMatchObject({ exitCode: 0 })

    // A changed payload under the approved toolCallId must not inherit the old ticket.
    const second = service.prompt('Run the second command with the same id')
    try {
      await expect.poll(() => service.snapshot().pending[0]?.toolCallId).toBe('bound-call')
      expect(service.snapshot().pending[0]).toMatchObject({ command: 'node', args: ['second.cjs'] })
      expect(service.decide(service.snapshot().pending[0]!.id, 'denied')).toBe(true)
      expect(await second).toBe(true)
    } finally {
      for (const pending of service.snapshot().pending) service.decide(pending.id, 'denied')
      await service.abort()
    }
    expect(existsSync(join(root, 'second.txt'))).toBe(false)
    expect(service.snapshot().pending).toHaveLength(0)
    expect(toolCall(service, 'bound-call')).toMatchObject({
      status: 'failed',
      result: expect.stringMatching(/denied/iu),
    })
  })

  it.each(['denied', 'timeout', 'cancelled'] as const)('%s approval leaves no dispatch and no side effect', async mode => {
    const root = fixture.temp()
    writeFileSync(join(root, 'write.cjs'), "require('node:fs').writeFileSync('ran.txt','ran')\n")
    const service = await fixture.open(root, [
      { toolCalls: [{ id: 'blocked-write', name: 'exec_command', arguments: {
        command: 'node', args: ['write.cjs'], sandboxMode: 'danger-full-access', justification: '验证拒绝、超时和取消不执行',
      } }] },
      { text: 'Stopped.' },
    ], { env: { MCU_KNOWLEDGE: '0' } })
    await service.start()
    const running = service.prompt('Run the blocked command')
    try {
      await expect.poll(() => service.snapshot().pending[0]?.toolCallId).toBe('blocked-write')
      const pending = service.snapshot().pending[0]!
      if (mode === 'denied') {
        expect(service.decide(pending.id, 'denied')).toBe(true)
      } else if (mode === 'timeout') {
        const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.parse(pending.expiresAt) + 1)
        try { expect(service.decide(pending.id, 'approved')).toBe(false) } finally { clock.mockRestore() }
      } else {
        await service.abort()
      }
      await running
      expect(existsSync(join(root, 'ran.txt'))).toBe(false)
      expect(service.snapshot().pending).toHaveLength(0)
      const call = toolCall(service, 'blocked-write')
      expect(call?.exitCode).toBeUndefined()
      expect(call?.result).toMatch(mode === 'denied' ? /denied/iu : mode === 'timeout' ? /timeout|expired/iu : /abort|cancel/iu)
    } finally {
      await service.abort()
      await running
    }
  })

  it('danger-full-access auto-authorizes exec_command without a per-call approval item', async () => {
    const root = fixture.temp()
    writeFileSync(join(root, 'write.cjs'), "require('node:fs').writeFileSync('ran.txt','full')\n")
    const service = await fixture.open(root, [
      { toolCalls: [{ id: 'full-run', name: 'exec_command', arguments: { command: 'node', args: ['write.cjs'] } }] },
      { text: 'Ran.' },
    ], { env: { MCU_KNOWLEDGE: '0' } })
    await service.start()
    expect(await service.setPermissionMode('danger-full-access')).toBe(true)
    expect(await service.prompt('Run the project command')).toBe(true)
    expect(service.snapshot().pending).toHaveLength(0)
    expect(toolCall(service, 'full-run')).toMatchObject({ exitCode: 0 })
    expect(readFileSync(join(root, 'ran.txt'), 'utf8')).toBe('full')
    expect(service.snapshot().enforcement).toMatchObject({ mode: 'danger-full-access', level: 'unrestricted' })
  })

  it('keeps loaded Skill bodies inside the session that loaded them', async () => {
    const requests: unknown[] = []
    const service = await fixture.open(fixture.temp(), [
      { toolCalls: [{ id: 'load-serial', name: 'read_skill', arguments: { name: 'serial', path: 'references/shell.md' } }] },
      { text: 'Serial reference loaded.' },
      { text: 'Fresh session.' },
    ], { requests, env: { MCU_KNOWLEDGE: '0' } })
    await service.start()
    expect(await service.prompt('Load the serial shell reference')).toBe(true)
    expect(JSON.stringify(requests.at(-1))).toContain('serial_shell.py')
    const original = service.snapshot().coding!.sessionId

    const created = await service.createSession()
    expect(created).toBeTruthy()
    expect(await service.prompt('Start a fresh task')).toBe(true)
    expect(JSON.stringify(requests.at(-1))).not.toContain('serial_shell.py')

    expect(await service.switchSession(original)).toBe(true)
    expect(blocks(service)).toEqual(expect.arrayContaining([
      expect.objectContaining({ toolCallId: 'load-serial', result: expect.stringContaining('serial_shell.py') }),
    ]))
  })
})
