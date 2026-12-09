export interface VendorIndexEntry {
  readonly vendor: string
  readonly name: string
  readonly repository: string
  readonly catalog?: string
}

export function parseVendorIndex(value: unknown): readonly VendorIndexEntry[]
