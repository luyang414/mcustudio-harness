import { codingContextAt, type CodingActionContext } from './coding-context.js'
import { MAX_PATH_CHARS } from './constants.js'
import { arrayAt, boolAt, child, enumAt, fail, idAt, intAt, optionalAt, pathAt, recordAt, stringAt, textAt } from './validation.js'

export const MAX_WORKSPACE_ENTRIES = 1000
export const MAX_WORKSPACE_BYTES = 2 * 1024 * 1024
export const MAX_WORKSPACE_TEXT_BYTES = 512 * 1024
export const MAX_WORKSPACE_LINES = 1000
export const MAX_REFERENCE_ITEMS = 50

type Operation =
  | { readonly kind: 'list' | 'stat' | 'references' }
  | { readonly kind: 'read'; readonly offset: number; readonly limit: number }
  | { readonly kind: 'readBytes'; readonly offset: number; readonly length?: number; readonly baseFile?: string }

export type WorkspaceFileOperation = Operation & { readonly path: string }
export type WorkspaceFileRequest = WorkspaceFileOperation & { readonly context: CodingActionContext }
export interface WorkspaceFileScope { readonly workspaceId: string; readonly sessionId: string }
export type ScopedWorkspaceFileRequest = WorkspaceFileOperation & { readonly scope: WorkspaceFileScope }

export interface WorkspaceFileMetadata {
  readonly absolutePath: string
  readonly version: string
  readonly bytes?: number
}

export type WorkspaceFileResult =
  | { readonly kind: 'list'; readonly path: string; readonly entries: readonly { name: string; type: 'directory' | 'file' }[]; readonly truncated: boolean }
  | { readonly kind: 'references'; readonly items: readonly { path: string; kind: 'directory' | 'file' }[] }
  | { readonly kind: 'stat'; readonly absolutePath: string; readonly absent: true }
  | (WorkspaceFileMetadata & ({ readonly kind: 'stat' }
    | { readonly kind: 'read'; readonly offset: number; readonly text: string; readonly lines: number; readonly eof: boolean }
    | { readonly kind: 'readBytes'; readonly offset: number; readonly base64: string; readonly eof: boolean }))

const kinds = ['list', 'stat', 'read', 'readBytes', 'references'] as const
const workspacePath = (value: unknown, path: string) => stringAt(value, path, { min: 0, max: MAX_PATH_CHARS })

function workspaceFileOperationAt(value: unknown): WorkspaceFileOperation {
  const record = recordAt(value, 'params')
  const kind = enumAt(record['kind'], 'params.kind', kinds)
  const path = workspacePath(record['path'], 'params.path')
  if (kind === 'list' || kind === 'stat' || kind === 'references') return { kind, path }
  if (kind === 'read') return { kind, path,
    offset: intAt(record['offset'], 'params.offset', { min: 1, max: MAX_WORKSPACE_TEXT_BYTES + 1 }),
    limit: intAt(record['limit'], 'params.limit', { min: 1, max: MAX_WORKSPACE_LINES }),
  }
  const length = optionalAt(record['length'], 'params.length', (input, field) => intAt(input, field, { min: 1, max: MAX_WORKSPACE_BYTES }))
  const baseFile = optionalAt(record['baseFile'], 'params.baseFile', pathAt)
  return { kind, path, offset: intAt(record['offset'], 'params.offset', { min: 0, max: Number.MAX_SAFE_INTEGER }),
    ...(length === undefined ? {} : { length }), ...(baseFile === undefined ? {} : { baseFile }) }
}

export function workspaceFileRequestAt(value: unknown): WorkspaceFileRequest {
  const row = recordAt(value, 'params')
  return { ...workspaceFileOperationAt(row), context: codingContextAt(row['context'], 'params.context') }
}

export function scopedWorkspaceFileRequestAt(value: unknown): ScopedWorkspaceFileRequest {
  const row = recordAt(value, 'params')
  const scope = recordAt(row['scope'], 'params.scope')
  return { ...workspaceFileOperationAt(row), scope: {
    workspaceId: idAt(scope['workspaceId'], 'params.scope.workspaceId'),
    sessionId: idAt(scope['sessionId'], 'params.scope.sessionId'),
  } }
}

export function workspaceFileResultAt(value: unknown): WorkspaceFileResult {
  const record = recordAt(value, 'result')
  const kind = enumAt(record['kind'], 'result.kind', kinds)
  if (kind === 'references') {
    if (Array.isArray(record['items']) && record['items'].length > MAX_REFERENCE_ITEMS) fail('result.items', 'too many references')
    return { kind, items: arrayAt(record['items'], 'result.items', (value, field) => {
      const item = recordAt(value, field)
      const path = pathAt(item['path'], child(field, 'path'))
      if (/[:\\"]|\p{Cc}/u.test(path) || path.split('/').some(part => part === '' || part === '.' || part === '..')) {
        fail(child(field, 'path'), 'expected a workspace-relative reference path')
      }
      return { path, kind: enumAt(item['kind'], child(field, 'kind'), ['file', 'directory']) }
    }) }
  }
  if (kind === 'list' && Array.isArray(record['entries']) && record['entries'].length > MAX_WORKSPACE_ENTRIES) fail('result.entries', 'too many entries')
  if (kind === 'list') return { kind, path: workspacePath(record['path'], 'result.path'),
    entries: arrayAt(record['entries'], 'result.entries', (value, path) => {
      const item = recordAt(value, path)
      const name = stringAt(item['name'], child(path, 'name'), { max: 256 })
      if (name === '.' || name === '..' || /[/\\\0]/u.test(name)) fail(child(path, 'name'), 'expected a basename')
      return { name, type: enumAt(item['type'], child(path, 'type'), ['file', 'directory']) }
    }), truncated: boolAt(record['truncated'], 'result.truncated') }
  if (record['absent'] !== undefined) {
    if (kind !== 'stat' || record['absent'] !== true) fail('result.absent', 'expected true on stat only')
    if (record['version'] !== undefined || record['bytes'] !== undefined) fail('result', 'absent stat cannot carry file metadata')
    return { kind, absolutePath: pathAt(record['absolutePath'], 'result.absolutePath'), absent: true }
  }
  const bytes = optionalAt(record['bytes'], 'result.bytes', (input, path) => intAt(input, path, { min: 0, max: Number.MAX_SAFE_INTEGER }))
  const metadata = { absolutePath: pathAt(record['absolutePath'], 'result.absolutePath'),
    version: stringAt(record['version'], 'result.version'), ...(bytes === undefined ? {} : { bytes }) }
  if (kind === 'stat') return { kind, ...metadata }
  const offset = intAt(record['offset'], 'result.offset', { min: kind === 'read' ? 1 : 0, max: Number.MAX_SAFE_INTEGER })
  const eof = boolAt(record['eof'], 'result.eof')
  if (kind === 'read') return { kind, ...metadata, offset, eof, text: textAt(record['text'], 'result.text'),
    lines: intAt(record['lines'], 'result.lines', { min: 0, max: MAX_WORKSPACE_LINES }) }
  const base64 = stringAt(record['base64'], 'result.base64', { min: 0, max: Math.ceil(MAX_WORKSPACE_BYTES / 3) * 4 })
  if (base64.length % 4 !== 0 || !/^[A-Za-z0-9+/]*={0,2}$/u.test(base64)) fail('result.base64', 'expected base64 bytes')
  return { kind, ...metadata, offset, eof, base64 }
}
