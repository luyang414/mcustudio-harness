import { createHash } from 'node:crypto'
import { lstatSync, readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { safeArchiveEntry } from './knowledge-zip.js'

export const vendorWorkspaceResource = 'vendor-workspace-template/v1'
export const vendorWorkspaceManifest = 'workspace-template.json'
export const vendorWorkspaceSkills = [
  '.agents/skills/produce-mcu-knowledge/SKILL.md',
  '.agents/skills/produce-mcu-clock/SKILL.md',
  '.agents/skills/produce-mcu-peripheral/SKILL.md',
] as const
export const vendorWorkspaceSkillReferences = [
  '.agents/skills/produce-mcu-knowledge/references/series-foundation.md',
  '.agents/skills/produce-mcu-knowledge/references/project-template.md',
  '.agents/skills/produce-mcu-clock/references/clock-contract.md',
  '.agents/skills/produce-mcu-peripheral/references/parameter-format.md',
  '.agents/skills/produce-mcu-peripheral/references/release-workflow.md',
] as const

export interface VendorWorkspaceSnapshotPin {
  readonly version: string
  readonly sourceRevision: string
  readonly manifestSha256: string
}

export const bundledVendorWorkspacePin: VendorWorkspaceSnapshotPin = {
  version: '0.1.11-prototype',
  sourceRevision: '3ebc6ff63ab24db7b8ecbcb425cbca097a9c52dc',
  manifestSha256: 'f6b159460995d7642d531b8e804167df4a33ef1239ae3564d31fe195b7c1fa21',
}

const requiredFiles = [
  'AGENTS.md', 'CLAUDE.md', ...vendorWorkspaceSkills, ...vendorWorkspaceSkillReferences,
  '.gitignore', 'README.md', 'package.json', 'vendor.json', 'docs/vendor-production.md',
  'examples/minimal-series/verify.mjs', 'templates/series/module.json',
  'tools/vendor-knowledge/prepare.mjs', 'tools/build/pack-release.mjs',
  'tools/build/pack-studio-assets.mjs', 'tools/build/revision.mjs', 'tools/build/publish-release.mjs',
  'tools/build/lib/release-platforms.mjs', 'tools/build/lib/vendor-version.mjs',
  'tools/build/lib/studio-archive.mjs', 'tools/build/lib/gitcode-release.mjs',
  'vendors/vendor/project-generate/template.json', 'viewer/index.html',
]

const digest = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex')

function invalid(path: string, reason: string): never {
  throw new Error(`厂商仓模板 ${path}：${reason}`)
}

function jsonRecord(value: unknown): Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) invalid(vendorWorkspaceManifest, '清单格式无效')
  return value as Record<string, unknown>
}

export function readVendorWorkspaceSnapshot(root: string, pin: VendorWorkspaceSnapshotPin) {
  const rootStat = lstatSync(root, { throwIfNoEntry: false })
  if (!rootStat?.isDirectory() || rootStat.isSymbolicLink()) invalid(root, '需要普通目录')
  const manifestPath = join(root, vendorWorkspaceManifest)
  const manifestStat = lstatSync(manifestPath, { throwIfNoEntry: false })
  if (!manifestStat?.isFile() || manifestStat.isSymbolicLink()) invalid(vendorWorkspaceManifest, '需要普通文件')
  const manifest = readFileSync(manifestPath)
  if (digest(manifest) !== pin.manifestSha256) invalid(vendorWorkspaceManifest, '清单摘要不匹配')

  const value = jsonRecord(JSON.parse(manifest.toString('utf8')))
  if (value['format'] !== 'mcu-vendor-workspace-template/1' || value['toolsInterfaceVersion'] !== 1) {
    invalid(vendorWorkspaceManifest, '清单格式或工具接口版本无效')
  }
  if (value['sourceRevision'] !== pin.sourceRevision) invalid(vendorWorkspaceManifest, 'sourceRevision 不匹配')
  if (value['version'] !== pin.version) invalid(vendorWorkspaceManifest, '快照版本不匹配')
  if (!Array.isArray(value['files'])) invalid(vendorWorkspaceManifest, '缺少文件清单')

  const entries = new Map<string, { bytes: number; sha256: string }>()
  const directories = new Set<string>()
  const caseKeys = new Map([[vendorWorkspaceManifest.toLowerCase(), vendorWorkspaceManifest]])
  for (const item of value['files'] as unknown[]) {
    const { path, bytes, sha256 } = jsonRecord(item)
    if (typeof path !== 'string' || !safeArchiveEntry(path) || path.split('/').some(part => part.toLowerCase() === '.git')) {
      invalid(typeof path === 'string' ? path : vendorWorkspaceManifest, '文件路径无效')
    }
    if (typeof bytes !== 'number' || !Number.isSafeInteger(bytes) || bytes < 0
      || typeof sha256 !== 'string' || !/^[a-f0-9]{64}$/u.test(sha256)) invalid(path, '文件大小或摘要无效')
    const parts = path.split('/')
    for (const [index] of parts.entries()) {
      const prefix = parts.slice(0, index + 1).join('/')
      const key = prefix.toLowerCase()
      const isDirectory = index < parts.length - 1
      const existing = caseKeys.get(key)
      if (existing !== undefined && !(existing === prefix && isDirectory && directories.has(prefix))) invalid(path, '路径重复或冲突')
      caseKeys.set(key, prefix)
      if (isDirectory) directories.add(prefix)
    }
    entries.set(path, { bytes, sha256 })
  }
  for (const path of requiredFiles) if (!entries.has(path)) invalid(path, '清单缺少必要文件')

  const files = new Map<string, Buffer>()
  function scan(directory: string, prefix: string): void {
    for (const name of readdirSync(directory)) {
      const path = prefix + name
      const fullPath = join(directory, name)
      const stat = lstatSync(fullPath)
      if (stat.isSymbolicLink()) invalid(path, '链接不受支持')
      if (path === vendorWorkspaceManifest) continue
      if (stat.isDirectory() && directories.has(path)) {
        scan(fullPath, path + '/')
        continue
      }
      const expected = entries.get(path)
      if (!stat.isFile() || expected === undefined) invalid(path, '不在快照清单中')
      if (stat.size !== expected.bytes) invalid(path, '文件大小不匹配')
      const bytes = readFileSync(fullPath)
      if (bytes.length !== expected.bytes || digest(bytes) !== expected.sha256) invalid(path, '文件摘要不匹配')
      files.set(path, bytes)
    }
  }
  scan(root, '')
  for (const path of entries.keys()) if (!files.has(path)) invalid(path, '找不到文件')
  return { pin, manifest, files }
}
