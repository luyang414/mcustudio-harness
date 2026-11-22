/**
 * CDP 队列条真实交互：长任务运行中，展开排队条并点击「删除/插话」按钮，验证生效。
 * 用法：node scripts/cdp-explore-queue-ui.mjs [--port 9535]
 */
import { TEST_MODEL, evalIn, launchApp, sleep, view, waitReady } from './lib/cdp-driver.mjs'

const argPort = (() => { const i = process.argv.indexOf('--port'); return i >= 0 ? Number(process.argv[i + 1]) : 9535 })()
const keepOpen = process.argv.includes('--keep-open')
const results = []
const record = (name, ok, detail = '') => { results.push({ name, ok, detail }); console.log(`${ok ? '✓' : '✗'} ${name}${detail ? ' — ' + detail : ''}`) }

const d = { key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, nativeVirtualKeyCode: 13 }
async function send(cdp, text, steer = false) {
  await evalIn(cdp, `(async()=>{const i=document.querySelector('[data-composer-card] [data-composer-input][contenteditable="true"]');i.focus();const s=getSelection();s.removeAllRanges();const r=document.createRange();r.selectNodeContents(i);r.collapse(false);s.addRange(r);return true})()`)
  await cdp.send('Input.insertText', { text })
  await sleep(120)
  const dn = { ...d, modifiers: steer ? 2 : 0 }
  await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', ...dn })
  await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', ...dn })
}
const queueTexts = async (cdp) => ((await view(cdp))?.snapshot?.coding?.queue?.items ?? []).map((x) => x.text)

async function main() {
  const { cdp, close } = await launchApp({ port: argPort, model: TEST_MODEL })
  try {
    const status = await waitReady(cdp)
    record('会话就绪', status === 'ready', `status=${status}`)
    if (status !== 'ready') return finish()
    await sleep(700)

    // 撑住运行：让模型跑一个 ~9s 的命令，批准后进入 running
    await send(cdp, '请执行命令 node -e "setTimeout(()=>console.log(1),9000)"，执行完再回复 ok。')
    let approved = false
    for (let i = 0; i < 80; i++) {
      const v = await view(cdp)
      if ((v?.snapshot?.pending ?? []).length) {
        approved = (await evalIn(cdp, `(async()=>{const b=[...document.querySelectorAll('[data-approval-key] button')].find(x=>/允许一次/.test(x.textContent||''));if(!b)return false;b.click();return true})()`)).value === true
        break
      }
      await sleep(500)
    }
    record('长任务审批并批准', approved)
    for (let i = 0; i < 20; i++) { if ((await view(cdp))?.snapshot?.runState === 'running') break; await sleep(300) }
    record('进入运行态', (await view(cdp))?.snapshot?.runState === 'running')

    // 发两条排队消息
    await send(cdp, '排队甲'); await sleep(300)
    await send(cdp, '排队乙'); await sleep(500)
    const q1 = await queueTexts(cdp)
    record('两条消息进入队列', q1.length === 2, JSON.stringify(q1))

    // 展开队列条
    const dockHas = (await evalIn(cdp, `!!document.querySelector('[data-queue-dock]')`)).value
    record('排队条出现', dockHas === true)
    await evalIn(cdp, `(async()=>{const dq=document.querySelector('[data-queue-dock]');const h=[...dq.querySelectorAll('button')].find(b=>/条排队消息/.test(b.textContent||''));if(h){h.click();await new Promise(r=>setTimeout(r,500))}return true})()`)
    const buttons = (await evalIn(cdp, `[...document.querySelectorAll('[data-queue-dock] button')].map(b=>b.getAttribute('aria-label')).filter(Boolean)`)).value ?? []
    record('展开后每行有编辑/删除/插话按钮', buttons.includes('删除排队消息') && buttons.includes('插话发送') && buttons.includes('编辑排队消息'))

    // 删除“排队甲”那一行
    const delResult = await evalIn(cdp, `(async()=>{
      const dq=document.querySelector('[data-queue-dock]')
      const rows=[...dq.querySelectorAll('li')]
      const row=rows.find(li=>/排队甲/.test(li.textContent||''))
      if(!row) return 'NOROW'
      const del=[...row.querySelectorAll('button')].find(b=>b.getAttribute('aria-label')==='删除排队消息')
      if(!del) return 'NOBTN'
      del.click(); await new Promise(r=>setTimeout(r,500)); return 'deleted'
    })()`)
    record('点击删除按钮', delResult.value === 'deleted', delResult.value || delResult.err)
    // 队列应只剩“排队乙”
    let after = []
    for (let i = 0; i < 20; i++) { after = await queueTexts(cdp); if (!after.includes('排队甲')) break; await sleep(300) }
    record('删除后队列不含被删消息', !after.includes('排队甲'), JSON.stringify(after))
    record('删除后队列保留其余消息', after.includes('排队乙'), JSON.stringify(after))
  } catch (error) {
    record('执行未抛异常', false, error.message)
  } finally {
    if (!keepOpen) await close()
  }
  return finish()

  function finish() {
    const failed = results.filter((r) => !r.ok)
    console.log(`\nCDP 队列UI：${results.length - failed.length}/${results.length} 通过`)
    if (failed.length) { console.log('失败项：'); for (const f of failed) console.log(`  - ${f.name}${f.detail ? ' — ' + f.detail : ''}`); process.exit(1) }
    process.exit(0)
  }
}

main().catch((e) => { console.error('CDP 队列UI异常：', e.message); process.exit(1) })
