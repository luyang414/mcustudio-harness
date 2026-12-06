import { arrayAt, child, fail, optionalAt, recordAt, stringAt } from './validation.js'
import { MAX_WORKSPACE_BYTES, type WorkspaceFileOperation, type WorkspaceFileResult } from './workspace-files.js'

export const MAX_PRESENTED_FILES = 12
export const MAX_PRESENTED_PATH_CHARS = 512
export const MAX_PRESENTED_DESCRIPTION_CHARS = 120

export interface PresentedFile {
  readonly path: string
  readonly description?: string
}

export function presentedPathAt(value: unknown, field: string): string {
  const path = stringAt(value, field, { min: 1, max: MAX_PRESENTED_PATH_CHARS })
  if (/[:\\"\p{Cc}\p{Cs}]/u.test(path) || path.split('/').some(part => part === '' || part === '.' || part === '..')) {
    fail(field, 'expected a workspace-relative file path')
  }
  return path
}

export function presentedFilesAt(value: unknown, field: string): readonly PresentedFile[] {
  if (!Array.isArray(value) || value.length === 0 || value.length > MAX_PRESENTED_FILES) fail(field, 'invalid delivery size')
  const entries = arrayAt(value, field, (entry, path) => {
    const raw = recordAt(entry, path)
    const file = presentedPathAt(raw['path'], child(path, 'path'))
    const description = optionalAt(raw['description'], child(path, 'description'), (input, field) => {
      const text = stringAt(input, field, { min: 1, max: MAX_PRESENTED_DESCRIPTION_CHARS })
      if (/[\p{Cc}\p{Cs}]/u.test(text)) fail(field, 'expected a single-line file description')
      return text
    })
    return { path: file, ...(description === undefined ? {} : { description }) }
  })
  if (new Set(entries.map(file => file.path)).size !== entries.length) fail(field, 'duplicate delivery path')
  return entries
}

export type PresentedFileStatus =
  | { readonly status: 'ready'; readonly absolutePath: string }
  | { readonly status: 'missing' | 'unavailable' }

// These formats use byte-based DSH previews. The Office converter has no local bridge.
const bytePreview = /\.(?:bmp|csv|gif|html?|ico|jpe?g|pdf|png|svg|tsv|webp|xlsx?)$/iu
const officePreview = /\.(?:docx?|pptx?)$/iu

/** Verify readability through the same bounded reader as the workspace preview. */
export async function inspectPresentedFile(path: string, read: (request: WorkspaceFileOperation) => Promise<WorkspaceFileResult | undefined>): Promise<PresentedFileStatus> {
  try {
    const stat = await read({ kind: 'stat', path })
    if (stat?.kind !== 'stat') return { status: 'unavailable' }
    if ('absent' in stat) return { status: 'missing' }
    if (stat.bytes === undefined || stat.bytes > MAX_WORKSPACE_BYTES || officePreview.test(path)) return { status: 'unavailable' }
    const request = bytePreview.test(path)
      ? { kind: 'readBytes', path, offset: 0, length: 1 } as const
      : { kind: 'read', path, offset: 1, limit: 1 } as const
    const result = await read(request)
    if (result?.kind !== request.kind || result.version !== stat.version || result.absolutePath !== stat.absolutePath) return { status: 'unavailable' }
    return { status: 'ready', absolutePath: result.absolutePath }
  } catch {
    return { status: 'unavailable' }
  }
}
