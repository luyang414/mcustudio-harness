/**
 * CDP 设置页截图：打开真实 Electron 的设置面板，逐个进入设置分区并截图。
 * 用法：node scripts/cdp-settings-screenshots.mjs [--port 9501] [--out reports/settings-ui]
 */
import { mkdirSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { TEST_MODEL, evalIn, launchApp, repo, sleep, waitFor } from './lib/cdp-driver.mjs'

const argPort = (() => { const i = process.argv.indexOf('--port'); return i >= 0 ? Number(process.argv[i + 1]) : 9501 })()
const argOut = (() => { const i = process.argv.indexOf('--out'); return i >= 0 ? process.argv[i + 1] : 'reports/settings-ui' })()
const output = resolve(repo, argOut)
const sections = [
  ['通用设置', '01-general'],
  ['Agent 预设', '02-agent-presets'],
  ['提供方', '03-providers'],
  ['模型设置', '04-models'],
  ['命令执行', '05-shell'],
  ['会话', '06-chat'],
  ['终端', '07-terminal'],
  ['环境', '08-environment'],
  ['Prompt 模板', '09-templates'],
  ['MCP 服务器', '10-mcp'],
  ['通知', '11-notifications'],
  ['数据与存储', '12-data'],
  ['账号', '13-account'],
]

const click = (cdp, text) => evalIn(cdp, `(async()=>{
  const button=[...document.querySelectorAll('button,[role=button]')].find(x=>(x.textContent||'').trim()===${JSON.stringify(text)})
  if(!button)return false
  button.click()
  await new Promise(r=>setTimeout(r,700))
  return true
})()`)

const selectSection = (cdp, label) => evalIn(cdp, `(async()=>{
  const dialog=document.querySelector('[role=dialog]')
  const button=dialog?[...dialog.querySelectorAll('nav button')].find(x=>(x.textContent||'').trim()===${JSON.stringify(label)}):null
  if(!button)return false
  button.click()
  await new Promise(r=>setTimeout(r,900))
  return true
})()`)

async function capture(cdp, file) {
  const response = await cdp.send('Page.captureScreenshot', { format: 'png', fromSurface: true })
  if (!response.result?.data) throw new Error('Page.captureScreenshot 未返回图片')
  writeFileSync(file, Buffer.from(response.result.data, 'base64'))
}

async function main() {
  const { cdp, close } = await launchApp({ port: argPort, model: TEST_MODEL })
  try {
    await waitFor(cdp, `(async()=>{const v=await window.localDshHost?.getView?.();return v?.snapshot&&["ready","idle","failed"].includes(v.snapshot.session.status)?v.snapshot.session.status:null})()`, 30000)
    await sleep(1200)
    let opened = false
    for (let attempt = 0; attempt < 3 && !opened; attempt += 1) {
      opened = (await click(cdp, '设置')).value === true
      if (!opened) await sleep(800)
    }
    if (!opened) throw new Error('无法打开设置面板')
    mkdirSync(output, { recursive: true })

    const nav = await evalIn(cdp, `(async()=>{const d=document.querySelector('[role=dialog]');return d?[...d.querySelectorAll('nav button')].map(x=>(x.textContent||'').trim()):[]})()`)
    console.log(`SETTINGS_NAV ${JSON.stringify(nav.value ?? [])}`)

    for (const [label, file] of sections) {
      const selected = await selectSection(cdp, label)
      if (selected.value !== true) {
        console.log(`SKIP ${label} — 未找到导航项`)
        continue
      }
      const path = join(output, `${file}.png`)
      await capture(cdp, path)
      console.log(`SHOT ${path}`)
    }
  } finally {
    await close()
  }
}

main().catch(error => { console.error(`CDP settings screenshots 异常：${error?.stack ?? error}`); process.exit(1) })
