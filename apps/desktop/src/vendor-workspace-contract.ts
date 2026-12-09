export interface VendorWorkspaceRequest {
  readonly vendorId: string
  readonly name: string
  readonly parentDirectory: string
}

export interface VendorWorkspaceReceipt {
  readonly projectRoot: string
  readonly source: {
    readonly version: string
    readonly sourceRevision: string
    readonly manifestSha256: string
  }
  readonly git: { readonly status: 'initialized' } | { readonly status: 'unavailable' | 'failed'; readonly message: string }
  readonly cleanupWarning?: string
  readonly guidanceWarning?: string
}

export interface VendorWorkspaceApi {
  pickParent(): Promise<string | null>
  create(input: VendorWorkspaceRequest): Promise<VendorWorkspaceReceipt>
}

export function isVendorWorkspaceId(value: string): boolean {
  return /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/u.test(value) && value.length <= 48
    && !/^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])$/u.test(value)
}
