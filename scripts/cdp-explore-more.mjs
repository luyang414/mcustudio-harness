/**
 * CDP 更多功能：斜杠命令菜单、/compact（历史短时明确提示）、附件入口、工作区列表。
 * 用法：node scripts/cdp-explore-more.mjs [--port 9520] [--keep-open]
 */
import { TEST_MODEL, evalIn, launchApp, sleep, waitReady } from './lib/cdp-driver.mjs'

const argPort = (() => { const i = process.argv.indexOf('--port'); return i >= 0 ? Number(process.argv[i + 1]) : 9520 })()
const keepOpen = process.argv.includes('--keep-open')
const results = []
const record = (name, ok, detail = '') => { results.push({ name, ok, detail }); console.log(`${ok ? '✓' : '✗'} ${name}${detail ? ' — ' + detail : ''}`) }

const d = { key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, nativeVirtualKeyCode: 13 }
const focusEnd = `(async()=>{const i=document.querySelector('[data-composer-card] [data-composer-input][contenteditable="true"]');i.focus();const s=getSelection();s.removeAllRanges();const r=document.createRange();r.selectNodeContents(i);r.collapse(false);s.addRange(r);return true})()`

async function send(cdp, text) {
  await evalIn(cdp, focusEnd)
  await cdp.send('Input.insertText', { text })
  await sleep(120)
  await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', ...d })
  await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', ...d })
}

async function main() {
  const { cdp, close } = await launchApp({ port: argPort, model: TEST_MODEL })
  try {
    const status = await waitReady(cdp)
    record('会话就绪', status === 'ready', `status=${status}`)
    if (status !== 'ready') return finish()
    await sleep(800)

    // 1) 附件入口存在（不实际选文件，只验证入口可用）
    const attach = await evalIn(cdp, `(async()=>{const b=[...document.querySelectorAll('[data-composer-card] button,[data-composer-card] [role=button]')].find(x=>/添加文件|附件/.test(x.getAttribute('aria-label')||x.textContent||''));return b?{label:b.getAttribute('aria-label')||b.textContent.trim(),disabled:b.disabled}:null})()`)
    record('附件入口存在且可用', attach.value?.disabled === false, attach.value?.label)

    // 2) 斜杠菜单：输入 / 应出现 压缩/权限/模型/目标/计划/导出 等命令
    await evalIn(cdp, focusEnd)
    await cdp.send('Input.insertText', { text: '/' })
    await sleep(700)
    const menu = await evalIn(cdp, `document.body.innerText`)
    const menuText = menu.value ?? ''
    record('斜杠菜单含压缩命令', /压缩|compact/i.test(menuText))
    record('斜杠菜单含权限/模型命令', /权限/.test(menuText) && /模型/.test(menuText))
    record('斜杠菜单含目标/计划命令', /目标/.test(menuText) && /计划/.test(menuText))
    // 清空输入
    await evalIn(cdp, `(async()=>{const i=document.querySelector('[data-composer-card] [data-composer-input][contenteditable="true"]');i.focus();document.execCommand('selectAll');document.execCommand('delete');return true})()`)
    await evalIn(cdp, "document.body.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}))")
    await sleep(300)

    // 3) /compact 在历史很短时应给“历史太短”提示，而非静默无反应
    await send(cdp, '用一句话说明栈。')
    for (let i = 0; i < 200; i++) {
      const v = await evalIn(cdp, `window.localDshHost.getView().then(v=>v.snapshot.runState==='idle'&&!v.snapshot.coding.activeTurnId&&(v.snapshot.coding.messages||[]).some(m=>m.role==='assistant'))`)
      if (v.value) break
      await sleep(400)
    }
    await evalIn(cdp, focusEnd)
    await cdp.send('Input.insertText', { text: '/compact' })
    await sleep(500)
    await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', ...d })
    await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', ...d })
    await sleep(2500)
    const notice = (await evalIn(cdp, `document.body.innerText`)).value ?? ''
    record('/compact 历史短时明确提示（非静默）', /未能确认压缩|历史太短|too small/i.test(notice))

    // 4) 工作区列表可取（至少当前工作区）
    const ws = await evalIn(cdp, `(async()=>{const r=await window.localDshHost.listWorkspaces();return JSON.stringify({count:(r||[]).length, hasCurrent:(r||[]).some(w=>/mcustudio-harness/.test(w.path||w.title||'')) })})()`)
    let wsObj = {}
    try { wsObj = JSON.parse(ws.value) } catch { /* ignore */ }
    record('工作区列表可用且含当前工作区', wsObj.count >= 1 && wsObj.hasCurrent === true, `count=${wsObj.count}`)
  } catch (error) {
    record('执行未抛异常', false, error.message)
  } finally {
    if (!keepOpen) await close()
  }
  return finish()

  function finish() {
    const failed = results.filter((r) => !r.ok)
    console.log(`\nCDP 更多：${results.length - failed.length}/${results.length} 通过`)
    if (failed.length) { console.log('失败项：'); for (const f of failed) console.log(`  - ${f.name}${f.detail ? ' — ' + f.detail : ''}`); process.exit(1) }
    process.exit(0)
  }
}

main().catch((e) => { console.error('CDP 更多异常：', e.message); process.exit(1) })
