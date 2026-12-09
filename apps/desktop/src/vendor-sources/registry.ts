import { fetchStudioAssetArchive, type StudioAssetCatalogEntry } from '../studio-assets.js'
import type {
  VendorCatalogDocument,
  VendorCatalogRow,
  VendorCatalogView,
  VendorSourceConfig,
  VendorSourceView,
} from './contract.js'
import { copyLocalArchive, readLocalVendorCatalog, type LocalVendorCatalog } from './local.js'
import { fetchRemoteVendorCatalog } from './remote.js'
import { resolveVendorCatalogUrl } from './resolver.js'
import { VendorSourceStore } from './store.js'

interface LoadedSource {
  readonly config: VendorSourceConfig
  readonly catalog: VendorCatalogDocument | LocalVendorCatalog
  readonly view: VendorSourceView
}

function catalogVendor(catalog: VendorCatalogDocument | LocalVendorCatalog) {
  return catalog.vendor
}

function mergeRows(catalogs: readonly LoadedSource[]): VendorCatalogRow[] {
  const rows = new Map<string, VendorCatalogRow>()
  const fingerprints = new Map<string, Set<string>>()
  for (const source of catalogs) {
    for (const entry of source.catalog.entries) {
      const identity = JSON.stringify([entry.kind, entry.assetId, entry.version])
      const key = JSON.stringify([entry.kind, entry.assetId, entry.version, entry.contentFingerprint])
      const previous = rows.get(key)
      const vendorDisplayName = entry.vendorDisplayName ?? source.catalog.vendor.name
      if (previous === undefined) {
        rows.set(key, { ...entry, vendorDisplayName, sourceIds: [source.config.id] })
      } else {
        rows.set(key, { ...previous, vendorDisplayName: previous.vendorDisplayName ?? vendorDisplayName, sourceIds: [...new Set([...previous.sourceIds, source.config.id])] })
      }
      const versions = fingerprints.get(identity) ?? new Set<string>()
      versions.add(entry.contentFingerprint)
      fingerprints.set(identity, versions)
    }
  }
  for (const [key, row] of rows) {
    const identity = JSON.stringify([row.kind, row.assetId, row.version])
    if ((fingerprints.get(identity)?.size ?? 0) > 1) rows.set(key, { ...row, conflict: true })
  }
  return [...rows.values()].sort((left, right) =>
    left.kind.localeCompare(right.kind) || left.vendor.localeCompare(right.vendor)
    || left.assetId.localeCompare(right.assetId) || left.version.localeCompare(right.version, undefined, { numeric: true }))
}

export class VendorCatalogRegistry {
  readonly store: VendorSourceStore
  private readonly fetcher: typeof fetch
  private readonly loaded = new Map<string, LoadedSource>()
  private current: VendorCatalogView = { sources: [], entries: [] }
  private lastRefresh = 0

  constructor(store: VendorSourceStore, fetcher: typeof fetch = fetch) {
    this.store = store
    this.fetcher = fetcher
  }

  snapshot(): VendorCatalogView {
    return this.current
  }

  async refresh(force = false): Promise<VendorCatalogView> {
    if (!force && this.lastRefresh > 0 && Date.now() - this.lastRefresh < 60_000) return this.current
    const configs = this.store.list()
    const settled = await Promise.allSettled(configs.map(async config => {
      if (!config.enabled) {
        return {
          config,
          status: 'disabled' as const,
          view: {
            sourceId: config.id, vendor: '', vendorName: config.label ?? config.id, kind: config.kind,
            location: config.location, ...(config.label === undefined ? {} : { label: config.label }),
            enabled: false, status: 'disabled' as const, entryCount: 0,
          },
          catalog: undefined,
        }
      }
      const catalog = config.kind === 'directory'
        ? readLocalVendorCatalog(config.location)
        : await fetchRemoteVendorCatalog(await resolveVendorCatalogUrl(config.location, this.fetcher), this.fetcher)
      const vendor = catalogVendor(catalog)
      return {
        config,
        status: 'ok' as const,
        catalog,
        view: {
          sourceId: config.id, vendor: vendor.id, vendorName: vendor.name, kind: config.kind,
          location: config.location, ...(config.label === undefined ? {} : { label: config.label }),
          enabled: true, status: 'ok' as const, entryCount: catalog.entries.length,
          fetchedAt: new Date().toISOString(),
        },
      }
    }))
    const sources: VendorSourceView[] = []
    const loaded: LoadedSource[] = []
    for (const [index, result] of settled.entries()) {
      const config = configs[index]!
      if (result.status === 'fulfilled') {
        const value = result.value
        if (value.catalog !== undefined) {
          const source = { config, catalog: value.catalog, view: value.view as VendorSourceView }
          this.loaded.set(config.id, source)
          loaded.push(source)
          sources.push(source.view)
        } else {
          sources.push(value.view as VendorSourceView)
        }
        continue
      }
      const previous = this.loaded.get(config.id)
      const message = result.reason instanceof Error ? result.reason.message : String(result.reason)
      sources.push({
        sourceId: config.id,
        vendor: previous ? catalogVendor(previous.catalog).id : '',
        vendorName: previous ? catalogVendor(previous.catalog).name : config.label ?? config.id,
        kind: config.kind,
        location: config.location,
        ...(config.label === undefined ? {} : { label: config.label }),
        enabled: config.enabled,
        status: 'error',
        problem: { code: 'source_unavailable', message, sourceId: config.id },
        entryCount: previous?.catalog.entries.length ?? 0,
      })
      if (previous) loaded.push(previous)
    }
    this.current = { sources, entries: mergeRows(loaded) }
    this.lastRefresh = Date.now()
    return this.current
  }

  async find(input: {
    readonly kind: 'knowledge' | 'project-template'
    readonly assetId?: string
    readonly skillId?: string
    readonly version: string
    readonly contentFingerprint: string
    readonly sourceId?: string
  }): Promise<VendorCatalogRow | undefined> {
    if (this.current.entries.length === 0) await this.refresh()
    return this.current.entries.find(entry => entry.kind === input.kind
      && entry.version === input.version && entry.contentFingerprint === input.contentFingerprint
      && (input.assetId === undefined || entry.assetId === input.assetId)
      && (input.skillId === undefined || (entry.skillId ?? entry.assetId) === input.skillId)
      && (input.sourceId === undefined || entry.sourceIds.includes(input.sourceId)))
  }

  async downloadArchive(row: VendorCatalogRow, destination: string, sourceId?: string): Promise<void> {
    const selected = sourceId ?? row.sourceIds.find(id => this.loaded.get(id)?.config.kind === 'directory') ?? row.sourceIds[0]
    if (selected === undefined) throw new Error('资源没有可用的厂商源')
    const source = this.loaded.get(selected)
    if (source === undefined) throw new Error('厂商源未加载，请刷新后重试')
    if (source.config.kind === 'directory') {
      copyLocalArchive(source.catalog as LocalVendorCatalog, row, destination)
      return
    }
    await fetchStudioAssetArchive(new URL(row.archive.url), row, destination, this.fetcher)
  }

  async sourceEntries(sourceId: string): Promise<readonly StudioAssetCatalogEntry[]> {
    return this.loaded.get(sourceId)?.catalog.entries ?? []
  }
}
