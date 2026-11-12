const { ipcRenderer } = require('electron')

if (process.isMainFrame && location.protocol === 'dsh-reference:' && location.host === 'app') {
  const height = process.argv.find(arg => arg.startsWith('--dsh-reference-caption='))?.split('=')[1]
  const mark = () => {
    const root = document.documentElement
    root.dataset.platform = 'win32'
    root.dataset.windowsTitlebar = ''
    root.style.setProperty('--dsh-windows-titlebar-height', `${height}px`)
  }
  if (document.documentElement) mark()
  else window.addEventListener('DOMContentLoaded', mark, { once: true })

  ipcRenderer.on('dsh-reference:fullscreen', (_event, fullscreen) => {
    if (fullscreen) document.documentElement.dataset.fullscreen = 'true'
    else delete document.documentElement.dataset.fullscreen
  })
}
