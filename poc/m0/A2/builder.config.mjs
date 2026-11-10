import base from '../A1/builder.config.mjs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))

/** @type {import('electron-builder').Configuration} */
export default {
  ...base,
  directories: { ...base.directories, output: join(here, 'out') },
  win: { target: ['nsis'] },
  nsis: {
    oneClick: true,
    perMachine: false,
    allowElevation: false,
    createDesktopShortcut: false,
    createStartMenuShortcut: true,
    shortcutName: 'McuStudio Harness',
    artifactName: 'McuStudioHarness-Setup-${version}.${ext}',
    deleteAppDataOnUninstall: false,
  },
}
