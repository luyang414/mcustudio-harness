import { spawn } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { lstatSync, mkdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { isAbsolute, join, relative, resolve } from 'node:path'
import { isPathInside } from '@agent-desktop/agent-host/path-safety'

export const projectHookFiles = {
  settings: '.claude/settings.json',
  script: '.claude/hooks/check-peripheral.cjs',
} as const
const maxBytes = 64 * 1024
const maxScriptBytes = 16 * 1024
const runVerifiedScript = `
  const { createRequire } = require('node:module')
  const { dirname } = require('node:path')
  const file = process.argv[1]
  const source = Buffer.from(process.env.MCU_PROJECT_HOOK_SOURCE, 'base64').toString('utf8')
  delete process.env.MCU_PROJECT_HOOK_SOURCE
  const module = { exports: {} }
  new Function('require', 'module', 'exports', '__filename', '__dirname', source)(
    createRequire(file), module, module.exports, file, dirname(file))
`

interface Diagnostic { file: string; line?: number; message: string }
interface ProjectHookResult {
  status: 'passed' | 'diagnostic' | 'not_checked' | 'execution_failed'
  diagnostics: Diagnostic[]
}

export interface ProjectHookView {
  state: 'enabled' | 'disabled' | 'unavailable'
  revision?: string
}

function digest(value: string | Buffer): string {
  return createHash('sha256').update(value).digest('hex')
}

function hookRevision(settingsSha256: string, scriptSha256: string): string {
  return digest(settingsSha256 + ':' + scriptSha256)
}

function readBounded(file: string): Buffer {
  const info = statSync(file)
  if (!info.isFile() || info.size > maxBytes) throw new Error('工程检查器文件无效或过大')
  const value = readFileSync(file)
  if (value.length > maxBytes) throw new Error('工程检查器文件过大')
  return value
}

function readHook(root: string) {
  const canonical = realpathSync(root)
  const settings = join(canonical, projectHookFiles.settings)
  if (lstatSync(settings, { throwIfNoEntry: false }) === undefined) return undefined
  const script = join(canonical, projectHookFiles.script)
  if (![settings, script].every(path => isPathInside(canonical, path))) throw new Error('工程检查器路径超出工程')
  const config = readBounded(settings)
  const { hooks } = JSON.parse(config.toString('utf8'))
  if (hooks === undefined) return undefined
  const event = hooks.PostToolUse
  if (Object.keys(hooks).length !== 1 || !Array.isArray(event) || event.length !== 1
    || event[0]?.matcher !== 'Write|Edit' || Object.keys(event[0]).length !== 2
    || !Array.isArray(event[0].hooks) || event[0].hooks.length !== 1) throw new Error('工程 Hook 配置超出支持范围')
  const rule = event[0].hooks[0]
  if (rule?.type !== 'command' || rule.command !== 'node' || Object.keys(rule).length !== 4
    || !Array.isArray(rule.args) || rule.args.length !== 1 || rule.args[0] !== '${CLAUDE_PROJECT_DIR}/' + projectHookFiles.script
    || !Number.isInteger(rule.timeout) || rule.timeout < 1 || rule.timeout > 5) throw new Error('工程检查器配置无效')
  const scriptBytes = readBounded(script)
  if (scriptBytes.length > maxScriptBytes) throw new Error('工程检查脚本过大')
  const revision = hookRevision(digest(config), digest(scriptBytes))
  return { root: canonical, revision, script, scriptBytes, timeout: Number(rule.timeout) * 1000 }
}

function grantFile(root: string, home: string | undefined): string | undefined {
  if (home === undefined || !isAbsolute(home)) return undefined
  const file = join(home, 'project-hook-grants', digest(root) + '.json')
  if (!isPathInside(home, file) || isPathInside(root, file) || isPathInside(root, home)) return undefined
  return file
}

function grantedRevision(root: string, home: string | undefined): string | undefined {
  try {
    const file = grantFile(root, home)
    if (file === undefined || lstatSync(file, { throwIfNoEntry: false })?.isFile() !== true) return undefined
    const grant = JSON.parse(readBounded(file).toString('utf8'))
    return grant.root === root && typeof grant.revision === 'string' ? grant.revision : undefined
  } catch { return undefined }
}

export function inspectProjectHook(root: string, home: string | undefined): ProjectHookView | undefined {
  try {
    const hook = readHook(root)
    return hook === undefined ? undefined : { state: grantedRevision(hook.root, home) === hook.revision ? 'enabled' : 'disabled', revision: hook.revision }
  } catch { return { state: 'unavailable' } }
}

export function setProjectHookEnabled(root: string, home: string, revision: string, value: boolean): void {
  const hook = readHook(root)
  if (hook?.revision !== revision) throw new Error('工程检查器已变更，请重新读取并确认')
  const file = grantFile(hook.root, home)
  if (file === undefined) throw new Error('工程检查器授权目录不可用')
  if (!value) {
    rmSync(file, { force: true })
    return
  }
  mkdirSync(join(home, 'project-hook-grants'), { recursive: true })
  const temp = file + '.' + randomUUID() + '.tmp'
  try {
    writeFileSync(temp, JSON.stringify({ root: hook.root, revision }), { flag: 'wx', mode: 0o600 })
    renameSync(temp, file)
  } finally { rmSync(temp, { force: true }) }
}

export function enableGeneratedProjectHook(root: string, home: string, settingsSha256: string, scriptSha256: string): void {
  setProjectHookEnabled(root, home, hookRevision(settingsSha256, scriptSha256), true)
}

function parseResult(output: string): ProjectHookResult {
  const envelope = JSON.parse(output)
  if (envelope === null || typeof envelope !== 'object' || Array.isArray(envelope)) throw new Error('检查结果格式错误')
  if (Object.keys(envelope).length === 0) return { status: 'not_checked', diagnostics: [] }
  const specific = envelope.hookSpecificOutput
  if (specific?.hookEventName !== 'PostToolUse') throw new Error('检查结果事件无效')
  if (specific.additionalContext === undefined) return { status: 'passed', diagnostics: [] }
  const result = JSON.parse(specific.additionalContext)
  if ((result?.status !== 'diagnostic' && result?.status !== 'not_checked') || !Array.isArray(result.diagnostics)
    || result.diagnostics.length < 1 || result.diagnostics.length > 24) throw new Error('检查诊断格式无效')
  const diagnostics: Diagnostic[] = result.diagnostics.map((item: Diagnostic) => {
    if (item === null || typeof item?.file !== 'string' || item.file.length > 512 || /[\r\n]/u.test(item.file)
      || typeof item.message !== 'string' || item.message.length > 1024
      || (item.line !== undefined && (!Number.isSafeInteger(item.line) || item.line < 1))) throw new Error('检查诊断字段无效')
    return item.line === undefined ? { file: item.file, message: item.message } : { file: item.file, line: item.line, message: item.message }
  })
  return { status: result.status, diagnostics }
}

function runHook(hook: NonNullable<ReturnType<typeof readHook>>, tool: 'Write' | 'Edit', path: string, signal?: AbortSignal): Promise<ProjectHookResult> {
  return new Promise((done, fail) => {
    const child = spawn(process.execPath, ['--input-type=commonjs', '-e', runVerifiedScript, '--', hook.script], {
      cwd: hook.root, shell: false, windowsHide: true, signal,
      env: {
        SystemRoot: process.env.SystemRoot, WINDIR: process.env.WINDIR,
        MCU_PROJECT_HOOK_SOURCE: hook.scriptBytes.toString('base64'),
        ...(process.versions.electron === undefined ? {} : { ELECTRON_RUN_AS_NODE: '1' }),
      },
      stdio: ['pipe', 'pipe', 'ignore'],
    })
    const stop = (error: Error) => {
      clearTimeout(deadline)
      child.kill()
      child.stdin.destroy()
      child.stdout.destroy()
      fail(error)
    }
    const deadline = setTimeout(() => stop(new Error('检查超时')), hook.timeout)
    let output = ''
    let bytes = 0
    child.stdout.setEncoding('utf8')
    child.stdout.on('data', (chunk: string) => {
      bytes += Buffer.byteLength(chunk, 'utf8')
      if (bytes <= maxBytes) output += chunk
      else stop(new Error('检查输出过大'))
    })
    child.on('error', stop)
    child.stdin.on('error', () => { /* Exit status determines the result. */ })
    child.on('close', code => {
      clearTimeout(deadline)
      if (code !== 0) {
        fail(new Error('检查进程退出失败'))
        return
      }
      try { done(parseResult(output)) } catch (error) { fail(error) }
    })
    child.stdin.end(JSON.stringify({
      hook_event_name: 'PostToolUse', tool_name: tool, cwd: hook.root,
      tool_input: { file_path: path }, tool_response: { filePath: path },
    }))
  })
}

export function createProjectHook(root: string, home: string | undefined) {
  return async (tool: 'Write' | 'Edit', path: string, signal?: AbortSignal) => {
    if (home === undefined || signal?.aborted) return undefined
    let result: ProjectHookResult
    try {
      const canonical = realpathSync(root)
      const granted = grantedRevision(canonical, home)
      if (granted === undefined) return undefined
      const hook = readHook(canonical)
      if (hook?.revision !== granted) {
        const summary = '工程检查 not_checked。配置或脚本已变更，请在项目中重新启用。'
        return { summary, feedback: summary }
      }
      const candidate = resolve(hook.root, path)
      if (!isPathInside(hook.root, candidate)) return undefined
      const actual = realpathSync(candidate)
      if (relative(hook.root, actual) === '') return undefined
      result = await runHook(hook, tool, actual, signal)
    } catch (error) {
      const message = error instanceof Error ? error.message : '未知错误'
      result = { status: 'execution_failed', diagnostics: [{ file: path, message: '工程检查未完成。' + message }] }
    }
    if (result.status === 'not_checked' && result.diagnostics.length === 0) return undefined
    const detail = result.diagnostics.map(item => item.file + (item.line === undefined ? '' : ':' + item.line) + ' ' + item.message).join('\n')
    const summary = '工程检查 ' + result.status + (detail ? '\n' + detail : '')
    return { summary, ...(result.status === 'passed' ? {} : { feedback: summary }) }
  }
}
