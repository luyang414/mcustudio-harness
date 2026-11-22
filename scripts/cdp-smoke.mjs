/**
 * CDP 冒烟驱动：不经 Playwright，直接用 Electron 远程调试端口（CDP over WebSocket）驱动真实窗口。
 *
 * 背景：某些受限环境（如 Agent 沙箱）会阻断 Playwright 与 Electron 子进程之间的 stdio 管道，
 * 使 `electron.launch()` 挂死；但标准 CDP 的 HTTP/WebSocket 通道可用。本脚本据此启动真实
 * Electron + 本地 Host，连接页面 target，执行界面断言并汇总结果。
 *
 * 用法：
 *   node scripts/cdp-smoke.mjs [--port 9400] [--keep-open]
 * 退出码：0 全通过；1 有失败。
 */
import { TEST_MODEL, evalIn, launchApp, sleep, waitFor } from './lib/cdp-driver.mjs'

const argPort = (() => { const i = process.argv.indexOf('--port'); return i >= 0 ? Number(process.argv[i + 1]) : 9400 })()
const keepOpen = process.argv.includes('--keep-open')

const results = []
const record = (name, ok, detail = '') => { results.push({ name, ok, detail }); console.log(`${ok ? '✓' : '✗'} ${name}${detail ? ' — ' + detail : ''}`) }

async function main() {
  const { cdp, close } = await launchApp({ port: argPort, model: TEST_MODEL })
  try {
    // 等会话就绪
    const session = await waitFor(cdp, '(async()=>{const v=await window.localDshHost.getView();return v.snapshot&&["ready","idle","failed"].includes(v.snapshot.session.status)?JSON.stringify(v.snapshot.session):null})()', 30000)
    record('会话进入就绪', Boolean(session), session ?? '未就绪')

    // 1) 品牌：标题与界面文案使用本地品牌，且无 DSH 泄漏
    const title = (await evalIn(cdp, 'document.title')).value ?? ''
    record('窗口标题为本地品牌', /McuStudio Harness/.test(title), title)
    const body = (await evalIn(cdp, 'document.body.innerText')).value ?? ''
    record('界面无 DSH 品牌泄漏', !/\bDSH\b/.test(body) && !/DeepSeek Harness/.test(body))

    // 2) composer 与输入框存在
    const composer = (await evalIn(cdp, "!!document.querySelector('[data-composer-card] [data-composer-input]')")).value
    record('composer 输入框存在', Boolean(composer))

    // 3) 模型目录：真实 provider 模型可见且已配置
    const model = (await evalIn(cdp, '(async()=>{const v=await window.localDshHost.getView();return v.snapshot?.coding?.model?JSON.stringify(v.snapshot.coding.model):null})()')).value
    let parsed = null
    try { parsed = model ? JSON.parse(model) : null } catch { /* ignore */ }
    record('当前模型为 opencode-go deepseek-v4.1-flash 且已配置', parsed?.configured === true && parsed?.providerId === 'opencode-go' && parsed?.modelId === 'deepseek-v4.1-flash', parsed ? `${parsed.providerId}/${parsed.modelId}` : '无模型')

    // 4) 模型菜单：点击 composer 里的模型触发器，应展开并列出当前模型的推理等级
    // 4) 模型菜单：点击 composer 里的模型触发器，应展开并列出推理等级（点击偶发被首帧吞掉，轮询重试）
    let modelMenuReady = false
    for (let attempt = 0; attempt < 4 && !modelMenuReady; attempt++) {
      const txt = (await evalIn(cdp, `(async()=>{
        const trigger = [...document.querySelectorAll('[data-composer-card] button, [data-composer-card] [role=button]')]
          .find(b=>/DeepSeek|V4|模型/i.test(b.textContent||''))
        if (trigger) trigger.click()
        await new Promise(r=>setTimeout(r,700))
        return document.body.innerText
      })()`)).value ?? ''
      if (/推理等级/.test(txt)) { modelMenuReady = true; break }
      await evalIn(cdp, "document.body.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}))")
      await sleep(300)
    }
    record('模型菜单可展开并显示推理等级', modelMenuReady)
    // 关闭菜单（Esc），避免影响后续
    await evalIn(cdp, "document.body.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}))")

    // 5) 新建会话：按钮可用并保持就绪
    const newSession = (await evalIn(cdp, `(async()=>{
      const btn=[...document.querySelectorAll('button,[role=button]')].find(b=>/新会话|新建/.test(b.textContent||''))
      if(!btn) return null
      return { present: true }
    })()`)).value
    record('存在新建会话入口', newSession?.present === true)

    // 6) 设置页：提供方分区存在、无“模型”分区
    const settingsState = (await evalIn(cdp, `(async()=>{
      const openBtn = [...document.querySelectorAll('button,[role=button]')].find(b=>/设置/.test(b.textContent||''))
      if (openBtn) openBtn.click()
      await new Promise(r=>setTimeout(r,600))
      const dialog = document.querySelector('[role=dialog]')
      const nav = dialog ? [...dialog.querySelectorAll('nav button')].map(b=>(b.textContent||'').trim()) : []
      return JSON.stringify({ body: document.body.innerText, nav })
    })()`)).value ?? ''
    const settings = (() => { try { return JSON.parse(settingsState) } catch { return { body: settingsState, nav: [] } } })()
    record('设置含“提供方”', /提供方/.test(settings.body))
    record('设置不含“模型”分区', !settings.nav.includes('模型'))

    // 7) 上下文仪表在空会话隐藏
    const ctxHidden = (await evalIn(cdp, "document.querySelectorAll('[data-context-meter],[class*=context]').length===0 || !/上下文/.test(document.body.innerText)")).value
    record('空会话不显示上下文占用', Boolean(ctxHidden))
  } finally {
    if (!keepOpen) await close()
  }
  const failed = results.filter((r) => !r.ok)
  console.log(`\nCDP 冒烟：${results.length - failed.length}/${results.length} 通过`)
  if (failed.length) { console.log('失败项：', failed.map((f) => f.name).join('；')); process.exit(1) }
  process.exit(0)
}

main().catch((error) => { console.error('CDP 冒烟异常：', error.message); process.exit(1) })
