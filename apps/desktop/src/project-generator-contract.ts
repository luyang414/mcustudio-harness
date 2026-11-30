export type ProjectGeneratorToolchain = 'MDK-ARM' | 'IAR' | 'EIDE' | 'Makefile' | 'CMake'
export type ProjectGeneratorLibrary = 'HAL' | 'LL'

export interface ProjectGeneratorPin {
  readonly skillId: string
  readonly version: string
  readonly contentFingerprint: string
}

export interface ProjectGeneratorRequest {
  readonly projectRoot: string
  readonly sdkRoot: string
  readonly sdkVersion: string
  readonly part: string
  readonly package: string
  readonly series?: string
  readonly library: ProjectGeneratorLibrary
  readonly toolchain: ProjectGeneratorToolchain
  readonly projectName: string
  readonly driverCopy?: 'need' | 'all'
  readonly stack?: { readonly minBytes: number }
  readonly heap?: { readonly heapBytes: number }
  readonly clock?: Record<string, unknown>
}

export interface ProjectGeneratorConfirmation {
  readonly packFingerprint: string
  readonly entrySha256: string
  readonly planHash: string
  readonly projectRoot: string
  readonly sdkRoot: string
  readonly toolchain: string
}

export interface ProjectGeneratorImportRequest {
  readonly projectRoot: string
  readonly package?: string
  readonly library?: ProjectGeneratorLibrary
  readonly knowledgePack?: string
  readonly clock?: Record<string, unknown>
  readonly configurator?: string
  readonly outFile?: string
  /** Preview base hash of mcustudio.json; null means the file did not exist. */
  readonly expectedSha256?: string | null
  /** Preview hash of the configurator file. */
  readonly expectedConfiguratorSha256?: string
  /** CLI-only escape hatch; the desktop service always forces a dry-run. */
  readonly write?: boolean
}

export interface ProjectGeneratorReceipt {
  readonly status: string
  readonly [key: string]: unknown
}

export interface ProjectGeneratorApi {
  chooseProjectRoot(): Promise<string | null>
  chooseSdkRoot(): Promise<string | null>
  plan(input: { readonly pin: ProjectGeneratorPin; readonly request: ProjectGeneratorRequest }): Promise<ProjectGeneratorReceipt>
  create(input: {
    readonly pin: ProjectGeneratorPin
    readonly request: ProjectGeneratorRequest
    readonly planHash: string
  }): Promise<ProjectGeneratorReceipt | null>
  import(input: {
    readonly pin: ProjectGeneratorPin
    readonly request: ProjectGeneratorImportRequest
  }): Promise<ProjectGeneratorReceipt>
  applyImport(input: {
    readonly pin: ProjectGeneratorPin
    readonly request: ProjectGeneratorImportRequest
  }): Promise<ProjectGeneratorReceipt>
}
