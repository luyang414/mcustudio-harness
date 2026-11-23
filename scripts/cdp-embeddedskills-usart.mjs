#!/usr/bin/env node
/**
 * Real-model + CDP session test for the USART embeddedskills loop.
 *
 * One fresh Electron/DSH session per project. The model must use the bundled
 * workflow/keil/pyocd/serial skills, then the driver independently re-runs the
 * build/flash/debug/serial baseline on the same workspace.
 */
import { spawnSync } from 'node:child_process'
import { createServer } from 'node:net'
import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { evalIn, launchApp, sendMessage, sleep, view, waitReady } from './lib/cdp-driver.mjs'
import { createRunTemp } from './lib/run-temp.mjs'
import {
  PROJECTS, build, com, debug, flash, gdb, pack, prepare, probe, python, sourceHashes, uv4, verifySerial,
} from './usart-hil-baseline.mjs'

const repo = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const args = process.argv.slice(2)
const valueOf = flag => {
  const index = args.indexOf(flag)
  return index >= 0 ? args[index + 1] : undefined
}
const MODEL_PRESETS = {
  go: { provider: 'opencode-go', id: 'deepseek-v4.1-flash', api: 'openai-completions', baseUrl: 'https://opencode.ai/inference/go/openai/v1', reasoningEffort: 'high' },
  beam: { provider: 'opencode-go', id: 'beam-free', api: 'openai-completions', baseUrl: 'https://opencode.ai/inference/go/openai/v1', reasoningEffort: 'high' },
  hy4: { provider: 'opencode-go', id: 'hy4-flash-free', api: 'openai-completions', baseUrl: 'https://opencode.ai/inference/go/openai/v1', reasoningEffort: 'high' },
  iceman: { provider: 'opencode-go', id: 'iceman-contributor-free', api: 'openai-completions', baseUrl: 'https://opencode.ai/inference/go/openai/v1' },
  free: { provider: 'opencode', id: 'deepseek-v4.1-flash-free', api: 'openai-completions', baseUrl: 'https://opencode.ai/inference/openai/v1', reasoningEffort: 'high' },
}
const modelName = valueOf('--model') ?? process.env.MCU_USART_MODEL ?? 'hy4'
const model = MODEL_PRESETS[modelName]
if (model === undefined) throw new Error(`Unknown model preset: ${modelName} (use go, beam, hy4, iceman or free)`)
const projectArg = valueOf('--project') ?? 'USART_HyperTerminal_IT'
const output = resolve(valueOf('--output') ?? join(tmpdir(), `mcu-usart-model-${Date.now()}`))
const timeoutMs = Number(valueOf('--timeout') ?? 900_000)
const keepOpen = args.includes('--keep-open')
const discovery = args.includes('--discovery')
const freePort = () => new Promise((resolvePort, reject) => {
  const server = createServer()
  server.once('error', reject)
  server.listen(0, '127.0.0.1', () => {
    const address = server.address()
    const value = typeof address === 'object' && address !== null ? address.port : 0
    server.close(() => resolvePort(value))
  })
})
const port = Number(valueOf('--port') ?? await freePort())
const root = join(output, 'workspace')
const pythonExe = process.env.MCU_PYTHON ?? spawnSync('where', ['python'], { encoding: 'utf8', windowsHide: true }).stdout?.split(/\r?\n/u)[0]?.trim() ?? 'python'
const trustedPath = [dirname(pythonExe), dirname(uv4), dirname(gdb), process.env.PATH ?? ''].filter(Boolean).join(';')
const readOnlyRoots = [dirname(pack), join(root, 'sdk', 'Packs'), dirname(dirname(uv4)), dirname(uv4), dirname(gdb), dirname(pythonExe)].join(delimiter)
const approvalLog = []

const SKILL_ROOT = join(repo, 'apps', 'agent-host', 'resources', 'embeddedskills').replaceAll('\\', '/').toLowerCase()

function allowedCommand(pending) {
  if (pending.sandboxMode === 'danger-full-access') return false
  const command = String(pending.command ?? '').replaceAll('\\', '/').toLowerCase()
  const pythonCommand = command === pythonExe.replaceAll('\\', '/').toLowerCase()
  const argv = Array.isArray(pending.args) ? pending.args.map(String) : []
  const joined = argv.join(' ').replaceAll('\\', '/').toLowerCase()
  if (/pyocd_tool\.py/iu.test(joined) && /(?:^|\s)(?:erase|--mass)(?:\s|$)/iu.test(joined)) return false
  if (pythonCommand || /(?:^|\/)(?:python|python3|py)(?:\.exe)?$/u.test(command)) {
    if (argv.length === 1 && /^(?:--version|-V|-0p)$/u.test(argv[0])) return true
    const cIndex = argv.indexOf('-c')
    if (argv[0] === '-m' && /^json\.tool$/u.test(argv[1] ?? '')) return true
    if (cIndex >= 0) {
      const code = argv.slice(cIndex + 1).join(' ')
      const evidenceWrite = /\.embeddedskills[\\/]evidence/iu.test(code)
      const pyocdTargets = /subprocess\.(?:check_output|run)\([^)]*['"]-m['"]\s*,\s*['"]pyocd['"]/iu.test(code)
        && /\b(?:list|targets)\b/iu.test(code)
      const dangerous = /(?:subprocess|os\.system|os\.popen|os\.remove|os\.unlink|os\.rename|os\.replace|write_text|write_bytes|shutil\.(?!which|copy|copyfile|copy2)|socket|urllib|requests|eval\(|exec\()/iu.test(code)
      const unsafeWrite = /(?:open\([^)]*,\s*['"][^'"]*[wax]|\.write\(|\.truncate\()/iu.test(code) && !evidenceWrite
      return (!dangerous || pyocdTargets) && !unsafeWrite
    }
    if (joined.includes('.embeddedskills/') && /\.py(?:\s|$)/u.test(joined)) return true
    if (/\.py(?:\s|$)/u.test(joined) && !/[a-z]:[\\/]/iu.test(joined)) return true
    return ((joined.includes(SKILL_ROOT) || joined.includes('/embeddedskills/')) && /\.py(?:\s|$)/u.test(joined)) || joined.includes('-m pyocd')
  }
  if (/(?:^|\/)where(?:\.exe)?$/u.test(command)) {
    return argv.length > 0 && argv.every(arg => !/[;&|<>`$]/u.test(arg) && !arg.includes('..'))
  }
  if (/(?:^|\/)cmd(?:\.exe)?$/u.test(command)) {
    if (String(argv[0] ?? '').toLowerCase() !== '/c') return false
    const rest = argv.slice(1)
    if (rest.length === 0) return false
    const line = rest.join(' ')
    const ifExist = /^if exist "[^"]+" \(echo [A-Za-z0-9_]+\) else \(echo [A-Za-z0-9_]+\)$/u.test(line)
    const whereTool = rest.length === 2 && rest[0].toLowerCase() === 'where' && /^[A-Za-z0-9_.-]+$/u.test(rest[1])
    const dirQuery = rest[0].toLowerCase() === 'dir'
      && rest.slice(1).every(arg => !/[|&<>;`$]/u.test(arg) && !arg.includes('..'))
    return ifExist || whereTool || dirQuery
  }
  if (/(?:^|\/)certutil(?:\.exe)?$/u.test(command)) {
    return argv.length === 3 && /^-hashfile$/iu.test(argv[0]) && /^sha256$/iu.test(argv[2])
  }
  if (/(?:^|\/)cmd(?:\.exe)?$/u.test(command)) {
    return argv.length >= 3 && /^\/c$/iu.test(argv[0]) && /^dir$/iu.test(argv[1])
      && argv.slice(2).every(arg => !/[;&|<>`$]/u.test(arg))
  }
  if (/(?:^|\/)(?:powershell|pwsh)(?:\.exe)?$/u.test(command)) {
    const text = argv.join(' ')
    return /(?:Get-FileHash|Get-Item)/iu.test(text) && !/(?:Set-|Remove-|New-|Start-|Invoke-|Out-File|>)/iu.test(text)
  }
  if (/(?:^|\/)uv4(?:\.exe)?$/u.test(command)) return true
  if (/(?:^|\/)pyocd(?:\.exe)?$/u.test(command)) return true
  if (/(?:^|\/)arm-none-eabi-gdb(?:\.exe)?$/u.test(command)) return true
  return false
}

async function answerAll(cdp, seen, snapshot) {
  snapshot ??= await view(cdp)
  const coding = snapshot?.snapshot?.coding
  if (coding === undefined || snapshot?.hostInstanceId === undefined) return
  for (const question of coding.questions ?? []) {
    if (question.status !== 'waiting' || seen.has(question.questionId)) continue
    seen.add(question.questionId)
    const answers = question.questions.map(item => {
      const options = item.options ?? []
      const chosen = options.find(option => /workspace-write|工作区内|Python|保持/iu.test(option.label))
        ?? options.find(option => option.label.includes(com))
        ?? options.find(option => option.id === '2')
        ?? options[0]
      if (chosen === undefined) throw new Error(`Question has no answer option: ${item.text}`)
      return { id: item.id, selected: [chosen.id] }
    })
    const action = {
      kind: 'answerQuestion',
      context: {
        hostInstanceId: snapshot.hostInstanceId,
        workspaceId: coding.workspaceId,
        sessionId: coding.sessionId,
      },
      questionId: question.questionId,
      turnId: question.turnId,
      callId: question.callId,
      revision: question.revision,
      answers,
    }
    const result = await evalIn(cdp, `window.localDshHost.codingAction(${JSON.stringify(action)})`)
    approvalLog.push({ question: question.questions.map(item => item.text), answers, result: result.value ?? result.err })
  }
}

async function decideAll(cdp, seen, snapshot) {
  snapshot ??= await view(cdp)
  const coding = snapshot?.snapshot?.coding
  if (coding === undefined || snapshot?.hostInstanceId === undefined) return
  for (const pending of snapshot.snapshot?.pending ?? []) {
    if (seen.has(pending.id)) continue
    seen.add(pending.id)
    const allowed = allowedCommand(pending)
    const action = {
      kind: 'decide',
      context: {
        hostInstanceId: snapshot.hostInstanceId,
        workspaceId: coding.workspaceId,
        sessionId: coding.sessionId,
      },
      turnId: coding.activeTurnId,
      runId: pending.runId,
      approvalId: pending.id,
      decision: allowed ? 'approved' : 'denied',
    }
    const result = await evalIn(cdp, `window.localDshHost.codingAction(${JSON.stringify(action)})`)
    approvalLog.push({
      id: pending.id, tool: pending.toolName, command: pending.command, args: pending.args,
      sandboxMode: pending.sandboxMode, allowed, result: result.value ?? result.err,
    })
  }
}

function projectConfig(project, name) {
  const config = PROJECTS[name]
  const path = join(project, '.embeddedskills', 'config.json')
  let current = {}
  if (existsSync(path)) {
    try { current = JSON.parse(readFileSync(path, 'utf8')) } catch { current = {} }
  }
  const merged = {
    ...current,
    workflow: {
      build_backend: 'keil',
      flash_backend: 'pyocd',
      debug_backend: 'pyocd',
      firmware: 'MDK-ARM/Output/Project.hex',
      elf: 'MDK-ARM/Output/Project.axf',
      keil: { project: 'MDK-ARM/Project.uvprojx', target: 'Project' },
      pyocd: { target: 'PY32F072xB', pack, probe, frequency: 1000000 },
    },
    keil: { project: 'MDK-ARM/Project.uvprojx', target: 'Project', log_dir: '.embeddedskills/build' },
    pyocd: { target: 'PY32F072xB', pack, probe, frequency: 1000000, gdb_port: 3333 },
    serial: { port: com, baudrate: config.baud, bytesize: 8, parity: 'none', stopbits: 1 },
  }
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, `${JSON.stringify(merged, null, 2)}\n`, 'utf8')
}

function promptFor(name) {
  const config = PROJECTS[name]
  if (discovery) {
    return `帮我跑一下这个 PY32F072-STK 的 ${name} 例子，编译烧录后调试一下，再确认串口收发正常。板子、DAP 和串口都接着，具体端口你自己看。`
  }
  const expectations = config.scenario === 'autobaud'
    ? `串口 ${com}@${config.baud}：复位后发送单字节 0x7F，应返回 “Auto BaudRate Test”。`
    : config.scenario === 'indefinite'
      ? `串口 ${com}@${config.baud}：复位后发送 01..10（16 字节），应逐字节原样回显，无额外结束语。`
      : `串口 ${com}@${config.baud}：先捕获复位后的开始提示（包含 “based on ${config.mode}”），再发送 12 字节 01..0C，应原样回显并出现 “Example Finished”。`
  return [
    `这是一个 PY32F072-STK 的 ${name} 工程。请完成一次可复现的编译→烧录→调试→串口闭环。`,
    '只能使用工作区工具；每一步都要保留真实命令回执、JSON、日志或原始字节作为证据。',
    '先 read_skill 读取 workflow、keil、pyocd、terminal、serial 的说明，再按实际工具执行；不要修改工程源码，不要 mass erase。',
    'exec_command 一律使用 workspace-write；embeddedskills 目录在工作区外，但只读执行技能脚本是允许的，不要使用 danger-full-access。',
    '工作区 .embeddedskills/config.json 和用户级 embeddedskills/tools.json 已给出已验证的工程、Target、Pack、探针和串口配置；直接信任并复用，不要反复探测环境。',
    `已知工具：Python=${python}，UV4=${uv4}，arm-none-eabi-gdb=${gdb}；pyOCD 通过 “python -m pyocd” 使用，不要求 pyocd.exe。如果路径可用就直接使用，不要安装或修改系统工具。`,
    '编译：Keil MDK-ARM/Project.uvprojx 的 Project Target，确认 0 errors，产物为 MDK-ARM/Output/Project.hex 和 .axf。',
    `烧录：pyOCD，target PY32F072xB，pack ${pack}，探针 ${probe}，烧录后复位。`,
    `调试：用 pyOCD GDB 连接，命中 ${config.debugBreak}，记录 PC、SP、调用栈；可用 pyocd_gdb.py 或 pyOCD GDB Server + arm-none-eabi-gdb。`,
    `串口验证：${expectations}`,
    '完成后报告每一步的实际结果、证据路径和任何失败；不要把模型文字当作成功证据。',
  ].join('\n')
}

async function runModel(name) {
  const evidence = join(output, name)
  mkdirSync(evidence, { recursive: true })
  const project = await prepare(root, name)
  if (discovery) rmSync(join(project, '.embeddedskills'), { recursive: true, force: true })
  else projectConfig(project, name)
  const before = sourceHashes(project)
  let discoveryInfo
  const prompt = promptFor(name)
  writeFileSync(join(evidence, 'prompt.txt'), prompt)
  const temporary = createRunTemp('cdp')
  const app = await launchApp({
    port,
    model,
    temporary,
    logPath: join(evidence, 'electron.log'),
    extraEnv: {
      MCU_WORKSPACE_ROOT: project,
      MCU_SANDBOX_MODE: 'workspace-write',
      MCU_PYTHON: pythonExe,
      MCU_TRUSTED_PATH: trustedPath,
      MCU_READ_ONLY_ROOTS: [readOnlyRoots, join(temporary.path, 'user-data', 'embeddedskills')].join(delimiter),
      MCU_DESKTOP_HIDDEN: process.env.MCU_DESKTOP_HIDDEN ?? '1',
    },
    prepareUserData: userData => {
      const preferencesPath = join(userData, 'preferences.json')
      const preferences = JSON.parse(readFileSync(preferencesPath, 'utf8'))
      preferences.defaultPermissionMode = 'workspace-write'
      preferences.defaultModelSelection = {
        providerId: model.provider,
        modelId: model.id,
        api: model.api,
        baseUrl: model.baseUrl,
        reasoningEffort: model.reasoningEffort,
      }
      if (model.id === 'hy4-flash-free') {
        preferences.uiModels = {
          overrides: [{
            providerId: model.provider,
            modelId: model.id,
            reasoning: { high: 'high' },
          }],
        }
      }
      writeFileSync(preferencesPath, `${JSON.stringify(preferences, null, 2)}\n`, 'utf8')
      const tools = {
        tools: {
          uv4: join(process.env.LOCALAPPDATA ?? '', 'Keil_v5', 'UV4', 'UV4.exe'),
          gcc: join(process.env.USERPROFILE ?? '', '.eide', 'tools', 'gcc_arm', 'bin', 'arm-none-eabi-gcc.exe'),
          gdb: join(process.env.USERPROFILE ?? '', '.eide', 'tools', 'gcc_arm', 'bin', 'arm-none-eabi-gdb.exe'),
          make: join(process.env.USERPROFILE ?? '', '.eide', 'bin', 'builder', 'msys', 'bin', 'make.exe'),
        },
      }
      mkdirSync(join(userData, 'embeddedskills'), { recursive: true })
      writeFileSync(join(userData, 'embeddedskills', 'tools.json'), `${JSON.stringify(tools, null, 2)}\n`, 'utf8')
    },
  })
  const seen = new Set()
  const answered = new Set()
  const observedToolCalls = new Map()
  const observedText = new Set()
  try {
    const status = await waitReady(app.cdp)
    if (status !== 'ready') throw new Error(`Session not ready: ${status}`)
    let readyView = await view(app.cdp)
    let activeModel = readyView?.snapshot?.coding?.model
    if (activeModel?.reasoningEffort !== model.reasoningEffort) {
      const coding = readyView?.snapshot?.coding
      if (readyView?.hostInstanceId === undefined || coding === undefined) {
        throw new Error('Coding session is unavailable before model selection')
      }
      const action = {
        kind: 'selectModel',
        context: {
          hostInstanceId: readyView.hostInstanceId,
          workspaceId: coding.workspaceId,
          sessionId: coding.sessionId,
        },
        providerId: model.provider,
        modelId: model.id,
        reasoningEffort: model.reasoningEffort,
      }
      await evalIn(app.cdp, `window.localDshHost.codingAction(${JSON.stringify(action)})`)
      await sleep(500)
      readyView = await view(app.cdp)
      activeModel = readyView?.snapshot?.coding?.model
    }
    if (activeModel?.reasoningEffort !== model.reasoningEffort) {
      throw new Error(`Expected reasoning effort ${model.reasoningEffort}, got ${activeModel?.reasoningEffort ?? 'undefined'}`)
    }
    const sent = await sendMessage(app.cdp, prompt)
    if (sent.value !== 'SENT') throw new Error(`Composer did not send prompt: ${JSON.stringify(sent)}`)
    let started = false
    let lastSnapshot
    let lastCoding
    const deadline = Date.now() + timeoutMs
    while (Date.now() < deadline) {
      const snapshot = await view(app.cdp).catch(() => ({ connection: 'disconnected' }))
      const coding = snapshot?.snapshot?.coding
      const runState = snapshot?.snapshot?.runState
      for (const call of coding?.toolCalls ?? []) {
        observedToolCalls.set(call.id ?? `${call.name}:${call.args}`, call)
      }
      for (const message of coding?.messages ?? []) {
        for (const block of message.blocks ?? []) {
          if (block.type === 'text' && block.text) observedText.add(block.text)
        }
      }
      if (coding !== undefined) {
        lastSnapshot = snapshot
        lastCoding = coding
      }
      if (coding?.activeTurnId !== undefined) started = true
      if (started && snapshot?.connection !== 'connected') break
      const waitingQuestions = (coding?.questions ?? []).filter(question => question.status === 'waiting')
      if (seen.size === 0 && (snapshot?.snapshot?.pending ?? []).length === 0 && waitingQuestions.length === 0 && !started) {
        await sleep(250)
        continue
      }
      await answerAll(app.cdp, answered, snapshot)
      await decideAll(app.cdp, seen, snapshot)
      if (started && coding?.activeTurnId === undefined && runState !== 'running') break
      if (runState === 'failed') break
      await sleep(500)
    }
    const allToolCalls = [...observedToolCalls.values()]
    const final = await view(app.cdp).catch(() => ({ connection: 'disconnected' }))
    const coding = final?.snapshot?.coding
    if (final?.connection !== 'connected' || coding === undefined) {
      writeFileSync(join(evidence, 'view.json'), JSON.stringify(final ?? {}, null, 2))
      writeFileSync(join(evidence, 'view-last.json'), JSON.stringify(lastSnapshot ?? {}, null, 2))
      writeFileSync(join(evidence, 'approvals.json'), JSON.stringify(approvalLog, null, 2))
      writeFileSync(join(evidence, 'messages.json'), JSON.stringify(lastCoding?.messages ?? [], null, 2))
      writeFileSync(join(evidence, 'tools.json'), JSON.stringify(allToolCalls, null, 2))
      throw new Error(`Host disconnected before final evidence: connection=${final?.connection ?? 'unknown'} lastTurn=${lastCoding?.activeTurnId ?? 'none'} approvals=${approvalLog.length}`)
    }
    if (coding?.activeTurnId !== undefined) {
      writeFileSync(join(evidence, 'view.json'), JSON.stringify(final ?? {}, null, 2))
      writeFileSync(join(evidence, 'approvals.json'), JSON.stringify(approvalLog, null, 2))
      writeFileSync(join(evidence, 'messages.json'), JSON.stringify(coding?.messages ?? [], null, 2))
      writeFileSync(join(evidence, 'tools.json'), JSON.stringify(allToolCalls, null, 2))
      throw new Error('Model turn did not finish before timeout')
    }
    const after = sourceHashes(project)
    const changed = Object.keys({ ...before, ...after }).filter(key => before[key] !== after[key])
    if (changed.length > 0) throw new Error(`Model changed project source: ${changed.join(', ')}`)
    writeFileSync(join(evidence, 'view.json'), JSON.stringify(final, null, 2))
    writeFileSync(join(evidence, 'approvals.json'), JSON.stringify(approvalLog, null, 2))
    writeFileSync(join(evidence, 'messages.json'), JSON.stringify(coding?.messages ?? [], null, 2))
    writeFileSync(join(evidence, 'tools.json'), JSON.stringify(allToolCalls, null, 2))
    const skillCalls = allToolCalls.filter(call => call.name === 'read_skill')
    const doerCalls = allToolCalls.filter(call => call.name === 'exec_command')
    const callNames = allToolCalls.map(call => call.name)
    const firstSkill = callNames.indexOf('read_skill')
    const firstExec = callNames.indexOf('exec_command')
    const text = [...observedText].join('\n')
    if (skillCalls.length === 0) throw new Error('Model did not call read_skill')
    if (doerCalls.length === 0) throw new Error('Model did not execute any commands')
    if (!/Project\.hex|pyocd|GDB|串口|COM/u.test(text)) throw new Error('Model final report lacks expected evidence terms')
    if (discovery) {
      const loadedNames = new Set()
      for (const call of skillCalls) {
        try {
          const parsed = JSON.parse(String(call.args ?? '{}'))
          if (typeof parsed.name === 'string') loadedNames.add(parsed.name)
        } catch { /* Ignore malformed tool-call display. */ }
      }
      for (const required of ['workflow', 'keil', 'pyocd', 'serial']) {
        if (!loadedNames.has(required)) throw new Error(`Skill was not loaded: ${required}`)
      }
      const approved = approvalLog
        .filter(entry => entry.allowed === true && Array.isArray(entry.args))
        .map(entry => `${entry.command} ${entry.args.join(' ')}`)
      const commandText = approved.join('\n')
      const workspaceConfig = (() => {
        try {
          return JSON.parse(readFileSync(join(project, '.embeddedskills', 'config.json'), 'utf8'))
        } catch { return {} }
      })()
      const configuredPort = workspaceConfig?.serial?.port
      const packCopied = approved.some(line => /(?:copy|cp|shutil)[^\n]*\.pack/iu.test(line))
      const dangerRequests = approvalLog.filter(entry => entry.sandboxMode === 'danger-full-access').length
      const deniedCommands = approvalLog.filter(entry => entry.allowed === false).length
      const workflowCalls = approved.filter(line => /workflow\.py/iu.test(line)).length
      const skillBeforeExec = firstSkill >= 0 && (firstExec < 0 || firstSkill < firstExec)
      const toolResults = (coding?.toolCalls ?? [])
        .filter(call => call.name === 'exec_command')
        .map(call => String(call.result ?? ''))
        .join('\n')
      const config = PROJECTS[name]
      const serialPattern = config.scenario === 'autobaud'
        ? /Auto BaudRate Test/iu
        : config.scenario === 'indefinite'
          ? /(?:\\x0?1|01)[^\n]{0,160}?(?:\\x10|10)/iu
          : new RegExp(`based on ${config.mode}`, 'iu')
      const serialEvidence = serialPattern.test(toolResults)
        && (config.scenario !== 'fixed12' || /Example Finished/iu.test(toolResults))
      discoveryInfo = {
        probeExplicit: commandText.includes(probe),
        serialExplicit: commandText.includes(com),
        configuredPort, serialEvidence, packCopied, dangerRequests, deniedCommands, workflowCalls, skillBeforeExec,
      }
      if (!skillBeforeExec) throw new Error('Model executed commands before loading a skill')
      const discovered = /workflow\.py.*(?:doctor|recommend)/iu.test(commandText)
        || (/pyocd_tool\.py.*\blist\b/iu.test(commandText) && /serial_scan\.py/iu.test(commandText))
      if (!discovered) throw new Error('Model did not discover probe/serial before execution')
      if (!commandText.includes(com) && configuredPort !== com && !serialEvidence) {
        throw new Error(`Model did not use the detected target serial port: ${com}`)
      }
      if (packCopied) throw new Error('Model copied a CMSIS Pack instead of using the SDK Pack in place')
      if (dangerRequests > 0) throw new Error('Model requested danger-full-access instead of workspace-write')
      const find = pattern => approved.findIndex(line => pattern.test(line))
      const buildIndex = find(/keil_build\.py/iu)
      const flashIndex = find(/pyocd_tool\.py\b.*\bflash\b/iu)
      const debugIndex = find(/(?:pyocd_gdb\.py|pyocd.*gdbserver|arm-none-eabi-gdb)/iu)
      const serialIndex = find(/serial_(?:send|log|monitor|hex)\.py/iu)
      if (buildIndex < 0 || flashIndex < 0 || debugIndex < 0 || serialIndex < 0
        || !(buildIndex < flashIndex && flashIndex < debugIndex && flashIndex < serialIndex)) {
        throw new Error(`Unexpected discovery trajectory: build=${buildIndex} flash=${flashIndex} debug=${debugIndex} serial=${serialIndex}`)
      }
    }

    // Independent mechanical oracle on the same workspace.
    const buildResult = build(project, evidence)
    const flashResult = flash(project, buildResult, evidence)
    const debugResult = debug(project, buildResult, evidence, PROJECTS[name])
    const serialResult = await verifySerial(project, PROJECTS[name], evidence)
    const receipt = {
      project: name, status: 'ok', model: model.id, reasoningEffort: model.reasoningEffort,
      mode: discovery ? 'discovery' : 'preset',
      ...(discoveryInfo === undefined ? {} : { discovery: discoveryInfo }),
      skills: skillCalls.map(call => call.args), commands: approvalLog.filter(entry => entry.tool === 'exec_command').length,
      build: { hex: buildResult.artifacts.hex_file, errors: buildResult.metrics.errors },
      flash: { programmed: flashResult.details.programmed ?? 0, identical: flashResult.details.identical ?? 0 },
      debug: { pc: debugResult.details.registers.pc, breakpoint: PROJECTS[name].debugBreak },
      serial: serialResult,
      sourceChanged: changed,
    }
    writeFileSync(join(evidence, 'receipt.json'), JSON.stringify(receipt, null, 2))
    return receipt
  } catch (error) {
    const receipt = { project: name, status: 'failed', error: error instanceof Error ? error.message : String(error) }
    writeFileSync(join(evidence, 'receipt.json'), JSON.stringify(receipt, null, 2))
    return receipt
  } finally {
    try {
      const lifecycle = join(app.userData, 'logs', 'desktop-lifecycle.jsonl')
      if (existsSync(lifecycle)) copyFileSync(lifecycle, join(evidence, 'desktop-lifecycle.jsonl'))
    } catch { /* Evidence copy is best-effort. */ }
    if (!keepOpen) await app.close()
  }
}

async function main() {
  const names = projectArg === 'all' ? Object.keys(PROJECTS) : [projectArg]
  for (const name of names) {
    if (PROJECTS[name] === undefined) throw new Error(`Unknown project: ${name}`)
  }
  mkdirSync(output, { recursive: true })
  mkdirSync(root, { recursive: true })
  const results = []
  for (const name of names) {
    process.stdout.write(`\n== model ${name} (${model.id}) ==\n`)
    const receipt = await runModel(name)
    results.push(receipt)
    process.stdout.write(`  ${receipt.status}: ${receipt.error ?? `flash=${receipt.flash?.programmed || receipt.flash?.identical} pc=${receipt.debug?.pc}`}\n`)
  }
  writeFileSync(join(output, 'summary.json'), JSON.stringify({ model: model.id, results }, null, 2))
  const failed = results.filter(item => item.status !== 'ok')
  process.stdout.write(`\nmodel ${results.length - failed.length}/${results.length} passed\n${output}\n`)
  if (failed.length > 0) process.exitCode = 1
}

main().catch(error => {
  console.error(error)
  process.exitCode = 1
})
