import { existsSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { stagedEmbeddedSkills } from '../../scripts/lib/embeddedskills-package.mjs'
import { vendorWorkspaceResource } from './lib/vendor-workspace-snapshot.js'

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
  asar: true,
  // ConPTY binaries and libraries must stay next to the native node-pty module on disk.
  asarUnpack: ['node_modules/node-pty/**/*'],
  npmRebuild: false,
  // Keep the Chromium locales for the languages shipped by DSH, including regional variants.
  electronLanguages: ['de', 'en-GB', 'en-US', 'es', 'es-419', 'fr', 'ja', 'pt-BR', 'pt-PT', 'ru', 'zh-CN', 'zh-TW'],
  // 品牌图标留档于 apps/desktop/build。打包默认在仓库根 build 查找资源。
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
    '!node_modules/@mcustudio/*/src/**',
    '!node_modules/@mcustudio/*/tests/**',
    '!node_modules/@mcustudio/*/tsconfig.json',
    `!${stagedEmbeddedSkills}{,/**/*}`,
    `!${vendorWorkspaceResource}{,/**/*}`,
    // Electron Builder already excludes .d.ts. Apply the same filter to ESM and CJS declarations.
    '!**/*.d.{mts,cts}',
    '!**/*.tsbuildinfo',
    '!**/*.map',
  ],
  extraResources: [
    { from: resolve(stage, 'THIRD_PARTY_NOTICES.md'), to: 'THIRD_PARTY_NOTICES.md' },
    { from: resolve(stage, 'dsh-desktop'), to: 'dsh-desktop' },
    { from: resolve(stage, 'LICENSES'), to: 'LICENSES' },
    { from: resolve(stage, 'vendor-index.json'), to: 'vendor-index.json' },
    ...(existsSync(resolve(stage, 'desktop-account.env')) ? [{ from: resolve(stage, 'desktop-account.env'), to: '.env' }] : []),
    { from: resolve(stage, stagedEmbeddedSkills), to: 'embeddedskills' },
    { from: resolve(stage, vendorWorkspaceResource), to: vendorWorkspaceResource },
    ...(existsSync(resolve(stage, 'rg.exe')) ? [{ from: resolve(stage, 'rg.exe'), to: 'rg.exe' }] : []),
  ],
  electronDist: resolve(root, 'node_modules', 'electron', 'dist'),
  win: {
    target: 'nsis',
    artifactName: 'McuStudio-Harness-Setup-${version}-${arch}.${ext}',
    // Keep Windows version metadata. Signing is skipped without a certificate.
    signAndEditExecutable: true,
  },
  nsis: {
    oneClick: false,
    perMachine: false,
    allowToChangeInstallationDirectory: true,
    runAfterFinish: false,
  },
  publish: null,
}
