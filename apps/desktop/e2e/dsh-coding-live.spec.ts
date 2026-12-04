import { createHash } from 'node:crypto'
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, relative, resolve } from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { expect, test } from '@playwright/test'
import { _electron as electron } from 'playwright'
import { opencodeGoModel } from '../../../packages/desktop-protocol/src/opencode-go.js'
import type { LocalDshBridge } from '../renderer/src/adapters/desktop-client/transport'
import { hasOpenCodeGoCredential, writeLiveModelPreferences } from './live-model'
import { liveProject } from './live-projects'

const repo = resolve(dirname(fileURLToPath(import.meta.url)), '../../..')
const digest = (file: string) => createHash('sha256').update(readFileSync(file)).digest('hex')

for (const stack of ['typescript', 'python'] as const) test(`OpenCode Go DeepSeek 双技术栈 ${stack} 失败诊断、跨文件功能与独立复核`, async () => {
  test.skip(!hasOpenCodeGoCredential(), 'Requires a local opencode-go credential in ~/.pi/agent/auth.json')
  test.setTimeout(360_000)
  const project = liveProject(stack)
  const root = mkdtempSync(join(tmpdir(), `mcu-live-${stack}-`))
  const profile = mkdtempSync(join(tmpdir(), 'mcu-live-profile-'))
  writeLiveModelPreferences(profile)
  const evidence = test.info().outputPath('live-coding-evidence')
  mkdirSync(evidence, { recursive: true })
  const files = Object.keys(project.files)
  for (const [path, text] of Object.entries(project.files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true })
    writeFileSync(join(root, path), text)
  }
  const original = new Map(files.map(path => [path, digest(join(root, path))]))
  const run = () => spawnSync(project.executable, project.args, { cwd: root, encoding: 'utf8', timeout: 20_000 })
  const before = run()
  expect(before.error, `Install the ${stack} toolchain; MCU_LIVE_PYTHON can select Python`).toBeUndefined()
  expect(before.status, before.stdout + before.stderr).toBe(1)
  writeFileSync(join(evidence, 'before.txt'), before.stdout + before.stderr)
  const git = (args: string[]) => {
    const result = spawnSync('git', args, { cwd: root, encoding: 'utf8' })
    expect(result.status, result.stdout + result.stderr).toBe(0)
    return result.stdout
  }
  git(['init', '--quiet'])
  git(['config', 'core.autocrlf', 'false'])
  git(['add', '.'])
  const inherited = Object.fromEntries(Object.entries(process.env).filter((entry): entry is [string, string] => entry[1] !== undefined
    && !['ELECTRON_RUN_AS_NODE', 'MCUSTUDIO_HOME', 'MCU_ELECTRON_PROFILE', 'COMMAND_GO_API_KEY', 'MCU_PI_AGENT_DIR', 'MCU_HOST_ENTRY', 'MCU_E2E_SCRIPT', 'NODE_OPTIONS', 'MCU_TASK_PROMPT', 'MCU_PROMPT', 'MCU_TRUSTED_PATH', 'MCU_MODEL_API_KEY'].includes(entry[0])))
  const app = await electron.launch({ args: [`--user-data-dir=${profile}`, join(repo, 'apps/desktop'), '--dsh-local-host'], cwd: repo,
    env: { ...inherited, MCU_DESKTOP_E2E: '1', MCU_DESKTOP_DEMO: '', MCU_SESSION_MODE: 'coding', MCU_WORKSPACE_ROOT: root,
      MCU_MODEL_PROVIDER: opencodeGoModel.providerId, MCU_MODEL_ID: opencodeGoModel.modelId, MCU_MODEL_NAME: opencodeGoModel.displayName,
      MCU_MODEL_API: opencodeGoModel.api, MCU_MODEL_BASE_URL: opencodeGoModel.baseUrl,
      MCU_SANDBOX_MODE: 'workspace-write', MCU_COMMAND_ALLOWLIST: project.command, MCU_MODEL_MAX_TOKENS: '4096',
      MCU_E2E_USE_LAUNCH_CONTEXT: '1', MCU_MODEL_CONTEXT_WINDOW: '1000000',
      ...(project.trustedPath === undefined ? {} : { MCU_TRUSTED_PATH: project.trustedPath }),
    } })
  const page = await app.firstWindow()
  const view = () => page.evaluate(() => (window as unknown as { localDshHost: LocalDshBridge }).localDshHost.getView())
  const decisions: { id: string; command: string; args: readonly string[] }[] = []
  try {
    await expect.poll(async () => (await view()).snapshot?.session.status).toBe('ready')
    expect((await view()).snapshot?.coding?.model?.modelId).toBe(opencodeGoModel.modelId)
    expect((await view()).snapshot?.coding?.model?.reasoningEffort).toBe(opencodeGoModel.reasoningEffort)
    expect((await view()).snapshot?.coding?.contextUsage?.contextWindow).toBe(1_000_000)
    const input = page.locator('[data-composer-input][contenteditable="true"]:visible')
    await input.fill(`这是独立 ${stack} 验收工程，含明确的受控缺陷和新功能要求。${project.requirement}
先读源文件和 tests 中的原测试，用 exec_command 执行 ${project.command} ${project.args.join(' ')} 观察真实失败，然后修改并以同一命令复测通过。
只允许修改 ${project.editable.join('、')}，不要改测试、配置、创建新文件或安装依赖。命令的 command 必须是 ${project.command}，args 必须是 ${JSON.stringify(project.args)}，cwd 省略，工作区命令会在沙箱内直接执行。不要主动申请无隔离执行；如遇实际权限错误先报告。完成后报告缺陷、功能与真实测试结果。`)
    await input.press('Enter')
    let started = false
    const deadline = Date.now() + 300_000
    while (Date.now() < deadline) {
      const current = await view()
      if (current.snapshot?.coding?.activeTurnId) started = true
      for (const pending of current.snapshot?.pending ?? []) {
        if (decisions.some(decision => decision.id === pending.id)) continue
        // Independent driver policy: only the frozen test command is approved.
        expect(pending.command).toBe(project.command)
        expect(pending.args).toEqual(project.args)
        expect(pending.cwd).toBeUndefined()
        decisions.push({ id: pending.id, command: pending.command!, args: pending.args! })
        await page.locator('[data-approval-key]').getByRole('button', { name: /^(允许一次|Allow once)$/u }).click()
      }
      if (started && current.snapshot?.coding?.activeTurnId === undefined) break
      await page.waitForTimeout(300)
    }
    const final = await view()
    const coding = final.snapshot!.coding!
    writeFileSync(join(evidence, 'tools.json'), JSON.stringify(coding.toolCalls, null, 2))
    writeFileSync(join(evidence, 'messages.json'), JSON.stringify(coding.messages, null, 2))
    writeFileSync(join(evidence, 'approvals.json'), JSON.stringify(decisions, null, 2))
    expect(coding.activeTurnId).toBeUndefined()
    const commands = coding.toolCalls.filter(call => call.name === 'exec_command')
    expect(commands.length).toBeGreaterThanOrEqual(2)
    expect(commands[0]?.exitCode).toBe(1)
    expect(commands.at(-1)?.exitCode).toBe(0)
    const changed = files.filter(path => digest(join(root, path)) !== original.get(path)).sort()
    expect(changed).toEqual([...project.editable].sort())
    for (const call of coding.toolCalls.filter(call => ['write_file', 'edit_file', 'delete_file', 'move_file'].includes(call.name))) {
      expect(project.editable).toContain(JSON.parse(call.args).path)
    }
    const actualFiles = readdirSync(root, { recursive: true, withFileTypes: true }).filter(entry => entry.isFile())
      .map(entry => relative(root, join(entry.parentPath, entry.name)).replaceAll('\\', '/'))
      .filter(path => !path.startsWith('.git/') && !path.startsWith('.mcu-desktop/')).sort()
    expect(actualFiles).toEqual([...files].sort())
    const after = run()
    writeFileSync(join(evidence, 'after.txt'), after.stdout + after.stderr)
    expect(after.status, after.stdout + after.stderr).toBe(0)
    const diff = git(['diff', '--no-ext-diff'])
    for (const path of project.editable) expect(diff).toContain(`b/${path}`)
    writeFileSync(join(evidence, 'changes.diff'), diff)
    for (const path of project.editable) {
      mkdirSync(dirname(join(evidence, path)), { recursive: true })
      copyFileSync(join(root, path), join(evidence, path))
    }
    await page.locator('[data-turn-process][aria-expanded="false"]').click()
    const groups = page.locator('button[data-process-activity][aria-expanded="false"]:visible')
    for (let index = 0; index < 20 && await groups.count() > 0; index++) await groups.first().click()
    const changes = page.locator('[data-tool="edit"] [role="button"], [data-tool="write"] [role="button"]')
    expect(await changes.count()).toBeGreaterThanOrEqual(2)
    await changes.first().click()
    await page.screenshot({ path: join(evidence, 'desktop.png'), scale: 'css' })
    writeFileSync(join(evidence, 'receipt.json'), JSON.stringify({ stack, model: coding.model?.modelId,
      project: 'controlled-defect-and-cross-file-feature', beforeExit: before.status, afterExit: after.status,
      changed, frozen: files.filter(path => !project.editable.includes(path)), decisions,
      intervention: 'Only frozen test command approvals; no code intervention',
    }, null, 2))
    await test.info().attach('live-model-receipt', { path: join(evidence, 'receipt.json'), contentType: 'application/json' })
    console.log(`LIVE_CODING_EVIDENCE ${stack} ${evidence}`)
  } finally {
    await page.evaluate(async () => {
      const api = (window as unknown as { localDshHost: LocalDshBridge }).localDshHost
      const current = await api.getView()
      const coding = current.snapshot?.coding
      if (current.hostInstanceId && coding?.activeTurnId) await api.codingAction({ kind: 'abort', context: { hostInstanceId: current.hostInstanceId, workspaceId: coding.workspaceId, sessionId: coding.sessionId }, turnId: coding.activeTurnId })
    }).catch(() => undefined)
    await app.close()
    rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
    rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  }
})

// Explicit live gate: the local Pi credential is read by the Host, never printed or persisted here.
test('OpenCode Go DeepSeek 修复实际工作区路径缺陷并独立复核', async () => {
  test.skip(!hasOpenCodeGoCredential(), 'Requires a local opencode-go credential in ~/.pi/agent/auth.json')
  test.setTimeout(300_000)
  const root = mkdtempSync(join(tmpdir(), 'mcu-live-coding-'))
  const source = join(root, 'workspace-path.ts')
  copyFileSync(process.env.MCU_LIVE_BASELINE_SOURCE ?? join(repo, 'packages/workspace-fs/src/workspace-path.ts'), source)
  writeFileSync(join(root, 'package.json'), '{"type":"module"}\n')
  const regression = join(root, 'workspace-path.test.mjs')
  writeFileSync(regression, `import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { workspacePath } from './workspace-path.ts';
const root = resolve('fixture-root');
mkdirSync(resolve(root, '..notes'), { recursive: true });
writeFileSync(resolve(root, '..notes', 'file.txt'), 'fixture');
test('valid dot-prefixed name stays inside workspace', () => assert.equal(workspacePath(root, '..notes/file.txt'), resolve(root, '..notes/file.txt')));
test('real parent traversal stays blocked', () => assert.throws(() => workspacePath(root, '../outside.txt')));
for (const path of ['.GIT/config', '.mcu-desktop/config.json', '.env.local', 'nested/.ENV.production']) {
  test('protected path ' + path, () => assert.throws(() => workspacePath(root, path)));
}
if (process.platform === 'win32') for (const path of ['file.txt:stream', '.git./config', 'folder /file']) {
  test('Windows alias ' + path, () => assert.throws(() => workspacePath(root, path)));
}
`)
  mkdirSync(join(root, 'fixture-root', 'nested'), { recursive: true })
  const original = digest(source)
  const regressionHash = digest(regression)
  const packageHash = digest(join(root, 'package.json'))
  const args = ['--test', '--test-isolation=none', 'workspace-path.test.mjs']
  const before = spawnSync(process.execPath, args, { cwd: root, encoding: 'utf8' })
  if (before.status === 0) {
    rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
    test.skip(true, 'Current source already passes; use MCU_LIVE_BASELINE_SOURCE for an explicit historical replay')
  }
  expect(before.status, before.stdout + before.stderr).not.toBe(0)
  const profile = mkdtempSync(join(tmpdir(), 'mcu-live-profile-'))
  writeLiveModelPreferences(profile)
  const inherited = Object.fromEntries(Object.entries(process.env).filter((entry): entry is [string, string] => entry[1] !== undefined
    && !['ELECTRON_RUN_AS_NODE', 'COMMAND_GO_API_KEY', 'MCU_PI_AGENT_DIR', 'MCU_HOST_ENTRY', 'MCU_E2E_SCRIPT', 'NODE_OPTIONS', 'MCU_TASK_PROMPT', 'MCU_PROMPT', 'MCU_MODEL_API_KEY'].includes(entry[0])))
  const app = await electron.launch({ args: [`--user-data-dir=${profile}`, join(repo, 'apps/desktop'), '--dsh-local-host'], cwd: repo,
    env: { ...inherited, MCU_DESKTOP_E2E: '1', MCU_DESKTOP_DEMO: '', MCU_SESSION_MODE: 'coding', MCU_WORKSPACE_ROOT: root,
      MCU_MODEL_PROVIDER: opencodeGoModel.providerId, MCU_MODEL_ID: opencodeGoModel.modelId, MCU_MODEL_NAME: opencodeGoModel.displayName,
      MCU_MODEL_API: opencodeGoModel.api, MCU_MODEL_BASE_URL: opencodeGoModel.baseUrl,
      MCU_SANDBOX_MODE: 'workspace-write', MCU_COMMAND_ALLOWLIST: 'node', MCU_MODEL_MAX_TOKENS: '4096', MCU_MODEL_CONTEXT_WINDOW: '1000000' } })
  const page = await app.firstWindow()
  const view = () => page.evaluate(() => (window as unknown as { localDshHost: LocalDshBridge }).localDshHost.getView())
  const evidence = test.info().outputPath('live-coding-evidence')
  mkdirSync(evidence)
  writeFileSync(join(evidence, 'before.txt'), before.stdout + before.stderr)
  writeFileSync(join(evidence, 'before.ts'), readFileSync(source))
  try {
    await expect.poll(async () => (await view()).snapshot?.session.status).toBe('ready')
    expect((await view()).snapshot?.coding?.model?.modelId).toBe(opencodeGoModel.modelId)
    expect((await view()).snapshot?.coding?.model?.reasoningEffort).toBe(opencodeGoModel.reasoningEffort)
    expect((await view()).snapshot?.coding?.contextUsage?.contextWindow).toBe(1_000_000)
    const input = page.locator('[data-composer-input][contenteditable="true"]:visible')
    await input.fill('修复这个仓库真实的 workspacePath 路径处理缺陷。先读 workspace-path.ts 与 workspace-path.test.mjs，再用 exec_command 执行 node --test --test-isolation=none workspace-path.test.mjs 复现。然后仅编辑 workspace-path.ts，使合法 ..notes 名字可用，同时继续阻止真实越界、受保护的 .git/.mcu-desktop/.env*（不分大小写）、Windows ADS 和尾点空格别名。不要改测试或其它文件，不要移除 realpath 边界检查。完成后运行同一条测试确认通过，简要报告。只能使用工作区工具，项目命令会在工作区沙箱内直接执行。')
    await input.press('Enter')
    const decisions = new Set<string>()
    let started = false
    const deadline = Date.now() + 240_000
    while (Date.now() < deadline) {
      const current = await view()
      if (current.snapshot?.coding?.activeTurnId !== undefined) started = true
      for (const pending of current.snapshot?.pending ?? []) {
        if (decisions.has(pending.id)) continue
        // Approval is an independent test driver policy; a model cannot change this allowlist.
        expect(pending.command).toBe('node')
        expect(pending.args).toEqual(args)
        decisions.add(pending.id)
        await page.locator('[data-approval-key]').getByRole('button', { name: /^(允许一次|Allow once)$/u }).click()
      }
      if (started && current.snapshot?.coding?.activeTurnId === undefined) break
      await page.waitForTimeout(300)
    }
    const final = await view()
    const coding = final.snapshot!.coding!
    writeFileSync(join(evidence, 'tools.json'), JSON.stringify(coding.toolCalls, null, 2))
    expect(coding.activeTurnId).toBeUndefined()
    const commands = coding.toolCalls.filter(call => call.name === 'exec_command')
    expect(commands.length).toBeGreaterThanOrEqual(2)
    expect(commands[0]?.exitCode).not.toBe(0)
    expect(commands.at(-1)?.exitCode).toBe(0)
    expect(coding.toolCalls.some(call => call.name === 'edit_file' || call.name === 'write_file')).toBe(true)
    for (const mutation of coding.toolCalls.filter(call => ['edit_file', 'write_file', 'move_file', 'delete_file'].includes(call.name))) {
      expect(JSON.parse(mutation.args)).toMatchObject({ path: 'workspace-path.ts' })
    }
    expect(digest(source)).not.toBe(original)
    expect(digest(regression)).toBe(regressionHash)
    expect(digest(join(root, 'package.json'))).toBe(packageHash)
    expect(readdirSync(root).filter(name => !['.mcu-desktop', 'fixture-root', 'package.json', 'workspace-path.ts', 'workspace-path.test.mjs'].includes(name))).toEqual([])
    const after = spawnSync(process.execPath, args, { cwd: root, encoding: 'utf8' })
    writeFileSync(join(evidence, 'after.txt'), after.stdout + after.stderr)
    expect(after.status, after.stdout + after.stderr).toBe(0)
    copyFileSync(source, join(evidence, 'after.ts'))
    await page.locator('[data-turn-process][aria-expanded="false"]').click()
    const groups = page.locator('button[data-process-activity][aria-expanded="false"]:visible')
    for (let index = 0; index < 20 && await groups.count() > 0; index++) await groups.first().click()
    await page.locator('[data-tool="edit"] [role="button"], [data-tool="write"] [role="button"]').first().click()
    await page.screenshot({ path: join(evidence, 'desktop.png'), scale: 'css' })
    await test.info().attach('live-model-evidence', { path: join(evidence, 'tools.json'), contentType: 'application/json' })
    console.log(`LIVE_CODING_EVIDENCE ${evidence}`)
  } finally {
    await page.evaluate(async () => {
      const api = (window as unknown as { localDshHost: LocalDshBridge }).localDshHost
      const current = await api.getView()
      const coding = current.snapshot?.coding
      if (current.hostInstanceId && coding?.activeTurnId) await api.codingAction({ kind: 'abort', context: { hostInstanceId: current.hostInstanceId, workspaceId: coding.workspaceId, sessionId: coding.sessionId }, turnId: coding.activeTurnId })
    }).catch(() => undefined)
    await app.close()
    rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
    rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  }
})
