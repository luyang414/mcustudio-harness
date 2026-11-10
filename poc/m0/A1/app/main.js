const { app, BrowserWindow } = require('electron')
const { writeFileSync } = require('node:fs')
const { join } = require('node:path')
const { tmpdir } = require('node:os')

app.setName('McuStudio Harness')

const bootFile = join(tmpdir(), 'mcustudio-poc-boot.json')
const readyFile = process.env.MCU_POC_READY_FILE || join(app.getPath('userData'), 'poc-ready.json')

writeFileSync(bootFile, JSON.stringify({ stage: 'module-loaded', versions: process.versions }, null, 2))

app.whenReady().then(async () => {
  const window = new BrowserWindow({ width: 640, height: 400, show: false, title: 'McuStudio Harness' })
  await window.loadFile(join(__dirname, 'index.html'))
  writeFileSync(
    readyFile,
    JSON.stringify({ name: app.getName(), version: app.getVersion(), title: window.getTitle(), packaged: app.isPackaged }, null, 2),
  )
  app.quit()
})
