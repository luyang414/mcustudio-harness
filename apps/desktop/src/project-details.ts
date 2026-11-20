export interface HardwareDraft {
  part: string
  packageName: string
  board: string
  note: string
  wire: boolean
  target: boolean
}

export interface DeclarationDraft {
  sdk: string
  hal: string
  pack: string
  macros: string
  note: string
}

export interface ProjectDetails {
  hardware?: HardwareDraft
  declaration?: DeclarationDraft
}

export type ProjectDetailsPatch =
  | { hardware: HardwareDraft; declaration?: never }
  | { declaration: DeclarationDraft; hardware?: never }

export const PROJECT_DETAIL_TEXT_LIMIT = 256
export const PROJECT_DETAIL_LONG_TEXT_LIMIT = 1024
