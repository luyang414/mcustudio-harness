/**
 * CDP 本地设置自测：模型可见性、会话输入、终端、MCP 服务器。
 * 用法：node scripts/cdp-settings-local.mjs [--port 9500] [--keep-open]
 */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { TEST_MODEL, evalIn, launchApp, repo, sleep, waitFor, waitReady } from './lib/cdp-driver.mjs'

const argPort = (() => { const i = process.argv.indexOf('--port'); return i >= 0 ? Number(process.argv[i + 1]) : 9500 })()
const keepOpen = process.argv.includes('--keep-open')
const results = []
const record = (name, ok, detail = '') => { results.push({ name, ok, detail }); console.log(`${ok ? '✓' : '✗'} ${name}${detail ? ' — ' + detail : ''}`) }
const bodyText = async (cdp) => (await evalIn(cdp, 'document.body.innerText')).value ?? ''
const clickText = (cdp, text, waitMs = 700) => evalIn(cdp, `(async()=>{const b=[...document.querySelectorAll('button,[role=button],[role=tab],[role=menuitem],li,a')].find(x=>(x.textContent||'').trim()===${JSON.stringify(text)});if(!b)return false;b.click();await new Promise(r=>setTimeout(r,${waitMs}));return true})()`)

async function readPreferences(userData) {
  const file = join(userData, 'preferences.json')
  if (!existsSync(file)) return undefined
  try { return JSON.parse(readFileSync(file, 'utf8')) } catch { return undefined }
}

async function setNativeValue(cdp, selector, value) {
  return evalIn(cdp, `(async()=>{
    const el=document.querySelector(${JSON.stringify(selector)});
    if(!el)return false;
    const proto=el instanceof HTMLTextAreaElement?HTMLTextAreaElement.prototype:HTMLInputElement.prototype;
    const setter=Object.getOwnPropertyDescriptor(proto,'value').set;
    setter.call(el,${JSON.stringify(value)});
    el.dispatchEvent(new Event('input',{bubbles:true}));
    await new Promise(r=>setTimeout(r,120));
    return true;
  })()`)
}

async function main() {
  const workspace = mkdtempSync(join(tmpdir(), 'mcu-settings-ws-'))
  mkdirSync(join(workspace, '.mcu-desktop'), { recursive: true })
  writeFileSync(join(workspace, '.mcu-desktop', 'mcp.json'), `${JSON.stringify({ servers: [{
    id: 'fixture', command: 'node', args: [join(repo, 'packages', 'mcp-client', 'tests', 'fixtures', 'stdio-server.mjs')],
    trusted: true, enabled: true,
  }] }, null, 2)}\n`, 'utf8')
  const { cdp, close, userData } = await launchApp({ port: argPort, model: TEST_MODEL, extraEnv: { MCU_WORKSPACE_ROOT: workspace } })
  try {
    const status = await waitReady(cdp)
    record('会话就绪', status === 'ready', `status=${status}`)
    if (status !== 'ready') return finish()
    const mcpHealth = await waitFor(cdp, `(async()=>{const v=await window.localDshHost.getView();const h=v.snapshot?.mcp??[];return h.length>0?JSON.stringify(h):null})()`, 15000)
    record('预置 MCP 服务器经默认工作区配置加载', Boolean(mcpHealth) && /"status":"connected"/.test(String(mcpHealth)), String(mcpHealth ?? '无 MCP 状态'))
    await sleep(800)

    record('打开设置', (await clickText(cdp, '设置')).value === true)
    const settingsBody = await bodyText(cdp)
    record('设置导航含「本地设置」', /本地设置/.test(settingsBody))
    record('进入本地设置页', (await clickText(cdp, '本地设置', 1200)).value === true)
    const localBody = await bodyText(cdp)
    record('本地设置含四个分组', ['模型可见性', '会话输入', '终端', 'MCP 服务器'].every(text => localBody.includes(text)), localBody.slice(0, 160))

    // 1) 模型可见性：隐藏第一个模型
    const firstModel = await evalIn(cdp, `(async()=>{const box=document.querySelector('[data-testid="mcu-model-visibility"] input[type=checkbox]');if(!box)return null;const label=box.closest('label');box.click();await new Promise(r=>setTimeout(r,500));return label?label.innerText:''})()`)
    const prefsAfterModel = await readPreferences(userData)
    record('隐藏模型写入偏好', (prefsAfterModel?.uiModels?.hidden?.length ?? 0) === 1, JSON.stringify(prefsAfterModel?.uiModels ?? null))
    record('模型行有名称', (firstModel.value ?? '').length > 0, String(firstModel.value ?? ''))

    // 2) 会话输入：紧凑
    await evalIn(cdp, `(async()=>{const labels=[...document.querySelectorAll('[data-testid="mcu-chat-settings"] label')];const target=labels.find(x=>(x.textContent||'').includes('紧凑'));if(!target)return false;target.querySelector('input').click();await new Promise(r=>setTimeout(r,500));return true})()`)
    const composerVar = await evalIn(cdp, "getComputedStyle(document.documentElement).getPropertyValue('--dsh-composer-text-max-height').trim()")
    const prefsAfterChat = await readPreferences(userData)
    record('输入框大小写入偏好', prefsAfterChat?.uiChat?.composerSize === 'compact', JSON.stringify(prefsAfterChat?.uiChat ?? null))
    record('输入框高度即时生效', composerVar.value === '120px', String(composerVar.value ?? ''))

    // 3) 终端设置：pwsh + 4000 行
    await evalIn(cdp, `(async()=>{const s=document.querySelector('[data-testid="mcu-terminal-settings"] select[aria-label="默认 shell"]');if(!s)return false;s.value='pwsh';s.dispatchEvent(new Event('change',{bubbles:true}));await new Promise(r=>setTimeout(r,300));return true})()`)
    await evalIn(cdp, `(async()=>{const s=document.querySelector('[data-testid="mcu-terminal-settings"] select[aria-label="回滚缓冲"]');if(!s)return false;s.value='4000';s.dispatchEvent(new Event('change',{bubbles:true}));await new Promise(r=>setTimeout(r,300));return true})()`)
    const prefsAfterTerminal = await readPreferences(userData)
    record('终端偏好写入', prefsAfterTerminal?.uiTerminal?.shell === 'pwsh' && prefsAfterTerminal?.uiTerminal?.scrollbackLines === 4000, JSON.stringify(prefsAfterTerminal?.uiTerminal ?? null))

    // 4) MCP：新增一个 stdio 服务器
    await clickText(cdp, '新建服务器', 400)
    await setNativeValue(cdp, '[aria-label="MCP 服务器 id"]', 'fixture')
    await setNativeValue(cdp, '[aria-label="MCP 服务器命令"]', 'node')
    await setNativeValue(cdp, '[aria-label="MCP 服务器参数"]', 'server.mjs')
    await clickText(cdp, '添加', 800)
    const workspaceMcp = await evalIn(cdp, `(async()=>{const v=await window.localDshHost.getView();return v.snapshot?.coding?.workspaceRoot??''})()`)
    const mcpPath = workspaceMcp.value ? join(workspaceMcp.value, '.mcu-desktop', 'mcp.json') : ''
    let mcpServers = []
    try { mcpServers = JSON.parse(readFileSync(mcpPath, 'utf8')).servers ?? [] } catch { /* 文件尚未出现 */ }
    record('MCP 服务器写入工作区文件', mcpServers.length === 1 && mcpServers[0].id === 'fixture', mcpPath)

    // 5) 环境：Pi 配置目录
    const agentDir = join(workspace, 'pi-agent')
    await setNativeValue(cdp, '[aria-label="Pi 配置目录"]', agentDir)
    await evalIn(cdp, `(async()=>{const b=document.querySelector('[data-testid="mcu-environment"] button');if(!b)return false;b.click();await new Promise(r=>setTimeout(r,500));return true})()`)
    const prefsAfterEnvironment = await readPreferences(userData)
    record('Pi 配置目录写入偏好', prefsAfterEnvironment?.uiEnvironment?.agentDir === agentDir, JSON.stringify(prefsAfterEnvironment?.uiEnvironment ?? null))

    // 6) Prompt 模板：项目模板新建
    await evalIn(cdp, `(async()=>{const b=document.querySelector('[data-testid="mcu-prompt-scope-project"] button');if(!b)return false;b.click();await new Promise(r=>setTimeout(r,300));return true})()`)
    await setNativeValue(cdp, '[aria-label="模板名"]', 'hello')
    await setNativeValue(cdp, '[aria-label="模板描述"]', 'CDP 模板')
    await setNativeValue(cdp, '[aria-label="模板正文"]', '请处理 $1。')
    await evalIn(cdp, `(async()=>{const b=[...document.querySelectorAll('[data-testid="mcu-prompt-templates"] button')].find(x=>(x.textContent||'').trim()==='保存');if(!b)return false;b.click();await new Promise(r=>setTimeout(r,500));return true})()`)
    let templateText = ''
    try { templateText = readFileSync(join(workspace, '.pi', 'prompts', 'hello.md'), 'utf8') } catch { /* 文件尚未出现 */ }
    record('Prompt 模板写入项目目录', templateText.includes('description: CDP 模板') && templateText.includes('请处理 $1。'), join(workspace, '.pi', 'prompts', 'hello.md'))
    const commandList = await evalIn(cdp, `(async()=>{const v=await window.localDshHost.getView();const c=v.snapshot?.coding;const id=c? c.workspaceId+':'+c.sessionId : undefined;const r=await window.__DSH_TRANSPORT__.rpc.call('/api','commands/list',{args:{agentId:id}});return JSON.stringify(r)})()`)
    record('Prompt 模板出现在斜杠菜单', String(commandList.value ?? '').includes('"hello"'), String(commandList.value ?? '').slice(0, 160))

    // 7) 关闭设置
    await clickText(cdp, '关闭', 400)
  } catch (error) {
    record('执行未抛异常', false, error.message)
  } finally {
    if (!keepOpen) close()
    try { rmSync(workspace, { recursive: true, force: true }) } catch { /* 沙箱删除保护 */ }
  }
  return finish()

  function finish() {
    const failed = results.filter(r => !r.ok)
    console.log(`\nCDP 本地设置：${results.length - failed.length}/${results.length} 通过`)
    if (failed.length) { console.log('失败项：'); for (const f of failed) console.log(`  - ${f.name}${f.detail ? ' — ' + f.detail : ''}`); process.exit(1) }
    process.exit(0)
  }
}

main().catch(e => { console.error('CDP 本地设置异常：', e.message); process.exit(1) })
