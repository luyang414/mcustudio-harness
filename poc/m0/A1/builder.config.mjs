import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))

/** @type {import('electron-builder').Configuration} */
export default {
  appId: 'dev.mcustudio.harness.poc',
  productName: 'McuStudio Harness',
  copyright: 'M0 PoC',
  directories: {
    app: join(here, 'app'),
    output: join(here, 'out'),
  },
  files: ['main.js', 'index.html', 'package.json'],
  // 运行时 app.getName() 取 asar 内 package.json 的 productName，必须显式注入
  extraMetadata: { productName: 'McuStudio Harness' },
  asar: true,
  // 复用已安装的 Electron 44.7.0，避免重复下载/解压（宿主文件锁会导致 tmp 重命名失败）
  electronDist: join(here, '../../..', 'node_modules/electron/dist'),
  win: {
    target: ['dir'],
  },
  // M0-A1 只验证 :dir 产物；签名与差分更新分别由 A3 验证
  forceCodeSigning: false,
}
