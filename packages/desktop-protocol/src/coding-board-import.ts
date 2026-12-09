import { child, enumAt, fail, idAt, intAt, recordAt, stringAt } from './validation.js'

export const BOARD_IMPORT_CHUNK_BYTES = 4 * 1024 * 1024
export const BOARD_SOURCE_LIMIT = 8 * 1024 * 1024
export const BOARD_IMPORT_DRAFT_PREFIX = 'Altium 网表：'

export interface CodingBoardBindingProposal {
  readonly id: string
  readonly detailsRevision: string
  readonly componentRef: string
  readonly target: { readonly path: string; readonly toolchain: string; readonly selector: string | null; readonly part?: string }
  readonly boardName: string
  readonly boardRevision: string
}

/** 会话确认卡保存后的回执；卡片据此收起，绑定本身以工程配置为准。 */
export interface CodingBoardBindingReceipt {
  readonly name: string
  readonly revision: string
  readonly componentRef: string
}

export type CodingBoardImportView = { readonly id: string; readonly fileName: string } & (
  | { readonly status: 'ready'; readonly componentCount: number; readonly netCount: number; readonly bindingProposal?: CodingBoardBindingProposal
    readonly savedBinding?: CodingBoardBindingReceipt }
  | { readonly status: 'error'; readonly message: string }
)

export interface CodingBoardImportChunk {
  readonly fileName: string
  readonly sha256: string
  readonly size: number
  readonly base64: string
}

export function isBoardImportPath(path: unknown): path is string {
  if (typeof path !== 'string' || path.length > 4096 || !/\.net$/iu.test(path)) return false
  // Only plain local paths. Exclude control characters, Windows device paths, and alternate data streams.
  // oxlint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f]/u.test(path)) return false
  if (/^[a-z]:[/\\]/iu.test(path)) return !/[:<>?"|*]/u.test(path.slice(2))
  return /^\/[^/]/u.test(path) && !/[:\\]/u.test(path)
}

/** Extract a single path from the compose box, before any session references are expanded. */
export function boardImportPathFromText(text: string): string | undefined {
  const lines = text.split(/\r?\n/u).filter(line => line.startsWith(BOARD_IMPORT_DRAFT_PREFIX))
  if (lines.length > 0) {
    const path = lines.length === 1 ? lines[0]?.slice(BOARD_IMPORT_DRAFT_PREFIX.length).trim() : undefined
    return isBoardImportPath(path) ? path : undefined
  }
  const value = text.trim().replace(/^(?:(?:请|帮我|请帮我)\s*)?(?:解析(?:一下)?(?:\s*(?:Altium\s*)?网表)?|导入(?:\s*(?:Altium\s*)?网表)?|网表(?:路径)?|(?:parse|import)\s+(?:the\s+)?(?:Altium\s+)?netlist)(?:[\s:：]+|(?=["'`“]))/iu, '')
  const quoted = /^(?:"([^"]+)"|'([^']+)'|`([^`]+)`|“([^”]+)”)[。.!！]?$/u.exec(value)
  const path = quoted === null ? value : quoted.slice(1).find(item => item !== undefined)
  return isBoardImportPath(path) ? path : undefined
}

export function boardImportPathAt(input: unknown, path: string): string {
  if (!isBoardImportPath(input)) fail(path, 'expected an absolute local .NET path')
  return input
}

export function codingBoardImportViewAt(value: unknown, path: string): CodingBoardImportView {
  const row = recordAt(value, path)
  const status = enumAt(row['status'], child(path, 'status'), ['ready', 'error'] as const)
  const id = idAt(row['id'], child(path, 'id'))
  const fileName = stringAt(row['fileName'], child(path, 'fileName'), { min: 1, max: 256 })
  return status === 'error'
    ? { status, id, fileName, message: stringAt(row['message'], child(path, 'message'), { min: 1, max: 512 }) }
    : { status, id, fileName, componentCount: intAt(row['componentCount'], child(path, 'componentCount'), { min: 0 }),
      netCount: intAt(row['netCount'], child(path, 'netCount'), { min: 0 }),
      ...(row['bindingProposal'] === undefined ? {} : {
        bindingProposal: codingBoardBindingProposalAt(row['bindingProposal'], child(path, 'bindingProposal')),
      }),
      ...(row['savedBinding'] === undefined ? {} : {
        savedBinding: codingBoardBindingReceiptAt(row['savedBinding'], child(path, 'savedBinding')),
      }) }
}

function labelAt(input: unknown, path: string, max = 256): string {
  const result = stringAt(input, path, { max })
  // oxlint-disable-next-line no-control-regex -- binding fields are single-line values.
  if (result.trim() === '' || /[\u0000-\u001f\u007f]/u.test(result)) fail(path, 'expected a single-line value')
  return result
}

export function codingBoardBindingReceiptAt(value: unknown, path: string): CodingBoardBindingReceipt {
  const row = recordAt(value, path)
  return {
    name: labelAt(row['name'], child(path, 'name')),
    revision: labelAt(row['revision'], child(path, 'revision')),
    componentRef: labelAt(row['componentRef'], child(path, 'componentRef')),
  }
}

export function codingBoardBindingProposalAt(value: unknown, path: string): CodingBoardBindingProposal {
  const row = recordAt(value, path)
  const targetPath = child(path, 'target')
  const target = recordAt(row['target'], targetPath)
  const id = idAt(row['id'], child(path, 'id'))
  if (!/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/u.test(id)) {
    fail(child(path, 'id'), 'invalid board proposal ID')
  }
  const detailsRevision = stringAt(row['detailsRevision'], child(path, 'detailsRevision'), { min: 71, max: 71 })
  if (!/^sha256:[a-f0-9]{64}$/u.test(detailsRevision)) fail(child(path, 'detailsRevision'), 'invalid project revision')
  return {
    id, detailsRevision,
    componentRef: labelAt(row['componentRef'], child(path, 'componentRef')),
    boardName: labelAt(row['boardName'], child(path, 'boardName')),
    boardRevision: labelAt(row['boardRevision'], child(path, 'boardRevision')),
    target: {
      path: labelAt(target['path'], child(targetPath, 'path'), 1024),
      toolchain: labelAt(target['toolchain'], child(targetPath, 'toolchain')),
      selector: target['selector'] === null ? null : labelAt(target['selector'], child(targetPath, 'selector')),
      ...(target['part'] === undefined ? {} : { part: labelAt(target['part'], child(targetPath, 'part')) }),
    },
  }
}

export function codingBoardImportChunkAt(value: unknown, path: string): CodingBoardImportChunk {
  const row = recordAt(value, path)
  const sha256 = stringAt(row['sha256'], child(path, 'sha256'), { min: 64, max: 64 })
  if (!/^[a-f0-9]{64}$/u.test(sha256)) fail(child(path, 'sha256'), 'invalid netlist digest')
  return {
    fileName: stringAt(row['fileName'], child(path, 'fileName'), { min: 1, max: 256 }),
    sha256,
    size: intAt(row['size'], child(path, 'size'), { min: 1, max: BOARD_SOURCE_LIMIT }),
    base64: stringAt(row['base64'], child(path, 'base64'), { min: 4, max: 4 * Math.ceil(BOARD_IMPORT_CHUNK_BYTES / 3) }),
  }
}
