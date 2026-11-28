/**
 * CDP 驱动公共库：起真实 Electron（远程调试端口）→ 连页面 target → Runtime.evaluate。
 * 供 cdp-smoke.mjs / cdp-explore.mjs 共用。见 apps/desktop/e2e/README.md「CDP 直连」。
 */
import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createRunTemp } from './run-temp.mjs'

export const repo = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..')
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

/** CDP 测试统一使用的真实模型：OpenCode Go 的 DeepSeek V4.1 Flash（凭据读 ~/.pi/agent/auth.json）。 */
export const TEST_MODEL = { provider: 'opencode-go', id: 'deepseek-v4.1-flash', baseUrl: 'https://opencode.ai/inference/go/openai/v1', api: 'openai-completions' }

/** 临时 profile 的模型路由与 high 推理档；不含凭据。与 opencodeGoModel/opencodeGoPreferences 保持一致。 */
export const TEST_PREFERENCES = {
  defaultModelSelection: {
    providerId: TEST_MODEL.provider,
    modelId: TEST_MODEL.id,
    api: TEST_MODEL.api,
    baseUrl: TEST_MODEL.baseUrl,
    reasoningEffort: 'high',
  },
  uiModels: { overrides: [{ providerId: TEST_MODEL.provider, modelId: TEST_MODEL.id,
    reasoning: { low: 'low', high: 'high', max: 'max' } }] },
}

export function preflight() {
  const electronBin = process.platform === 'win32'
    ? join(repo, 'node_modules', 'electron', 'dist', 'electron.exe')
    : join(repo, 'node_modules', '.bin', 'electron')
  if (!existsSync(electronBin)) throw new Error('未找到 Electron，请先 pnpm install')
  if (!existsSync(join(repo, 'apps', 'desktop', 'lib', 'main.js')) || !existsSync(join(repo, '.dsh-reference', 'local-dist'))) {
    throw new Error('缺少构建产物：请先 pnpm build && pnpm desktop:dsh:build')
  }
  return electronBin
}

/** 启动真实 Electron + 本地 Host，返回 { app, userData, cdp, close }。
 * model 可选：{ provider, id, baseUrl, api } 经进程环境覆盖默认模型（不影响工作区 config），
 * 凭据仍从 ~/.pi/agent/auth.json 读取。 */
export async function launchApp({ port = 9400, extraArgs = [], extraEnv = {}, model, temporary, prepareUserData, logPath: logDestination } = {}) {
  const electronBin = preflight()
  temporary ??= createRunTemp('cdp')
  const userData = join(temporary.path, 'user-data')
  mkdirSync(userData, { recursive: true })
  writeFileSync(join(userData, 'preferences.json'), `${JSON.stringify(TEST_PREFERENCES, null, 2)}\n`, 'utf8')
  if (prepareUserData) await prepareUserData(userData)
  const env = { ...process.env, ...extraEnv }
  delete env.ELECTRON_RUN_AS_NODE
  delete env.MCU_PI_AGENT_DIR // 用默认 ~/.pi/agent 的真实凭据
  delete env.MCU_MODEL_API_KEY // 凭据只由 Pi 从 auth.json 读取
  delete env.COMMAND_GO_API_KEY // 不把旧路由密钥带进子进程
  // CDP 临时 profile 同时也是应用数据根，避免测试写入真实 ~/.mcustudio-harness。
  env.MCUSTUDIO_HOME ??= userData
  env.MCU_SKIP_LEGACY_IMPORT ??= '1'
  env.ELECTRON_ENABLE_LOGGING ??= '1'
  if (model) {
    env.MCU_MODEL_PROVIDER = model.provider
    env.MCU_MODEL_ID = model.id
    if (model.baseUrl) env.MCU_MODEL_BASE_URL = model.baseUrl
    if (model.api) env.MCU_MODEL_API = model.api
  }
  const app = spawn(electronBin, ['apps/desktop', '--dsh-local-host', `--remote-debugging-port=${port}`, `--user-data-dir=${userData}`, ...extraArgs],
    { cwd: repo, env, stdio: ['ignore', 'pipe', 'pipe'] })
  const logPath = logDestination ?? join(temporary.path, 'electron.log')
  let electronLog = ''
  const appendLog = chunk => {
    electronLog += chunk.toString()
    if (electronLog.length > 2_000_000) electronLog = electronLog.slice(-2_000_000)
  }
  app.stdout?.on('data', appendLog)
  app.stderr?.on('data', appendLog)
  const flushLog = () => {
    try {
      writeFileSync(logPath, electronLog, 'utf8')
    } catch {
      // The run may already be disposed; logs are best-effort.
    }
  }
  app.once('close', flushLog)
  let launchError
  app.once('error', error => { launchError = error })
  const exited = new Promise(resolve => app.once('close', resolve))
  const startup = new AbortController()
  let cdp
  let closing
  const close = () => {
    closing ??= (async () => {
      startup.abort()
      cdp?.close()
      app.kill()
      let deadline
      try {
        await Promise.race([exited, new Promise(resolve => { deadline = setTimeout(resolve, 5000) })])
        flushLog()
        if (!temporary.dispose()) console.warn(`Electron is still using temporary files: ${userData}`)
      } finally {
        clearTimeout(deadline)
      }
    })()
    return closing
  }
  try {
    if (app.pid !== undefined) temporary.trackProcess(app.pid)
    cdp = await Promise.race([
      listPage(port, startup.signal).then(page => connect(page.webSocketDebuggerUrl)),
      exited.then(() => { throw launchError ?? new Error('Electron exited before CDP was ready') }),
    ])
    return { app, userData, cdp, close }
  } catch (error) {
    try {
      await close()
    } catch (cleanupError) {
      console.warn(`Could not clean up ${userData}: ${cleanupError.message}`)
    }
    throw error
  }
}

async function listPage(port, signal) {
  for (let i = 0; i < 60; i++) {
    signal.throwIfAborted()
    try {
      const list = await (await fetch(`http://127.0.0.1:${port}/json/list`, { signal })).json()
      const page = list.find((t) => t.type === 'page')
      if (page?.webSocketDebuggerUrl) return page
    } catch { /* 端口还没起来 */ }
    await sleep(300)
  }
  throw new Error('CDP 页面 target 未就绪')
}

function connect(url) {
  return new Promise((res, rej) => {
    const ws = new WebSocket(url)
    const pending = new Map()
    let id = 0
    ws.onmessage = (e) => { const m = JSON.parse(e.data); if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id) } }
    ws.onerror = rej
    ws.onopen = () => res({
      send: (method, params = {}) => new Promise((r) => { const i = ++id; pending.set(i, r); ws.send(JSON.stringify({ id: i, method, params })) }),
      close: () => ws.close(),
    })
  })
}

/** 页面内求值；返回 {value} 或 {err}。 */
export async function evalIn(cdp, expression) {
  const r = await cdp.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true })
  if (r.result?.exceptionDetails) return { err: r.result.exceptionDetails.exception?.description ?? r.result.exceptionDetails.text ?? 'eval error' }
  return { value: r.result?.result?.value }
}

/** 轮询直到 expression 返回真值或超时。 */
export async function waitFor(cdp, expression, timeoutMs = 15000, stepMs = 300) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    const { value } = await evalIn(cdp, expression)
    if (value) return value
    await sleep(stepMs)
  }
  return undefined
}

/** 读取当前 Host 快照（JSON）。 */
export async function view(cdp) {
  const { value } = await evalIn(cdp, 'window.localDshHost.getView().then(v=>JSON.stringify(v))')
  try { return value ? JSON.parse(value) : undefined } catch { return undefined }
}

/** 等会话进入 ready/idle/failed。 */
export async function waitReady(cdp, timeoutMs = 30000) {
  return waitFor(cdp, '(async()=>{const v=await window.localDshHost.getView();return v.snapshot&&["ready","idle","failed"].includes(v.snapshot.session.status)?v.snapshot.session.status:null})()', timeoutMs)
}

/** 在 composer 输入框填入文本并发送（Enter=follow-up/普通发送，Ctrl+Enter=插话）。 */
export async function sendMessage(cdp, text, { steer = false } = {}) {
  const expr = `(async()=>{
    const input = document.querySelector('[data-composer-card] [data-composer-input][contenteditable="true"]')
    if (!input) return 'NOINPUT'
    input.focus()
    // 用 execCommand 写入文本，触发受控编辑器更新
    document.execCommand('insertText', false, ${JSON.stringify(text)})
    await new Promise(r=>setTimeout(r,120))
    input.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',code:'Enter',keyCode:13,which:13,bubbles:true,cancelable:true,${steer ? "ctrlKey:true," : ''}composed:true}))
    await new Promise(r=>setTimeout(r,120))
    return 'SENT'
  })()`
  return evalIn(cdp, expr)
}
