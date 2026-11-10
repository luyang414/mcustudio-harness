import base from '../A1/builder.config.mjs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))

/** @type {import('electron-builder').Configuration} */
export default {
  ...base,
  directories: { ...base.directories, output: join(here, 'out') },
  win: {
    target: ['nsis'],
    signtoolOptions: {
      rfc3161TimeStampServer: 'http://timestamp.sectigo.com',
      signingHashAlgorithms: ['sha256'],
    },
  },
  nsis: {
    oneClick: true,
    perMachine: false,
    allowElevation: false,
    createDesktopShortcut: false,
    artifactName: 'McuStudioHarness-Setup-${version}.${ext}',
  },
  publish: [{ provider: 'generic', url: 'http://127.0.0.1:8787/updates/' }],
}
