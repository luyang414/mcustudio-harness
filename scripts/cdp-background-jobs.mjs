/**
 * CDP 真实模型验收：DeepSeek V4.1 Flash 启动后台命令，job_output 读取输出。
 * 用法：node scripts/cdp-background-jobs.mjs [--port 9470] [--keep-open]
 */
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { evalIn, launchApp, sleep, view, waitReady } from './lib/cdp-driver.mjs'

const port = (() => { const i = process.argv.indexOf('--port'); return i >= 0 ? Number(process.argv[i + 1]) : 9470 })()
const keepOpen = process.argv.includes('--keep-open')
const MODEL = { provider: 'deepseek', id: 'deepseek-flash', baseUrl: 'https://api.deepseek.com', api: 'openai-completions' }
const results = []
const record = (name, ok, detail = '') => { results.push({ name, ok, detail }); console.log(`${ok ? '✓' : '✗'} ${name}${detail ? ' — ' + detail : ''}`) }

async function approvePending(cdp) {
  return evalIn(cdp, `(async()=>{
    const buttons=[...document.querySelectorAll('[data-approval-key] button')]
      .filter(button=>/^(允许一次|Allow once)$/u.test((button.textContent||'').trim()))
    for (const button of buttons) button.click()
    return buttons.length
  })()`)
}

async function main() {
  const root = mkdtempSync(join(tmpdir(), 'mcu-background-job-'))
  writeFileSync(join(root, 'tick.cjs'), "let n=0; const timer=setInterval(()=>{ console.log('tick-'+(++n)); if(n===3) clearInterval(timer) }, 120)\n")
  const { cdp, close } = await launchApp({ port, model: MODEL, extraEnv: { MCU_WORKSPACE_ROOT: root } })
  try {
    const status = await waitReady(cdp)
    record('会话就绪', status === 'ready', `status=${status}`)
    if (status !== 'ready') return finish()
    const model = (await view(cdp))?.snapshot?.coding?.model
    record('使用 DeepSeek V4.1 Flash', model?.providerId === 'deepseek' && model?.modelId === 'deepseek-flash', model ? `${model.providerId}/${model.modelId}` : '无模型')
    const sent = await evalIn(cdp, `(async()=>{
      const input=document.querySelector('[data-composer-card] [data-composer-input][contenteditable="true"]')
      if(!input)return false
      input.focus()
      document.execCommand('insertText',false,${JSON.stringify('请使用 exec_command 工具以 run_in_background=true 启动工作区中的 tick.cjs（command 用 node，args 用 ["tick.cjs"]），然后用 job_output 等待该任务结束并读取输出，最后报告看到的 tick 行数。必须实际启动后台任务，不要用前台执行。')})
      await new Promise(r=>setTimeout(r,150))
      input.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',code:'Enter',keyCode:13,which:13,bubbles:true,cancelable:true}))
      return true
    })()`)
    record('发送后台任务请求', sent.value === true)
    let started = false
    let approvals = 0
    const deadline = Date.now() + 240_000
    while (Date.now() < deadline) {
      const current = await view(cdp)
      const coding = current?.snapshot?.coding
      if (coding?.activeTurnId !== undefined) started = true
      const pending = current?.snapshot?.pending ?? []
      if (pending.length > 0) {
        const clicked = await approvePending(cdp)
        approvals += Number(clicked.value ?? 0)
      }
      if (started && coding?.activeTurnId === undefined) break
      await sleep(300)
    }
    record('模型轮次结束', started)
    await sleep(2000)
    const final = await view(cdp)
    const coding = final?.snapshot?.coding
    const blocks = coding?.messages?.flatMap(message => message.blocks) ?? []
    const calls = blocks.filter(block => block.type === 'tool-call')
    record('模型调用 exec_command', calls.some(call => call.name === 'exec_command'), JSON.stringify(calls.map(call => call.name)))
    record('模型调用 job_output', calls.some(call => call.name === 'job_output'), JSON.stringify(calls.map(call => call.name)))
    const jobOutput = calls.find(call => call.name === 'job_output')
    record('job_output 返回 tick 输出', Boolean(jobOutput?.result?.match(/tick-[123]/u)), jobOutput?.result?.slice(0, 200) ?? '无结果')
    const body = (await evalIn(cdp, 'document.body.innerText')).value ?? ''
    record('界面显示 job 输出或完成状态', /tick-[123]|completed|已完成/u.test(body), body.includes('tick-1') ? '包含 tick-1' : '')
    record('至少处理一次命令审批', approvals > 0, `clicked=${approvals}`)
    const shot = await cdp.send('Page.captureScreenshot', { format: 'png' })
    if (shot.result?.data) {
      const out = join(tmpdir(), 'mcu-background-job-desktop.png')
      writeFileSync(out, Buffer.from(shot.result.data, 'base64'))
      console.log(`SCREENSHOT ${out}`)
    }
  } catch (error) {
    record('执行未抛异常', false, error instanceof Error ? error.message : String(error))
  } finally {
    if (!keepOpen) await close()
    if (!keepOpen) rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  }
  return finish()

  function finish() {
    const failed = results.filter(item => !item.ok)
    console.log(`\nCDP background jobs：${results.length - failed.length}/${results.length} 通过`)
    if (failed.length) {
      console.log('失败项：')
      for (const item of failed) console.log(`  - ${item.name}${item.detail ? ' — ' + item.detail : ''}`)
      process.exit(1)
    }
    process.exit(0)
  }
}

main().catch(error => { console.error('CDP background jobs 异常：', error?.message ?? error); process.exit(1) })
