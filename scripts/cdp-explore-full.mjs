/**
 * CDP 全量功能排查：设置/提供方、权限、会话历史、上下文仪表等。
 * 用法：node scripts/cdp-explore-full.mjs [--port 9490] [--keep-open]
 */
import { TEST_MODEL, evalIn, launchApp, sleep, view, waitReady } from './lib/cdp-driver.mjs'

const argPort = (() => { const i = process.argv.indexOf('--port'); return i >= 0 ? Number(process.argv[i + 1]) : 9490 })()
const keepOpen = process.argv.includes('--keep-open')
const results = []
const record = (name, ok, detail = '') => { results.push({ name, ok, detail }); console.log(`${ok ? '✓' : '✗'} ${name}${detail ? ' — ' + detail : ''}`) }

const clickText = (cdp, text, waitMs = 700) => evalIn(cdp, `(async()=>{const b=[...document.querySelectorAll('button,[role=button],[role=tab],[role=menuitem],li,a')].find(x=>(x.textContent||'').trim()===${JSON.stringify(text)});if(!b)return false;b.click();await new Promise(r=>setTimeout(r,${waitMs}));return true})()`)
const bodyText = async (cdp) => (await evalIn(cdp, 'document.body.innerText')).value ?? ''

async function main() {
  const { cdp, close } = await launchApp({ port: argPort, model: TEST_MODEL })
  try {
    const status = await waitReady(cdp)
    record('会话就绪', status === 'ready', `status=${status}`)
    if (status !== 'ready') return finish()
    await sleep(800)

    // 1) 设置页：打开 → 通用设置 + 提供方，无“模型”分区
    record('打开设置', (await clickText(cdp, '设置')).value === true)
    const settingsBody = await bodyText(cdp)
    record('设置含通用设置与提供方', /通用设置/.test(settingsBody) && /提供方/.test(settingsBody))
    const navHasModelTab = await evalIn(cdp, `(async()=>{const items=[...document.querySelectorAll('[role=tab],[role=menuitem],nav button,aside button,li')];return items.some(x=>(x.textContent||'').trim()==='模型')})()`)
    record('设置导航无“模型”项', navHasModelTab.value === false)

    // 2) 提供方页：已连接 Command Code (Go) 与 DeepSeek，且有可用提供方
    record('进入提供方页', (await clickText(cdp, '提供方', 1500)).value === true)
    const provBody = await bodyText(cdp)
    record('已连接 Command Code (Go)', /Command Code \(Go\)/.test(provBody))
    record('已连接 DeepSeek', /DeepSeek/.test(provBody))
    record('展示可用提供方（可设置密钥）', /设置密钥/.test(provBody) && /Anthropic|Amazon Bedrock/.test(provBody))
    // 关闭设置
    await clickText(cdp, '关闭', 500)

    // 3) 权限菜单：可展开只读/工作区内修改/完全权限
    const permMenu = await evalIn(cdp, `(async()=>{const b=[...document.querySelectorAll('[data-composer-card] button,[data-composer-card] [role=button]')].find(x=>/工作区内修改|只读|完全权限/.test(x.textContent||''));if(!b)return '';b.click();await new Promise(r=>setTimeout(r,700));const t=document.body.innerText;return (/只读/.test(t)?'ro ':'')+(/工作区内修改/.test(t)?'ww ':'')+(/完全权限/.test(t)?'full':'')})()`)
    record('权限菜单含三档', /ww/.test(permMenu.value ?? '') && /full/.test(permMenu.value ?? ''), permMenu.value)
    await evalIn(cdp, "document.body.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}))")

    // 4) 当前模型 = opencode-go deepseek-v4.1-flash（high 推理）
    const v = await view(cdp)
    const m = v?.snapshot?.coding?.model
    record('当前模型为 opencode-go deepseek-v4.1-flash', m?.providerId === 'opencode-go' && m?.modelId === 'deepseek-v4.1-flash' && m?.reasoningEffort === 'high', m ? `${m.providerId}/${m.modelId}` : '无')

    // 5) 会话历史侧栏存在（至少当前会话）
    const hasHistory = await evalIn(cdp, `(async()=>{const v=await window.localDshHost.getView();return (v.snapshot?.coding?.sessions?.length||0)>0})()`)
    record('会话历史侧栏有条目', hasHistory.value === true)
  } catch (error) {
    record('执行未抛异常', false, error.message)
  } finally {
    if (!keepOpen) await close()
  }
  return finish()

  function finish() {
    const failed = results.filter((r) => !r.ok)
    console.log(`\nCDP 全量：${results.length - failed.length}/${results.length} 通过`)
    if (failed.length) { console.log('失败项：'); for (const f of failed) console.log(`  - ${f.name}${f.detail ? ' — ' + f.detail : ''}`); process.exit(1) }
    process.exit(0)
  }
}

main().catch((e) => { console.error('CDP 全量异常：', e.message); process.exit(1) })
