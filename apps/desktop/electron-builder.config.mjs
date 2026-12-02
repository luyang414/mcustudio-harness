import { existsSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const root = resolve(here, '../..')
const stage = process.env.MCU_DESKTOP_STAGE

if (!stage || !existsSync(stage)) {
  throw new Error('MCU_DESKTOP_STAGE must point at an existing staging directory (see scripts/desktop-pack.mjs)')
}

/** 从仓库外的暂存目录构建未签名 Windows 安装包。 */
export default {
  appId: 'cn.mcustudio.harness',
  productName: 'McuStudio Harness',
  asar: false,
  npmRebuild: false,
  directories: {
    app: stage,
    output: resolve(root, 'dist', 'desktop'),
  },
  // 白名单收生产入口，暂存目录里的 src / tests / 开发依赖一律不进产物。
  files: [
    'package.json',
    'lib/**/*',
    'renderer-dist/**/*',
    'node_modules/**/*',
    'THIRD_PARTY_NOTICES.md',
    'LICENSES/**/*',
    // Electron loads the sandbox bundle, not the TypeScript preload emit.
    '!lib/preload.cjs',
    '!lib/preload.d.cts',
    // 防御注入式工作区依赖把源码/测试带进产物：生产只需要编译输出。
    '!node_modules/@agent-desktop/*/src/**',
    '!node_modules/@agent-desktop/*/tests/**',
    '!node_modules/@agent-desktop/*/tsconfig.json',
    '!**/*.tsbuildinfo',
    '!**/*.map',
  ],
  extraResources: [
    { from: resolve(stage, 'THIRD_PARTY_NOTICES.md'), to: 'THIRD_PARTY_NOTICES.md' },
    { from: resolve(stage, 'dsh-desktop'), to: 'dsh-desktop' },
    { from: resolve(stage, 'LICENSES'), to: 'LICENSES' },
    ...(existsSync(resolve(stage, 'desktop-account.env')) ? [{ from: resolve(stage, 'desktop-account.env'), to: '.env' }] : []),
    ...(existsSync(resolve(stage, 'rg.exe')) ? [{ from: resolve(stage, 'rg.exe'), to: 'rg.exe' }] : []),
  ],
  electronDist: resolve(root, 'node_modules', 'electron', 'dist'),
  win: { target: 'nsis', artifactName: 'McuStudio-Harness-Setup-${version}-${arch}.${ext}', signAndEditExecutable: false },
  nsis: { oneClick: true, perMachine: false, runAfterFinish: false },
  publish: null,
}
