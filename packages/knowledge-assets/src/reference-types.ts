export interface ReferenceBundle {
  readonly id: string
  readonly series: string
  readonly version: string
  readonly hardwareFingerprint: string
}

export interface DocumentReference {
  readonly bundle: string
  readonly chunk: string
}

export interface ReferenceMatch {
  readonly ref: DocumentReference
  readonly title: string
  readonly sourceId: string
  readonly sourceVersion: string
  readonly sourceFingerprint: string
  readonly location: string
  readonly part?: string
  readonly excerpt: string
}

export interface ReferenceDocument extends ReferenceMatch {
  readonly text: string
  readonly original: 'available' | 'missing' | 'unverified'
  readonly canOpenPdf: boolean
}
