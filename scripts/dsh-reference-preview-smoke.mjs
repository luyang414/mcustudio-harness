import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { createServer } from 'node:http'
import { createRequire } from 'node:module'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { _electron } from 'playwright'
import { startReferencePreview } from './dsh-reference-preview.mjs'

const local = process.argv.includes('--local')
if (!local && !process.env.DSH_SOURCE_ROOT) throw new Error('Set DSH_SOURCE_ROOT to the isolated built DSH checkout')
const upstream = local ? undefined : resolve(process.env.DSH_SOURCE_ROOT)
const desktop = process.argv.includes('--electron')
assert(!local || desktop, 'The local assembly smoke runs in Electron')
const preview = desktop ? undefined : await startReferencePreview(upstream)
let app
let browser
let page
const errors = []
const remote = []

async function assertElectronNetworkBoundary(app) {
  let requests = 0
  const canary = createServer((_request, response) => { requests++; response.end('outside preview') })
  await new Promise((ready, reject) => { canary.once('error', reject); canary.listen(0, '127.0.0.1', ready) })
  try {
    const result = await app.evaluate(async ({ BrowserWindow }, url) => {
      try {
        await BrowserWindow.getAllWindows()[0].webContents.session.fetch(url)
        return 'allowed'
      } catch (error) {
        return error.message
      }
    }, `http://127.0.0.1:${canary.address().port}/canary`)
    assert.match(result, /ERR_BLOCKED_BY_CLIENT/)
    assert.equal(requests, 0)
  } finally {
    await new Promise(ready => canary.close(ready))
  }
}

try {
  if (desktop) {
    const entry = fileURLToPath(new URL('./dsh-reference-electron.mjs', import.meta.url))
    assert(existsSync(entry), 'Electron reference preview has no application entry')
    const env = { ...process.env }
    delete env.ELECTRON_RUN_AS_NODE
    delete env.NODE_OPTIONS
    if (local) delete env.DSH_SOURCE_ROOT
    app = await _electron.launch({
      args: [entry, '--reference-smoke', '--lang=en-US', ...local ? ['--local'] : []],
      env,
    })
    page = await app.firstWindow()
  } else {
    const { chromium } = createRequire(resolve(upstream, 'apps/web/package.json'))('playwright')
    browser = await chromium.launch()
    page = await browser.newPage({ locale: 'en-US', viewport: { width: 1440, height: 900 } })
  }
  page.setDefaultTimeout(12_000)
  page.on('pageerror', error => errors.push(error.message))
  page.on('console', message => {
    if (message.type() === 'error' || message.text().startsWith('web boot: warning')) errors.push(message.text())
  })
  page.on('request', request => {
    const url = new URL(request.url())
    if (url.protocol === 'data:' || url.href.startsWith(`blob:${desktop ? 'dsh-reference://app' : preview.origin}/`)) return
    if ((desktop ? url.protocol !== 'dsh-reference:' || url.host !== 'app' : url.origin !== preview.origin)
      || url.pathname.startsWith('/api/')) remote.push(url.href)
  })
  if (desktop) {
    await page.waitForURL('dsh-reference://app/index.html')
    assert.deepEqual(await page.evaluate(() => [typeof window.require, typeof window.mcuDesktop, typeof window.dshDesktopBoot]),
      ['undefined', 'undefined', 'undefined'])
    if (process.platform === 'win32') {
      assert(await page.locator('html[data-platform="win32"][data-windows-titlebar]').count())
      assert(await page.evaluate(() => 'windowControlsOverlay' in navigator))
    }
    assert(await page.evaluate(() => window.open('about:blank') === null))
    await assertElectronNetworkBoundary(app)
  } else {
    await page.route('**/*', route => {
      const url = new URL(route.request().url())
      return url.origin === preview.origin && !url.pathname.startsWith('/api/') ? route.continue() : route.abort()
    })
    const response = await page.goto(`${preview.origin}/index.html`)
    assert.equal(response.status(), 200)
  }
  const tree = page.getByRole('tree', { name: 'Sessions' })
  await tree.waitFor()
  if (desktop && process.platform === 'win32') {
    const geometry = await page.locator('[data-shell-bottom]').locator('..').evaluate(frame => ({
      padding: getComputedStyle(frame).paddingTop,
      drag: getComputedStyle(frame, '::before').getPropertyValue('-webkit-app-region'),
    }))
    assert.deepEqual(geometry, { padding: '40px', drag: 'drag' })
  }
  assert.equal(await page.locator('[data-slot="sidebar.brand.name"]').innerText(), 'McuStudio Harness')
  const mark = page.locator('[data-slot="sidebar.brand.mark"] img').first()
  await mark.waitFor()
  assert(await mark.evaluate(node => node.complete && node.naturalWidth > 0))
  const ids = await page.evaluate(() => window.__DSH_BOOT__.entries.map(entry => entry.id))
  assert.equal(new Set(ids).size, ids.length, 'Duplicate client modules in the graph')
  if (local) {
    for (const id of ['@deepseek-ai/dsh-client-ui-chat', '@deepseek-ai/dsh-client-ui-message-feedback',
      '@deepseek-ai/dsh-client-ui-open-in-app', '@deepseek-ai/dsh-client-ui-entry-customization', '@deepseek-ai/dsh-experimental-client-ui-stats']) {
      assert(ids.includes(id), `${id} is missing from the local graph`)
    }
  } else assert.equal(ids.filter(id => id.startsWith('@deepseek-ai/')).length, 53)
  for (const suffix of ['ui-brand-official', 'ui-plugin-manager', 'ui-cordis', 'cordis-client-runner', 'api-job-controller', 'ui-settings-account', 'client-hmr']) {
    assert(!ids.some(id => id.endsWith(`-${suffix}`)), `${suffix} is still in the graph`)
  }
  const history = tree.getByText('Fixture 历史会话', { exact: true })
  await history.click()
  const tool = page.locator('[data-tool="web_search"]').first()
  await tool.waitFor({ state: 'attached' })
  assert.equal(await page.title(), 'Fixture 历史会话 — McuStudio Harness')
  if (desktop && process.platform === 'win32') await page.keyboard.press('Control+Alt+n')
  else await page.getByRole('button', { name: 'New session', exact: true }).filter({ hasText: 'New Session' }).click()
  const input = page.locator('[data-composer-input][contenteditable="true"]:visible')
  const prompt = 'Hello from the local reference preview.'
  await input.fill(prompt)
  await input.press('Enter')
  await page.locator('[data-conversation-session]').getByText(prompt, { exact: true }).waitFor()
  await history.click()
  await tool.waitFor({ state: 'attached' })
  await page.locator('[data-sidebar-right-expand]').click()
  await page.locator('[data-sidebar-right-guide-entry="files"]').click()
  await page.getByRole('button', { name: 'README.md', exact: true }).click()
  await page.locator('[data-textpreview-body]').getByText('Local preview fixture.', { exact: true }).waitFor()
  if (process.env.MCU_DSH_PREVIEW_SCREENSHOT) await page.screenshot({ path: process.env.MCU_DSH_PREVIEW_SCREENSHOT, scale: 'css' })
  if (local) {
    await page.getByRole('tab').filter({ hasText: /^Files$/ }).click()
    const [chunk] = await Promise.all([
      page.waitForResponse(response => new URL(response.url()).pathname.endsWith('/client.pdf.js')),
      page.getByRole('button', { name: 'Fixture.pdf', exact: true }).click(),
    ])
    assert.equal(chunk.status(), 200)
    await page.locator('[data-pdf-preview] canvas').waitFor()
    await page.waitForFunction(() => {
      const canvas = document.querySelector('[data-pdf-preview] canvas')
      if (!canvas?.width || !canvas.height) return false
      const pixel = canvas.getContext('2d')?.getImageData(canvas.width / 2, canvas.height / 2, 1, 1).data
      return pixel?.[0] < 64 && pixel[3] === 255
    })
    await page.getByRole('tab').filter({ hasText: /^README\.md$/ }).click()
  }

  await page.getByRole('button', { name: 'Settings', exact: true }).click()
  const settings = page.getByRole('dialog', { name: 'Settings' })
  await settings.getByRole('button', { name: 'Shell', exact: true }).click()
  const timeout = settings.getByLabel('Command timeout (ms)', { exact: true })
  assert.equal(await timeout.inputValue(), '30000')
  assert(await timeout.isDisabled())
  assert.equal(await settings.getByRole('button', { name: 'Plugins', exact: true }).count(), 0)
  if (desktop) {
    await settings.getByRole('button', { name: 'Close', exact: true }).click()
    await app.evaluate(({ BrowserWindow }) => { BrowserWindow.getAllWindows()[0].setContentSize(1024, 768) })
    await page.waitForFunction(() => Math.abs(innerWidth - 1024) <= 1 && innerHeight === 768)
    await page.locator('[data-textpreview-body]').getByText('Local preview fixture.', { exact: true }).waitFor()
    if (process.env.MCU_DSH_PREVIEW_NARROW_SCREENSHOT) {
      await page.screenshot({ path: process.env.MCU_DSH_PREVIEW_NARROW_SCREENSHOT, scale: 'css' })
    }
  }
  assert.deepEqual(errors, [])
  assert.deepEqual(remote, [])
  console.log(`Reference ${desktop ? 'Electron' : 'Chromium'} smoke passed: real index, local brand, composer, session tools, file preview${local ? ', lazy PDF render' : ''}, shell settings, no backend or external requests`)
} catch (error) {
  console.error(JSON.stringify({ errors, remote, visible: (await page?.locator('body').innerText().catch(() => undefined))?.slice(-600) }, null, 2))
  throw error
} finally {
  await browser?.close()
  await app?.close()
  await preview?.close()
}
