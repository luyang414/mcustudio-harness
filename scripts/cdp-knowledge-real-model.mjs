/**
 * Real-model CDP acceptance for the bound knowledge Skill.
 *
 * Opt in with MCU_KNOWLEDGE_ACCEPTANCE_ZIP=<release zip>. The script installs
 * the ZIP into an isolated user store, copies the sample project (including its
 * project lock), starts the real Electron app with the real model, and sends a
 * plain user question. It records the turn's tool calls and token usage so the
 * trajectory can be inspected without prompting the model with Skill details.
 */
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { evalIn, launchApp, sendMessage, sleep, view, waitReady, TEST_MODEL } from './lib/cdp-driver.mjs'
import { KnowledgeSkillStore } from '../apps/agent-host/src/knowledge/skill-store.ts'
import { extractKnowledgeZip } from '../apps/desktop/src/knowledge-zip.ts'

const zipPath = process.env.MCU_KNOWLEDGE_ACCEPTANCE_ZIP?.trim()
if (zipPath === undefined || zipPath === '') {
  console.log('CDP real-model knowledge test skipped: set MCU_KNOWLEDGE_ACCEPTANCE_ZIP')
  process.exit(0)
}
const projectSource = process.env.MCU_KNOWLEDGE_PROJECT?.trim()
  ?? 'D:\\Data\\PY32F072_Firmware_V1.1.4\\Projects\\PY32F072-STK\\Example\\USART\\USART_HyperTerminal_Polling'
if (!existsSync(projectSource)) throw new Error(`project not found: ${projectSource}`)

const root = mkdtempSync(join(tmpdir(), 'knowledge-real-'))
const projectRoot = join(root, 'project')
const reviewFile = join(root, 'knowledge-reviews.json')
const reportDir = join('reports', `knowledge-real-${new Date().toISOString().replaceAll(':', '-').replace(/\..*$/u, '')}`)
mkdirSync(reportDir, { recursive: true })
cpSync(projectSource, projectRoot, { recursive: true })

const prompt = process.env.MCU_KNOWLEDGE_PROMPT?.trim() || 'TIM 外设有哪些引脚可以用'
let app

function sessionFile(workspaceId) {
  const directory = join(app.userData, 'workspaces', workspaceId, 'agent', 'sessions')
  if (!existsSync(directory)) return undefined
  return readdirSync(directory)
    .filter(name => name.endsWith('.jsonl'))
    .map(name => ({ name, path: join(directory, name), mtime: statSync(join(directory, name)).mtimeMs }))
    .sort((left, right) => right.mtime - left.mtime)[0]?.path
}

function summarizeSession(file) {
  const summary = { assistantTurns: 0, input: 0, output: 0, reasoning: 0, total: 0, tools: {}, errors: [], finalText: '' }
  if (file === undefined) return summary
  for (const line of readFileSync(file, 'utf8').split(/\r?\n/u)) {
    if (line.trim() === '') continue
    let row
    try { row = JSON.parse(line) } catch { continue }
    if (row.type !== 'message') continue
    const message = row.message
    if (message?.role === 'assistant') {
      summary.assistantTurns++
      summary.input += message.usage?.input ?? 0
      summary.output += message.usage?.output ?? 0
      summary.reasoning += message.usage?.reasoning ?? 0
      summary.total = message.usage?.totalTokens ?? summary.total
      for (const part of message.content ?? []) {
        if (part.type === 'toolCall') summary.tools[part.name] = (summary.tools[part.name] ?? 0) + 1
        if (part.type === 'text' && part.text.trim() !== '') summary.finalText = part.text
      }
    }
    if (message?.role === 'toolResult' && message.isError === true) summary.errors.push(message.toolName)
  }
  return summary
}

try {
  const prepared = await launchApp({
    port: 9479,
    model: { ...TEST_MODEL, reasoningEffort: 'high' },
    extraEnv: {
      MCU_WORKSPACE_ROOT: projectRoot,
      MCU_KNOWLEDGE_REVIEWS: reviewFile,
      MCU_SANDBOX_MODE: 'workspace-write',
      MCU_DESKTOP_HIDDEN: process.env.MCU_DESKTOP_HIDDEN ?? '1',
    },
    logPath: join(reportDir, 'electron.log'),
    prepareUserData: async userData => {
      const preferencesPath = join(userData, 'preferences.json')
      const preferences = JSON.parse(readFileSync(preferencesPath, 'utf8'))
      preferences.defaultPermissionMode = 'workspace-write'
      preferences.defaultAgentPreset = 'mcu'
      writeFileSync(preferencesPath, `${JSON.stringify(preferences, null, 2)}\n`, 'utf8')

      const extracted = extractKnowledgeZip(zipPath, join(userData, 'unpacked'))
      const store = new KnowledgeSkillStore({ root: join(userData, 'knowledge') })
      const installed = store.install(extracted.directory, { executeAuthorized: true })
      if (installed.querySha256 === undefined) throw new Error('release ZIP has no query.cjs')
      const configPath = join(projectRoot, 'mcustudio.json')
      const config = JSON.parse(readFileSync(configPath, 'utf8'))
      config.knowledgeSkills = [{
        skillId: installed.skillId,
        version: installed.version,
        contentFingerprint: installed.contentFingerprint,
      }]
      writeFileSync(configPath, `${JSON.stringify(config, null, 2)}\n`, 'utf8')
      writeFileSync(reviewFile, JSON.stringify({
        format: 'mcu-desktop-knowledge-reviews/0.1',
        reviews: [{
          skill_id: installed.skillId,
          version: installed.version,
          content_fingerprint: installed.contentFingerprint,
          query_sha256: installed.querySha256,
          reviewed_at: '2026-11-29T00:00:00.000Z',
          reviewer: 'cdp-real-model',
          scope: 'query',
        }],
      }, null, 2), 'utf8')
    },
  })
  app = prepared
  const status = await waitReady(app.cdp, 60_000)
  if (status !== 'ready') throw new Error(`session not ready: ${status}`)
  let ready = await view(app.cdp)
  let coding = ready?.snapshot?.coding
  if (coding === undefined) throw new Error('coding snapshot missing')
  console.log(JSON.stringify({
    workspaceRoot: coding.workspaceRoot,
    workspaceId: coding.workspaceId,
    sessionId: coding.sessionId,
    agentPreset: coding.agentPreset,
    permissionMode: coding.permissionMode,
    knowledgeBinding: coding.knowledgeBinding,
    sessions: coding.sessions,
    presets: coding.agentPresets?.map(preset => ({ id: preset.id, default: preset.isDefault })),
  }, null, 2))
  writeFileSync(join(reportDir, 'start-view.json'), JSON.stringify(ready, null, 2))
  const buttons = await evalIn(app.cdp, `[...document.querySelectorAll('button,[role=button]')]
    .map(node => ({ text: (node.textContent || '').trim(), label: node.getAttribute('aria-label') }))
    .filter(item => item.text !== '' || item.label !== null)`)
  writeFileSync(join(reportDir, 'buttons.json'), JSON.stringify(buttons.value, null, 2))
  if (coding.agentPreset !== 'mcu') throw new Error(`expected mcu preset, got ${coding.agentPreset}`)
  if (coding.permissionMode !== 'workspace-write') throw new Error(`expected workspace-write, got ${coding.permissionMode}`)
  if (![ 'snapshot', 'preview', 'unbound' ].includes(coding.knowledgeBinding?.status)) {
    throw new Error(`unexpected binding before submit: ${JSON.stringify(coding.knowledgeBinding)}`)
  }

  const sent = await sendMessage(app.cdp, prompt)
  if (sent.value !== 'SENT') throw new Error(`composer did not send: ${JSON.stringify(sent)}`)
  let started = false
  const deadline = Date.now() + 360_000
  let last = ready
  while (Date.now() < deadline) {
    const snapshot = await view(app.cdp)
    if (snapshot?.snapshot?.coding !== undefined) last = snapshot
    coding = snapshot?.snapshot?.coding
    if (coding?.activeTurnId !== undefined) started = true
    const waiting = (coding?.questions ?? []).filter(question => question.status === 'waiting')
    if (waiting.length > 0) {
      writeFileSync(join(reportDir, 'questions.json'), JSON.stringify(waiting, null, 2))
      throw new Error(`model asked a question: ${waiting[0]?.text ?? JSON.stringify(waiting[0])}`)
    }
    if (started && coding?.activeTurnId === undefined && snapshot?.snapshot?.runState !== 'running') break
    if (snapshot?.snapshot?.runState === 'failed') break
    await sleep(500)
  }
  await sleep(1000)
  const final = await view(app.cdp).catch(() => last)
  writeFileSync(join(reportDir, 'view.json'), JSON.stringify(final ?? {}, null, 2))
  const finalBinding = final?.snapshot?.coding?.knowledgeBinding
  if (finalBinding?.status !== 'snapshot' || finalBinding.part !== 'PY32F072R1BT7-E' || finalBinding.packageName !== 'LQFP64') {
    throw new Error(`unexpected final binding: ${JSON.stringify(finalBinding)}`)
  }
  const workspaceId = final?.snapshot?.coding?.workspaceId ?? coding?.workspaceId
  const summary = summarizeSession(sessionFile(workspaceId))
  const report = {
    prompt,
    binding: final?.snapshot?.coding?.knowledgeBinding,
    model: final?.snapshot?.coding?.model,
    status: final?.snapshot?.session?.status,
    runState: final?.snapshot?.runState,
    summary,
  }
  writeFileSync(join(reportDir, 'summary.json'), JSON.stringify(report, null, 2))
  console.log(JSON.stringify(report, null, 2))
} catch (error) {
  if (app !== undefined) writeFileSync(join(reportDir, 'failure.json'), JSON.stringify({ message: error instanceof Error ? error.message : String(error) }, null, 2))
  throw error
} finally {
  if (app !== undefined) await app.close()
  rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
}
