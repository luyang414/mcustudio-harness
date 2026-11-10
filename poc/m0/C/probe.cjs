const { app, BrowserWindow } = require('electron')
const { writeFileSync, mkdirSync } = require('node:fs')
const { join } = require('node:path')

app.setName('McuStudio Harness')

const site = join(__dirname, 'out/site/index.html')
const out = process.env.MCU_POC_READY_FILE || join(__dirname, 'evidence/style-probe.json')
mkdirSync(join(out, '..'), { recursive: true })

app.whenReady().then(async () => {
  const window = new BrowserWindow({ width: 900, height: 600, show: false })
  await window.loadFile(site)
  await new Promise((done) => setTimeout(done, 250))
  const probe = await window.webContents.executeJavaScript(`(() => {
    const el = document.getElementById('token-probe')
    const button = document.querySelector('button')
    const probeStyle = getComputedStyle(el)
    const buttonStyle = getComputedStyle(button)
    return {
      color: probeStyle.color,
      background: probeStyle.backgroundColor,
      radius: probeStyle.borderRadius,
      buttonRadius: buttonStyle.borderRadius,
      buttonClass: button.className,
      fontFamily: probeStyle.fontFamily,
      title: document.title,
    }
  })()`)
  writeFileSync(out, JSON.stringify(probe, null, 2))
  const image = await window.webContents.capturePage()
  writeFileSync(join(__dirname, 'evidence/screenshot.png'), image.toPNG())
  app.quit()
})
