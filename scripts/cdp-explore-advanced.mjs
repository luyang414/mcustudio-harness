/**
 * CDP 进阶链路：命令审批（批准执行 / 拒绝不执行）、权限模式、会话切换。
 * 用法：node scripts/cdp-explore-advanced.mjs [--port 9505] [--keep-open]
 */
import { TEST_MODEL, evalIn, launchApp, sleep, view, waitReady } from './lib/cdp-driver.mjs'

const argPort = (() => { const i = process.argv.indexOf('--port'); return i >= 0 ? Number(process.argv[i + 1]) : 9505 })()
const keepOpen = process.argv.includes('--keep-open')
const results = []
const record = (name, ok, detail = '') => { results.push({ name, ok, detail }); console.log(`${ok ? '✓' : '✗'} ${name}${detail ? ' — ' + detail : ''}`) }

async function send(cdp, text) {
  await evalIn(cdp, `(async()=>{document.querySelector('[data-composer-card] [data-composer-input][contenteditable="true"]').focus();return true})()`)
  await cdp.send('Input.insertText', { text })
  await sleep(120)
  const d = { key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, nativeVirtualKeyCode: 13 }
  await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', ...d })
  await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', ...d })
}

async function waitApproval(cdp, ms = 40000) {
  let idleSeen = 0
  for (let i = 0; i < ms / 500; i++) {
    const v = await view(cdp)
    const pending = v?.snapshot?.pending ?? []
    if (pending.length) return pending[0]
    const done = v?.snapshot?.runState === 'idle' && !v?.snapshot?.coding?.activeTurnId
    if (done) { idleSeen++; if (idleSeen >= 6) return undefined } // idle 后再稳 3s 才判定没有审批
    await sleep(500)
  }
  return undefined
}

/** 反复发“执行命令”指令直到弹出审批（真实模型不保证每次调工具）。 */
async function sendUntilApproval(cdp, text, tries = 3) {
  for (let t = 0; t < tries; t++) {
    await send(cdp, text)
    const approval = await waitApproval(cdp, 40000)
    if (approval) return approval
    await waitIdle(cdp, 60000)
    await sleep(500)
  }
  return undefined
}

async function waitIdle(cdp, ms = 120000) {
  for (let i = 0; i < ms / 500; i++) {
    const v = await view(cdp)
    if (v?.snapshot?.runState === 'idle' && !v?.snapshot?.coding?.activeTurnId && (v?.snapshot?.coding?.messages ?? []).some((m) => m.role === 'assistant')) return true
    await sleep(500)
  }
  return false
}

const clickApproval = (cdp, label) => evalIn(cdp, `(async()=>{const b=[...document.querySelectorAll('[data-approval-key] button,[data-approval-key] [role=button]')].find(x=>(x.textContent||'').trim()===${JSON.stringify(label)});if(!b)return false;b.click();return true})()`)

const toolCalls = async (cdp) => (await view(cdp))?.snapshot?.coding?.messages?.flatMap((m) => m.blocks).filter((b) => b.type === 'tool-call') ?? []

async function main() {
  const { cdp, close } = await launchApp({ port: argPort, model: TEST_MODEL })
  try {
    const status = await waitReady(cdp)
    record('会话就绪', status === 'ready', `status=${status}`)
    if (status !== 'ready') return finish()
    await sleep(700)

    // 场景 A：批准 → 命令真实执行且 exit 0（真实模型不保证每次调命令，重试直到弹审批）
    const approval = await sendUntilApproval(cdp, '只执行一次命令：node --version。执行完就停，不要解释。')
    record('执行命令弹出审批', Boolean(approval), approval ? `${approval.toolName} ${approval.command ?? ''}` : '未弹审批')
    if (approval) {
      record('审批展示实际命令', approval.command === 'node', `command=${approval.command}`)
      record('批准按钮存在', (await clickApproval(cdp, '允许一次')).value === true)
      record('批准后回到 idle', await waitIdle(cdp))
      const tools = await toolCalls(cdp)
      const exec = tools.filter((t) => t.name === 'exec_command').at(-1)
      record('命令真实执行 exit 0', exec?.status === 'completed' && exec?.exitCode === 0, `status=${exec?.status} exit=${exec?.exitCode}`)
    }

    // 场景 B：拒绝 → 不执行（该次 tool 不 completed/exit0）
    await sleep(500)
    const approval2 = await sendUntilApproval(cdp, '再执行一次命令：node --version。')
    record('第二次执行弹出审批', Boolean(approval2))
    if (approval2) {
      record('拒绝按钮存在', (await clickApproval(cdp, '拒绝')).value === true)
      await waitIdle(cdp, 60000)
      const tools = await toolCalls(cdp)
      const denied = tools.filter((t) => t.name === 'exec_command').at(-1)
      record('拒绝后命令未以 exit0 完成', !(denied?.status === 'completed' && denied?.exitCode === 0), `status=${denied?.status} exit=${denied?.exitCode}`)
    }

    // 场景 C：权限模式读取当前为 workspace-write（默认）
    const v = await view(cdp)
    record('权限模式为工作区内修改', v?.snapshot?.coding?.permissionMode === 'workspace-write', v?.snapshot?.coding?.permissionMode)
  } catch (error) {
    record('执行未抛异常', false, error.message)
  } finally {
    if (!keepOpen) await close()
  }
  return finish()

  function finish() {
    const failed = results.filter((r) => !r.ok)
    console.log(`\nCDP 进阶：${results.length - failed.length}/${results.length} 通过`)
    if (failed.length) { console.log('失败项：'); for (const f of failed) console.log(`  - ${f.name}${f.detail ? ' — ' + f.detail : ''}`); process.exit(1) }
    process.exit(0)
  }
}

main().catch((e) => { console.error('CDP 进阶异常：', e.message); process.exit(1) })
