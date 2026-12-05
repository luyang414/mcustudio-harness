import { existsSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { stagedEmbeddedSkills } from '../../scripts/lib/embeddedskills-package.mjs'

const here = dirname(fileURLToPath(import.meta.url))
const root = resolve(here, '../..')
const stage = process.env.MCU_DESKTOP_STAGE
// 沿用旧 McuStudio 桌面品牌图标（mcustudio_desktop/build/mcu_studio/logo.ico），
// 已从 256x256 母版生成 16–256 多尺寸 icon.ico；icon.png 是同一母版。
const icon = resolve(here, 'build', 'icon.ico')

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
  directories: {
    app: stage,
    output: resolve(root, 'dist', 'desktop'),
    buildResources: resolve(here, 'build'),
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
    // Electron Builder already excludes .d.ts. Apply the same filter to ESM and CJS declarations.
    '!**/*.d.{mts,cts}',
    '!**/*.tsbuildinfo',
    '!**/*.map',
  ],
  extraResources: [
    { from: resolve(stage, 'THIRD_PARTY_NOTICES.md'), to: 'THIRD_PARTY_NOTICES.md' },
    { from: resolve(stage, 'dsh-desktop'), to: 'dsh-desktop' },
    { from: resolve(stage, 'LICENSES'), to: 'LICENSES' },
    { from: resolve(stage, 'desktop-account.env'), to: '.env' },
    { from: resolve(stage, stagedEmbeddedSkills), to: 'embeddedskills' },
    ...(existsSync(resolve(stage, 'rg.exe')) ? [{ from: resolve(stage, 'rg.exe'), to: 'rg.exe' }] : []),
  ],
  electronDist: resolve(root, 'node_modules', 'electron', 'dist'),
  win: {
    target: 'nsis',
    artifactName: 'McuStudio-Harness-Setup-${version}-${arch}.${ext}',
    icon,
    // Embedded icon/version resources need rcedit; signing is still skipped without a certificate.
    signAndEditExecutable: true,
  },
  nsis: {
    oneClick: false,
    perMachine: false,
    allowToChangeInstallationDirectory: true,
    runAfterFinish: false,
    installerIcon: icon,
    uninstallerIcon: icon,
    installerHeaderIcon: icon,
  },
  publish: null,
}
