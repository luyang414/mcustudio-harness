import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { expect, test } from '@playwright/test'
import { _electron as electron } from 'playwright'
import { stateRootFor } from './state-root'

const repo = resolve(import.meta.dirname, '../../..')
const { unzipSync, strFromU8 } = createRequire(join(repo, 'apps/desktop/package.json'))('fflate') as typeof import('fflate')

test('MCU 四行摘要可以打开原回执，重开可见，反馈和日志导出可用', async () => {
  const root = mkdtempSync(join(tmpdir(), 'mcu-summary-'))
  const workspace = join(root, 'workspace')
  const profile = join(root, 'profile')
  mkdirSync(workspace, { recursive: true })
  const state = stateRootFor(profile, workspace)
  const sessionId = 'desktop-session'
  const sessionFile = join(state, 'agent', 'sessions', createHash('sha256').update(sessionId).digest('hex').slice(0, 16) + '.jsonl')
  const skills = join(repo, 'apps', 'agent-host', 'resources', 'embeddedskills')
  const { receipt: gdb } = JSON.parse(readFileSync(join(repo, 'apps/agent-host/tests/fixtures/mcu-gdb-multi-errors.json'), 'utf8'))
  const timestamp = new Date().toISOString()
  const answer = '已收到串口回显，ODR 读取失败。'
  const history: Array<Record<string, unknown>> = [{ type: 'session', version: 3, id: sessionId, timestamp, cwd: workspace }]
  let parentId: string | null = null
  const add = (id: string, message: Record<string, unknown>) => {
    history.push({ type: 'message', id, parentId, timestamp, message: { ...message, timestamp: Date.parse(timestamp) } })
    parentId = id
  }
  add('user', { role: 'user', content: [{ type: 'text', text: '验证 USART 和 LED。' }] })
  const receipts = [
    { script: 'keil/scripts/keil_build.py', args: ['build'], receipt: { action: 'build', status: 'ok', metrics: { errors: 0 } } },
    { script: 'pyocd/scripts/pyocd_tool.py', args: ['flash'], receipt: {
      action: 'flash', status: 'ok', details: { returncode: 0, programmed: 0, identical: 4096 },
    } },
    { script: 'pyocd/scripts/pyocd_gdb.py', args: ['run', '--target', 'PY32F072xB'], receipt: gdb },
    { script: 'serial/scripts/serial_send.py', args: ['41 42', '--hex', '--wait-response'], receipt: {
      action: 'send', status: 'ok', details: { tx: '41 42', tx_bytes: 2, rx_hex: '41 42', rx_bytes: 2 },
    } },
  ]
  for (const [index, entry] of receipts.entries()) {
    const id = 'cmd-' + index
    const stdout = JSON.stringify(entry.receipt)
    add(id, { role: 'assistant', stopReason: 'toolUse', content: [{ type: 'toolCall', id, name: 'exec_command',
      arguments: { command: 'python', args: [join(skills, entry.script), ...entry.args, '--json'] },
    }] })
    add(id + '-result', { role: 'toolResult', toolCallId: id, toolName: 'exec_command', isError: false,
      content: [{ type: 'text', text: stdout }], details: { stdout, stderr: '', exitCode: 0, cwd: workspace } })
  }
  add('answer', { role: 'assistant', stopReason: 'stop', content: [{ type: 'text', text: answer }] })
  try {
    mkdirSync(join(state, 'agent', 'sessions'), { recursive: true })
    mkdirSync(join(state, 'config'), { recursive: true })
    writeFileSync(join(profile, 'workspaces.json'), JSON.stringify([workspace]))
    writeFileSync(join(state, 'config', 'sessions.json'), JSON.stringify([{ id: sessionId, name: 'USART 验证' }]))
    writeFileSync(sessionFile, history.map(row => JSON.stringify(row)).join('\n') + '\n')
    const inherited = Object.fromEntries(Object.entries(process.env).filter((entry): entry is [string, string] =>
      entry[1] !== undefined && !/^(?:ELECTRON_RUN_AS_NODE|MCU_|MCUSTUDIO_HOME|COMMAND_GO_)/u.test(entry[0])))
    const app = await electron.launch({ args: [`--user-data-dir=${profile}`, join(repo, 'apps/desktop'), '--dsh-local-host'], cwd: repo,
      env: { ...inherited, MCU_DESKTOP_E2E: '1', MCU_WORKSPACE_ROOT: workspace,
        MCU_HOST_ENTRY: join(import.meta.dirname, 'host-entry.mjs'), MCU_E2E_SCRIPT: '[]' } })
    try {
      const page = await app.firstWindow()
      const summary = page.getByRole('region', { name: 'MCU 会话结果' })
      const lines = summary.getByRole('listitem')
      const checkSummary = async () => {
        await expect(page.getByText(answer, { exact: true })).toBeVisible()
        await expect(summary).toHaveCount(1)
        await expect(lines).toHaveCount(4)
        await expect(lines.nth(0)).toContainText(/构建.*通过/u)
        await expect(lines.nth(1)).toContainText('镜像一致（写入 0）')
        await expect(lines.nth(2)).toContainText('GPIO ODR 读取失败')
        await expect(lines.nth(3)).toContainText(/串口回显通过.*固件身份待核对.*LED 物理状态未验证/u)
      }
      await checkSummary()
      await lines.nth(2).getByRole('button', { name: '查看回执' }).click()
      const reader = page.locator('dialog[data-local-record-content-reader]')
      await expect(reader).toContainText('Cannot access memory at address 0x50000414')
      await expect(reader).toContainText('[exit code: 0]')
      await page.keyboard.press('Escape')
      await expect(reader).toBeHidden()
      await page.reload()
      await checkSummary()

      await page.getByRole('button', { name: '好的回答', exact: true }).click()
      await page.getByRole('textbox', { name: '反馈详情' }).fill('已核对调试回执。')
      await page.getByRole('dialog').getByRole('button', { name: '提交', exact: true }).click()
      await expect(page.getByRole('button', { name: '取消标记', exact: true })).toHaveAttribute('aria-pressed', 'true')

      const zipPath = join(root, 'session.zip')
      await app.evaluate(({ dialog }, filePath) => { dialog.showSaveDialog = async () => ({ canceled: false, filePath }) }, zipPath)
      await page.getByRole('button', { name: '添加文件或调用指令', exact: true }).click()
      await page.getByRole('option', { name: /^下载日志 export/u }).click()
      await expect(page.getByRole('dialog', { name: '会话日志已保存', exact: true })).toBeVisible()
      const archive = unzipSync(readFileSync(zipPath))
      expect(strFromU8(archive['conversation.md']!)).toContain(answer)
      const saved = readFileSync(sessionFile, 'utf8').trim().split('\n').map(line => JSON.parse(line) as { type: string })
      expect(saved.filter(row => row.type === 'message')).toEqual(history.filter(row => row.type === 'message'))
    } finally {
      await app.close()
    }
  } finally {
    if (resolve(root) === join(resolve(tmpdir()), root.split(/[/\\]/u).at(-1)!) && root.split(/[/\\]/u).at(-1)?.startsWith('mcu-summary-')) {
      rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
    }
  }
})
