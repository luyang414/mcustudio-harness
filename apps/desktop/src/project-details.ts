export interface HardwareDraft {
  part: string
  packageName: string
}

export type McuPartSource = 'project-config' | 'legacy-config' | 'keil-device' | 'iar-device' | 'embedded-skill'

export interface DetectedMcuPart {
  readonly part: string
  readonly source: McuPartSource
  readonly evidence: string
}

export type McuPartDetection =
  | { readonly status: 'detected'; readonly detected: DetectedMcuPart; readonly candidates: readonly DetectedMcuPart[] }
  | { readonly status: 'missing'; readonly problem: string; readonly candidates: readonly DetectedMcuPart[] }
  | { readonly status: 'conflict'; readonly problem: string; readonly candidates: readonly DetectedMcuPart[] }

export interface KnowledgeHardwareTarget {
  readonly skillId: string
  readonly version: string
  readonly contentFingerprint: string
  readonly part: string
  readonly packageName: string
}

export interface ProjectKnowledgeAssociationInput {
  readonly projectRoot: string
  readonly target: KnowledgeHardwareTarget
  readonly detailsRevision: string | null
}

export interface ProjectBuildEntry {
  readonly toolchain: string
  readonly path: string
}

export interface ProjectBuildTarget extends ProjectBuildEntry {
  readonly selector: string | null
  readonly part?: string
}

export interface ProjectMetadata {
  readonly displayName?: string
  readonly toolchain?: string
  readonly library?: string
  readonly sdkVersion?: string
  readonly driverCopy?: 'all' | 'need'
}

export interface ProjectDetails {
  hardware?: HardwareDraft
}

export interface ProjectDetailsSnapshot {
  readonly details: ProjectDetails
  readonly detailsRevision?: string | null
  readonly metadata?: ProjectMetadata
}

export type ProjectDetailsSaveResult = ProjectDetails & Pick<ProjectDetailsSnapshot, 'detailsRevision' | 'metadata'>

export type ProjectMetadataPatch = Omit<ProjectMetadata, 'displayName'>
export type ProjectDetailsPatch = { hardware: HardwareDraft } | { project: ProjectMetadataPatch }

export const PROJECT_DETAIL_TEXT_LIMIT = 256
export const PROJECT_LIBRARY_TYPES = ['HAL', 'LL', 'STD'] as const
