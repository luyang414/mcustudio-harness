/**
 * CDP 功能探索测试：用真实窗口跑核心链路，边跑边抓 bug。
 * 用法：node scripts/cdp-explore.mjs [--port 9450] [--keep-open]
 * 退出码：0 全通过；1 有失败。
 */
import { TEST_MODEL, evalIn, launchApp, sleep, view, waitFor, waitReady } from './lib/cdp-driver.mjs'

const argPort = (() => { const i = process.argv.indexOf('--port'); return i >= 0 ? Number(process.argv[i + 1]) : 9450 })()
const keepOpen = process.argv.includes('--keep-open')

const results = []
const record = (name, ok, detail = '') => { results.push({ name, ok, detail }); console.log(`${ok ? '✓' : '✗'} ${name}${detail ? ' — ' + detail : ''}`) }

/** 通过 CDP Input 域在 composer 里真实输入并回车/ctrl+回车。 */
async function typeAndSend(cdp, text, { steer = false } = {}) {
  // 等 composer 渲染（可能晚于 session ready）
  const ready = await waitFor(cdp, `!!document.querySelector('[data-composer-card] [data-composer-input][contenteditable="true"]')`, 15000)
  if (!ready) return false
  const focus = await evalIn(cdp, `(async()=>{const i=document.querySelector('[data-composer-card] [data-composer-input][contenteditable="true"]');if(!i)return false;i.focus();const s=getSelection();s.removeAllRanges();const r=document.createRange();r.selectNodeContents(i);r.collapse(false);s.addRange(r);return true})()`)
  if (!focus.value) return false
  await cdp.send('Input.insertText', { text })
  await sleep(150)
  const enterDown = { key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, nativeVirtualKeyCode: 13, modifiers: steer ? 2 : 0 }
  await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', ...enterDown })
  await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', ...enterDown })
  return true
}

async function main() {
  const { cdp, close } = await launchApp({ port: argPort, model: TEST_MODEL })
  try {
    const status = await waitReady(cdp)
    record('会话就绪', status === 'ready', `status=${status}`)
    if (status !== 'ready') return finish()

    // 1) 新建会话 → 输入一条消息 → 应进入 running
    const before = await view(cdp)
    const beforeCount = before?.snapshot?.coding?.messages?.length ?? 0
    const sent = await typeAndSend(cdp, '用一句话确认你在线，不要调用工具。')
    record('输入并发送消息', sent === true)
    await sleep(200)
    const running = await waitFor(cdp, '(async()=>{const v=await window.localDshHost.getView();return ["running"].includes(v.snapshot.runState)||(v.snapshot.coding&&v.snapshot.coding.activeTurnId)?true:null})()', 8000)
    record('发送后进入运行态', Boolean(running))

    // 2) 运行中发送 follow-up → 队列镜像/排队条应出现
    const q1 = await typeAndSend(cdp, '这是排队消息 A')
    record('运行中发送 follow-up 被接受', q1 === true)
    await sleep(400)
    const queued = await waitFor(cdp, '(async()=>{const v=await window.localDshHost.getView();const q=v.snapshot?.coding?.queue?.items;return q&&q.length>0?JSON.stringify(q):null})()', 8000)
    record('排队消息进入 queue 镜像', Boolean(queued), queued ?? '无')

    // 3) 运行中发送 steer（Ctrl+Enter）→ 应成为 steering 通道
    const q2 = await typeAndSend(cdp, '这是插话 B', { steer: true })
    record('运行中发送 steer 被接受', q2 === true)

    // 4) 等待本轮结束 → idle，且用户消息进入历史
    const done = await waitFor(cdp, '(async()=>{const v=await window.localDshHost.getView();return v.snapshot.runState==="idle"&&!v.snapshot.coding?.activeTurnId?true:null})()', 120000)
    record('本轮结束回到 idle', Boolean(done))
    const after = await view(cdp)
    const userTexts = (after?.snapshot?.coding?.messages ?? []).filter(m => m.role === 'user')
      .flatMap(m => m.blocks).filter(b => b.type === 'text').map(b => b.text)
    record('用户消息进入历史', userTexts.length > beforeCount || userTexts.length >= 1, `共 ${userTexts.length} 条用户消息`)
    record('助手回复产生', (after?.snapshot?.coding?.messages ?? []).some(m => m.role === 'assistant'), '')
    record('运行态无残留错误', !after?.snapshot?.session?.error && after?.snapshot?.runState !== 'failed', after?.snapshot?.session?.error ?? '')

    // 5) 新建会话切换
    const newBtn = await evalIn(cdp, `(async()=>{const b=[...document.querySelectorAll('button,[role=button]')].find(x=>/新会话|新建/.test(x.textContent||''));if(!b)return false;b.click();await new Promise(r=>setTimeout(r,800));return true})()`)
    record('可新建会话', newBtn.value === true)
    const switched = await waitReady(cdp, 10000)
    record('新建后回到就绪', switched === 'ready' || switched === 'idle', `status=${switched}`)
  } catch (error) {
    record('执行未抛异常', false, error.message)
  } finally {
    if (!keepOpen) await close()
  }
  return finish()

  function finish() {
    const failed = results.filter((r) => !r.ok)
    console.log(`\nCDP 探索：${results.length - failed.length}/${results.length} 通过`)
    if (failed.length) { console.log('失败项：'); for (const f of failed) console.log(`  - ${f.name}${f.detail ? ' — ' + f.detail : ''}`) }
    process.exit(failed.length ? 1 : 0)
  }
}

main()
