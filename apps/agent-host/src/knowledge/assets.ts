/**
 * 把固定引用解析成任务 1 适配器需要的宿主资产。
 *
 * 工程模式只经任务 2 的受管 store 解析完整三元组；目录模式使用用户显式登记的本地包
 * 目录。两种模式都不接受模型给出的路径：`host.assets` 完全由 Host 填充。
 */
import { existsSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { KIND_DOCUMENTS, type KnowledgeAssetStore } from '@agent-desktop/knowledge-assets'
import type { ManagedAssets, ProtocolRelease } from './binding.js'
import type { AssetRefValue } from './protocol.js'
import { KnowledgeError } from './protocol.js'

/** 交给固定入口的资产项（`host.assets`）。 */
export type HostAsset =
  | { readonly kind: 'hardware'; readonly ref: AssetRefValue; readonly directory: string }
  | { readonly kind: 'ruleset' | 'sdk_binding'; readonly ref: AssetRefValue; readonly path: string }

export interface ResolvedHostAssets {
  readonly assets: readonly HostAsset[]
  /** 解析到的受管版本；用于历史记录与重放核对。 */
  readonly resolved: readonly { readonly kind: string; readonly ref: AssetRefValue; readonly location: string }[]
}

function isFile(path: string): boolean {
  try {
    return existsSync(path) && statSync(path).isFile()
  } catch {
    return false
  }
}

function isDirectory(path: string): boolean {
  try {
    return existsSync(path) && statSync(path).isDirectory()
  } catch {
    return false
  }
}

function sameRef(left: AssetRefValue, right: AssetRefValue): boolean {
  return left.id === right.id && left.version === right.version && left.content_fingerprint === right.content_fingerprint
}

/**
 * 工程模式：按任务 2 的可见索引解析。
 *
 * 硬件不可用即 `release_unavailable`；规则集/SDK 绑定为 `null`（未安装）时只装配
 * 已登记的资产：事实查询不依赖规则集，判定会由固定入口返回 `package_unavailable`，
 * SDK 映射按缺口降级。已登记但已不可用的规则集仍失败关闭。
 */
export function resolveManagedAssets(store: KnowledgeAssetStore, assetsRoot: string, release: ProtocolRelease, assets: ManagedAssets, verify: 'reference' | 'content' = 'reference'): ResolvedHostAssets {
  const hardware = store.resolve(assets.hardware, { kind: 'hardware', verify })
  if (hardware.status !== 'ok') {
    throw new KnowledgeError('release_unavailable', `hardware ${assets.hardware.id}@${assets.hardware.version} is not installed: ${hardware.message}`)
  }
  const record = hardware.record
  if (record.format_version !== release.format_version || record.structure_profile !== release.structure_profile
    || record.query_contract !== release.query_contract) {
    throw new KnowledgeError('package_incompatible', 'installed hardware package does not match the release format/profile/query contract')
  }
  const directory = join(assetsRoot, hardware.location)
  if (!isFile(join(directory, KIND_DOCUMENTS.hardware))) {
    throw new KnowledgeError('package_unavailable', `hardware package is missing manifest.json: ${hardware.location}`)
  }
  const hostAssets: HostAsset[] = [{ kind: 'hardware', ref: assets.hardware, directory }]
  const locations: { kind: string; ref: AssetRefValue; location: string }[] = [{ kind: 'hardware', ref: assets.hardware, location: hardware.location }]

  if (record.format_version === 'mcu-kb/0.4') {
    for (const [kind, ref] of [['ruleset', assets.ruleset], ['sdk_binding', assets.sdk_binding]] as const) {
      if (ref === null) continue
      const embedded = store.resolveEmbeddedAsset(assets.hardware, kind, ref)
      if (embedded.status === 'error') throw new KnowledgeError('release_unavailable', embedded.message)
      const prefix = kind === 'ruleset' ? 'assessment/' : 'sdk/'
      const filename = `/${ref.id}/${ref.version}.json`
      const candidates = embedded.asset.files.filter(path => path.startsWith(prefix) && path.endsWith(filename))
      if (candidates.length !== 1) throw new KnowledgeError('package_incompatible', `embedded ${kind} has no unique document`)
      const path = candidates[0]!
      const read = store.readManagedFile(assets.hardware, path, { kind: 'hardware' })
      if (read.status === 'error') throw new KnowledgeError('release_unavailable', read.message)
      hostAssets.push({ kind, ref, path: join(directory, path) })
      locations.push({ kind, ref, location: `${hardware.location}/${path}` })
    }
    return { assets: hostAssets, resolved: locations }
  }

  if (assets.ruleset !== null) {
    const ruleset = store.resolve(assets.ruleset, { kind: 'ruleset', verify })
    if (ruleset.status !== 'ok') {
      throw new KnowledgeError('release_unavailable', `ruleset ${assets.ruleset.id}@${assets.ruleset.version} is not available: ${ruleset.message}`)
    }
    if (!sameRef(ruleset.ref, assets.ruleset)) {
      throw new KnowledgeError('release_unavailable', 'resolved ruleset does not match the fixed reference')
    }
    const path = join(assetsRoot, ruleset.location, KIND_DOCUMENTS.ruleset)
    if (!isFile(path)) throw new KnowledgeError('package_unavailable', `ruleset file is missing: ${ruleset.location}`)
    hostAssets.push({ kind: 'ruleset', ref: assets.ruleset, path })
    locations.push({ kind: 'ruleset', ref: assets.ruleset, location: ruleset.location })
  }

  if (assets.sdk_binding !== null) {
    // SDK 绑定不可用只影响 SDK 映射；硬件事实仍可查询。
    const sdk = store.resolve(assets.sdk_binding, { kind: 'sdk-binding', verify })
    if (sdk.status === 'ok' && sameRef(sdk.ref, assets.sdk_binding)) {
      const path = join(assetsRoot, sdk.location, KIND_DOCUMENTS['sdk-binding'])
      if (isFile(path)) {
        hostAssets.push({ kind: 'sdk_binding', ref: assets.sdk_binding, path })
        locations.push({ kind: 'sdk_binding', ref: assets.sdk_binding, location: sdk.location })
      }
    }
  }
  return { assets: hostAssets, resolved: locations }
}

/** 目录模式：只做存在性与身份前置检查，内容核对仍由固定入口重验。 */
export function resolveCatalogAssets(entry: {
  readonly release: ProtocolRelease
  readonly directory: string
  readonly ruleset_path: string | null
  readonly sdk_binding_path: string | null
}): ResolvedHostAssets {
  if (!isDirectory(entry.directory) || !isFile(join(entry.directory, KIND_DOCUMENTS.hardware))) {
    throw new KnowledgeError('catalog_target_unavailable', `catalog package directory is not readable: ${entry.directory}`)
  }
  const hostAssets: HostAsset[] = [{ kind: 'hardware', ref: entry.release.package, directory: entry.directory }]
  const locations = [{ kind: 'hardware', ref: entry.release.package, location: 'directory' }]
  if (entry.release.ruleset_ref !== undefined) {
    if (entry.ruleset_path === null || !isFile(entry.ruleset_path)) {
      throw new KnowledgeError('catalog_target_unavailable', `catalog ruleset is not readable for ${entry.release.ruleset_ref.id}`)
    }
    hostAssets.push({ kind: 'ruleset', ref: entry.release.ruleset_ref, path: entry.ruleset_path })
    locations.push({ kind: 'ruleset', ref: entry.release.ruleset_ref, location: 'file' })
  }
  if (entry.release.sdk_binding_ref !== undefined) {
    if (entry.sdk_binding_path === null || !isFile(entry.sdk_binding_path)) {
      throw new KnowledgeError('catalog_target_unavailable', `catalog SDK binding is not readable for ${entry.release.sdk_binding_ref.id}`)
    }
    hostAssets.push({ kind: 'sdk_binding', ref: entry.release.sdk_binding_ref, path: entry.sdk_binding_path })
    locations.push({ kind: 'sdk_binding', ref: entry.release.sdk_binding_ref, location: 'file' })
  }
  return { assets: hostAssets, resolved: locations }
}
