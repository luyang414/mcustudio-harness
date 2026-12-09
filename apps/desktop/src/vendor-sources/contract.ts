import type { StudioAssetCatalogEntry } from '../studio-assets.js'
import type { VendorIndexEntry } from './index-file.js'

export type VendorSourceKind = 'https' | 'directory'

export interface VendorSourceConfig {
  readonly id: string
  readonly kind: VendorSourceKind
  readonly location: string
  readonly label?: string
  readonly enabled: boolean
}

export type VendorSourceProblemCode =
  | 'format'
  | 'vendor_identity'
  | 'entry_invalid'
  | 'version_conflict'
  | 'archive_invalid'
  | 'source_unavailable'

export interface VendorSourceProblem {
  readonly code: VendorSourceProblemCode
  readonly message: string
  readonly sourceId: string
  readonly entryIndex?: number
  readonly assetId?: string
}

export interface VendorSourceView {
  readonly sourceId: string
  readonly vendor: string
  readonly vendorName: string
  readonly kind: VendorSourceKind
  readonly location: string
  readonly label?: string
  readonly enabled: boolean
  readonly status: 'ok' | 'error' | 'disabled' | 'loading'
  readonly problem?: VendorSourceProblem
  readonly entryCount: number
  readonly fetchedAt?: string
}

export interface VendorCatalogRow extends StudioAssetCatalogEntry {
  readonly sourceIds: readonly string[]
  readonly conflict?: boolean
}

export interface VendorCatalogView {
  readonly sources: readonly VendorSourceView[]
  readonly entries: readonly VendorCatalogRow[]
}

export interface VendorSourcesApi {
  list(): Promise<VendorCatalogView>
  suggestions(): Promise<readonly VendorIndexEntry[]>
  pickDirectory(): Promise<string | null>
  add(input: { readonly kind: VendorSourceKind; readonly location: string; readonly label?: string }): Promise<VendorCatalogView>
  update(input: { readonly id: string; readonly label?: string; readonly enabled?: boolean }): Promise<VendorCatalogView>
  remove(id: string): Promise<VendorCatalogView>
  refresh(): Promise<VendorCatalogView>
}

export interface VendorCatalogDocument {
  readonly format: 'mcustudio-vendor-catalog/1'
  readonly vendor: {
    readonly id: string
    readonly name: string
    readonly homepage?: string
  }
  readonly generatedAt?: string
  readonly entries: readonly StudioAssetCatalogEntry[]
}
