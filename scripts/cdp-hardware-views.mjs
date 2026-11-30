/**
 * 硬件三视图真实应用验收：隔离 profile + 已安装知识包，打开工程后点击引脚/外设/时钟页签并截图。
 *
 * 用法：node scripts/cdp-hardware-views.mjs [--port 9510] [--out reports/hardware-ui]
 * 可选：MCU_HARDWARE_PACK_HOME=<包含已安装知识包的用户数据根>
 */
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { spawnSync } from 'node:child_process'
import { TEST_MODEL, evalIn, launchApp, repo, sleep, waitFor } from './lib/cdp-driver.mjs'

const argPort = (() => { const i = process.argv.indexOf('--port'); return i >= 0 ? Number(process.argv[i + 1]) : 9510 })()
const argOut = (() => { const i = process.argv.indexOf('--out'); return i >= 0 ? process.argv[i + 1] : 'reports/hardware-ui' })()
const output = resolve(repo, argOut)
const sourceHome = process.env.MCU_HARDWARE_PACK_HOME?.trim() || join(homedir(), '.mcustudio-harness')
const registryPath = join(sourceHome, 'knowledge', 'registry.json')
if (!existsSync(registryPath)) throw new Error(`知识库 registry 不存在：${registryPath}`)

const sampleRoot = mkdtempSync(join(tmpdir(), 'cdp-hardware-t4-sample-'))
const prepared = spawnSync(process.execPath, [join(repo, 'scripts', 'prepare-usart1-sample.mjs'), '--out', sampleRoot], {
  cwd: repo,
  env: { ...process.env, MCU_KNOWLEDGE_HOME: sourceHome },
  encoding: 'utf8',
})
if (prepared.status !== 0) throw new Error(`USART1 样本准备失败：\n${prepared.stdout ?? ''}\n${prepared.stderr ?? ''}`)
const projectRoot = join(sampleRoot, 'Projects', 'PY32F072E-STK', 'Example', 'USART', 'USART_HyperTerminal_IT')
const configPath = join(projectRoot, 'mcustudio.json')
const projectConfig = JSON.parse(readFileSync(configPath, 'utf8'))

const openProjectPanel = async (cdp) => {
  const opened = await evalIn(cdp, `(async()=>{
    const expand = document.querySelector('[data-sidebar-right-expand]')
    if (expand && !document.querySelector('[data-sidebar-right-guide-entry="mcu-project"]')) {
      expand.click()
      await new Promise(resolve => setTimeout(resolve, 500))
    }
    const entry = document.querySelector('[data-sidebar-right-guide-entry="mcu-project"]')
    if (entry) {
      entry.click()
      await new Promise(resolve => setTimeout(resolve, 500))
      return true
    }
    const tab = [...document.querySelectorAll('[role=tab]')]
      .find(node => (node.textContent||'').trim() === '项目')
    if (!tab) return false
    tab.click()
    await new Promise(resolve => setTimeout(resolve, 500))
    return true
  })()`)
  if (opened.value !== true) return false
  return waitFor(cdp, `!!document.querySelector('section[aria-label="项目"]')`, 20_000)
}

const clickProjectSection = async (cdp, text) => {
  const result = await evalIn(cdp, `(async()=>{
    const panel = document.querySelector('section[aria-label="项目"]')
    const button = panel && [...panel.querySelectorAll('button')]
      .find(node => (node.textContent||'').trim() === ${JSON.stringify(text)})
    if (!button) return false
    button.click()
    await new Promise(resolve => setTimeout(resolve, 700))
    return true
  })()`)
  return result.value === true
}

const clickInnerTab = async (cdp, text) => {
  const rect = await evalIn(cdp, `(()=>{
    const node=[...document.querySelectorAll('[aria-label="硬件页面"] [role=tab]')]
      .find(item => (item.textContent||'').trim() === ${JSON.stringify(text)})
    if (!node) return undefined
    const box=node.getBoundingClientRect()
    return { x: box.x + box.width / 2, y: box.y + box.height / 2 }
  })()`)
  if (rect.value === undefined) return ''
  await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: rect.value.x, y: rect.value.y, button: 'left', clickCount: 1 })
  await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: rect.value.x, y: rect.value.y, button: 'left', clickCount: 1 })
  await sleep(700)
  return (await evalIn(cdp, `[...document.querySelectorAll('[aria-label="硬件页面"] [role=tab]')].find(item => item.getAttribute('aria-selected') === 'true')?.textContent?.trim() ?? ''`)).value ?? ''
}

const clickInstance = (cdp, name) => evalIn(cdp, `(async()=>{
  const node=[...document.querySelectorAll('[aria-label="外设实例"] button')]
    .find(item => (item.querySelector('span')?.textContent||'').trim() === ${JSON.stringify(name)})
  if (!node) return false
  node.click()
  await new Promise(resolve => setTimeout(resolve, 500))
  return true
})()`)

function saveClockValues(values) {
  const temporary = join(projectRoot, '.mcustudio.clock.cdp.tmp')
  const config = { ...projectConfig, clock: { ...projectConfig.clock, values } }
  writeFileSync(temporary, JSON.stringify(config, null, 2) + '\n', 'utf8')
  renameSync(temporary, configPath)
}

async function capture(cdp, file) {
  await sleep(400)
  const response = await cdp.send('Page.captureScreenshot', { format: 'png', fromSurface: true })
  if (!response.result?.data) throw new Error('Page.captureScreenshot 未返回图片')
  writeFileSync(file, Buffer.from(response.result.data, 'base64'))
  console.log(`SHOT ${file}`)
}

async function main() {
  const { cdp, close } = await launchApp({
    port: argPort,
    model: TEST_MODEL,
    extraEnv: { MCU_WORKSPACE_ROOT: projectRoot },
    prepareUserData: userData => {
      cpSync(join(sourceHome, 'knowledge'), join(userData, 'knowledge'), { recursive: true })
    },
  })
  try {
    await waitFor(cdp, `(async()=>{const v=await window.localDshHost?.getView?.();return v?.snapshot&&["ready","idle","failed"].includes(v.snapshot.session.status)?v.snapshot.session.status:null})()`, 30000)
    await evalIn(cdp, 'window.resizeTo(1500, 1000)')
    await sleep(1200)
    const view = await evalIn(cdp, `(async()=>{const v=await window.localDshHost.getView();const c=v.snapshot?.coding;return {binding:c?.knowledgeBinding, sessionId:c?.sessionId, preset:c?.agentPreset}})()`)
    console.log(`VIEW ${JSON.stringify(view.value ?? null)}`)
    const binding = view.value?.binding
    if (binding?.status !== 'snapshot' && binding?.status !== 'preview') {
      const clickedNew = await evalIn(cdp, `(()=>{const node=document.querySelector('button[aria-label="新建会话"]');if(!node)return false;node.click();return true})()`)
      if (clickedNew.value !== true) throw new Error('空白会话未绑定知识包，且无法创建新会话')
      const changed = await waitFor(cdp, `(async()=>{const v=await window.localDshHost.getView();const c=v.snapshot?.coding;return c?.sessionId && c.sessionId !== ${JSON.stringify(view.value?.sessionId ?? '')} && (c.knowledgeBinding?.status === 'snapshot' || c.knowledgeBinding?.status === 'preview')})()`, 15000)
      const next = await evalIn(cdp, `(async()=>{const v=await window.localDshHost.getView();const c=v.snapshot?.coding;return {binding:c?.knowledgeBinding, sessionId:c?.sessionId}})()`)
      console.log(`VIEW_AFTER_NEW ${JSON.stringify(next.value ?? null)}`)
      if (!changed) throw new Error('新会话未取得知识包快照')
    }
    const tabs = await evalIn(cdp, `[...document.querySelectorAll('[role=tab]')].map(node => (node.textContent||'').trim())`)
    console.log(`TABS ${JSON.stringify(tabs.value ?? [])}`)
    if (!await openProjectPanel(cdp)) throw new Error('项目 panel entry not found')
    if (!await clickProjectSection(cdp, '硬件')) throw new Error('未切换到「项目 → 硬件」')
    if (!await waitFor(cdp, `!!document.querySelector('[aria-label="硬件页面"]')`, 20000)) throw new Error('硬件页面未渲染')
    mkdirSync(output, { recursive: true })
    await capture(cdp, join(output, '01-pins.png'))

    if (await clickInnerTab(cdp, '外设') !== '外设') throw new Error('未选中「外设」页签')
    if (!await waitFor(cdp, `!!document.querySelector('[aria-label="外设视图"]')`, 10000)) throw new Error('外设视图未渲染')
    await capture(cdp, join(output, '02-peripherals.png'))
    if (!(await clickInstance(cdp, 'I2C1')).value) throw new Error('未找到 I2C1 实例')
    const i2c = await evalIn(cdp, `({ text: document.body.innerText, hasRemoved: document.body.innerText.includes('DataHoldTimeSel') })`)
    if (i2c.value?.hasRemoved) throw new Error('I2C1 仍显示已删除参数 DataHoldTimeSel')
    await capture(cdp, join(output, '03-peripheral-i2c1.png'))
    if (!(await clickInstance(cdp, 'TIM3')).value) throw new Error('未找到 TIM3 实例')
    const tim3 = await evalIn(cdp, `document.body.innerText.includes('65535')`)
    if (tim3.value !== true) throw new Error('TIM3 未显示 CounterPeriod=65535')

    if (await clickInnerTab(cdp, '时钟') !== '时钟') throw new Error('未选中「时钟」页签')
    if (!await waitFor(cdp, `(() => {
      const view = document.querySelector('[aria-label="时钟视图"]')
      return !!view && !view.querySelector('select')
        && !!view.querySelector('[data-clock-wire="SYSCLK_CLK:AHB_DIV"]')
        && !!view.querySelector('[data-clock-wire="APB_DIV:PCLK_CLK"]')
        && !!view.querySelector('[data-node-id="TIM2_CLK"]')
        && !!view.querySelector('[data-node-id="ADC_CLK"]')
        && view.querySelector('[data-node-id="PCLK_CLK"]')?.textContent.includes('8.00 MHz')
    })()`, 10000)) throw new Error('时钟初值未渲染为 8.00 MHz')
    await capture(cdp, join(output, '04-clock.png'))
    saveClockValues({ ...projectConfig.clock.values, APB_DIV: 'div2' })
    saveClockValues({ ...projectConfig.clock.values, APB_DIV: 'div4' })
    if (!await waitFor(cdp, `document.querySelector('[data-node-id="PCLK_CLK"]')?.textContent.includes('2.00 MHz')`, 2000, 75)) {
      throw new Error('APB_DIV=div4 后 PCLK 未更新为 2.00 MHz')
    }
    saveClockValues({ ...projectConfig.clock.values, HSI_SRC: 24000000, PLL_SRC_SEL: 'HSI', PLL_MUL: 'PLLMUL2' })
    if (!await waitFor(cdp, `(() => {
      const usb = document.querySelector('[data-node-id="USB_CLK"]')
      return usb?.textContent.includes('48.00 MHz') && !!usb.querySelector('[aria-label="时钟配置来源冲突"]')
    })()`, 2000, 75)) throw new Error('USB 时钟未显示 48.00 MHz 或缺少来源冲突')
    await capture(cdp, join(output, '05-clock-usb.png'))

    console.log('CDP hardware views passed: pins, peripherals, clock, atomic refresh and USB source conflict')
  } finally {
    await close()
    rmSync(sampleRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  }
}

main().catch(error => { console.error(`CDP hardware views 异常：${error?.stack ?? error}`); process.exit(1) })
