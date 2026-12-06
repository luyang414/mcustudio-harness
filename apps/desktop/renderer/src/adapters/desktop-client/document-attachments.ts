import { ATTACHMENT_LIMITS } from '@mcustudio/desktop-protocol'

export type DocumentAttachmentFormat = 'pdf' | 'xlsx' | 'xls'
export type DocumentAttachmentFailure = 'DOCUMENT_TOO_LARGE' | 'DOCUMENT_NO_TEXT'
  | 'DOCUMENT_INVALID' | 'DOCUMENT_TIMEOUT' | 'DOCUMENT_UNAVAILABLE'

export const DOCUMENT_ATTACHMENT_LIMIT = 16 * 1024 * 1024

const DOCUMENT_READ_TIMEOUT_MS = 15_000
const PDF_PAGE_LIMIT = 64
const encoder = new TextEncoder()
const decoder = new TextDecoder()

interface PdfTextPage {
  getTextContent(): Promise<{ items: readonly ({ str: string; hasEOL: boolean } | object)[] }>
  cleanup(): unknown
}

interface DocumentAttachmentReaders {
  pdf(bytes: Uint8Array<ArrayBuffer>, signal: AbortSignal): Promise<{
    document: Promise<{ numPages: number; getPage(page: number): Promise<PdfTextPage> }>
    dispose(): Promise<void>
  }>
  workbook(bytes: Uint8Array<ArrayBuffer>, format: 'xls' | 'xlsx', signal: AbortSignal): Promise<{
    sheets: readonly {
      name: string
      hide?: number | string
      celldata?: readonly { r: number; c: number; v?: { m?: unknown; v?: unknown } | null }[]
    }[]
    missingResults: number
  }>
}

type DocumentTextReader = (format: DocumentAttachmentFormat, data: Uint8Array<ArrayBuffer>, signal: AbortSignal) => Promise<string>
const documentRuntime = globalThis as typeof globalThis & { __MCU_DOCUMENT_ATTACHMENT_TEXT__?: DocumentTextReader }

export function documentAttachmentFormat(name: string | undefined): DocumentAttachmentFormat | undefined {
  const extension = name?.split('.').at(-1)?.toLowerCase()
  if (name?.includes('.') && (extension === 'pdf' || extension === 'xlsx' || extension === 'xls')) return extension
}

const failureMessages: Record<DocumentAttachmentFailure, string> = {
  DOCUMENT_TOO_LARGE: 'PDF 或 Excel 附件单个最多 16 MiB。',
  DOCUMENT_NO_TEXT: '文档中没有可读取的文字或单元格。扫描页或图纸可以截成图片后添加。',
  DOCUMENT_INVALID: '无法读取这份文档。请检查文件格式、内容或密码保护后重新添加。',
  DOCUMENT_TIMEOUT: '读取文档超时。请拆分文件后重新添加。',
  DOCUMENT_UNAVAILABLE: '文档解析暂不可用。请重新打开工作区后再添加。',
}

export function documentAttachmentFailureText(reason: string): string | undefined {
  return Object.hasOwn(failureMessages, reason) ? failureMessages[reason as DocumentAttachmentFailure] : undefined
}

export async function extractDocumentAttachment(
  format: DocumentAttachmentFormat, body: Blob, signal: AbortSignal,
): Promise<{ bytes: Uint8Array<ArrayBuffer> } | { reason: DocumentAttachmentFailure }> {
  if (body.size > DOCUMENT_ATTACHMENT_LIMIT) return { reason: 'DOCUMENT_TOO_LARGE' }
  if (body.size === 0) return { reason: 'DOCUMENT_INVALID' }
  const read = documentRuntime.__MCU_DOCUMENT_ATTACHMENT_TEXT__
  if (read === undefined) return { reason: 'DOCUMENT_UNAVAILABLE' }
  const deadline = AbortSignal.timeout(DOCUMENT_READ_TIMEOUT_MS)
  const reading = AbortSignal.any([signal, deadline])
  try {
    const input = new Uint8Array(await body.arrayBuffer())
    reading.throwIfAborted()
    const text = await read(format, input, reading)
    reading.throwIfAborted()
    return text.trim() === '' ? { reason: 'DOCUMENT_NO_TEXT' } : { bytes: encoder.encode(text) }
  } catch {
    signal.throwIfAborted()
    return { reason: deadline.aborted ? 'DOCUMENT_TIMEOUT' : 'DOCUMENT_INVALID' }
  }
}

/** Use the preview plugin's lifecycle-owned browser parsers. */
export function installDocumentAttachmentText(readers: DocumentAttachmentReaders): () => void {
  const read: DocumentTextReader = async (format, data, signal) => {
    const chunks = format === 'pdf'
      ? pdfChunks(await readers.pdf(data, signal), signal)
      : workbookChunks(await readers.workbook(data, format, signal), signal)
    const truncated = '\n[附件内容过长，后续内容已省略。]'
    const buffer = new Uint8Array(ATTACHMENT_LIMITS.textBytes - encoder.encode(truncated).length)
    let written = 0
    for await (const chunk of chunks) {
      signal.throwIfAborted()
      const text = chunk.replaceAll('\0', '�')
      const count = encoder.encodeInto(text, buffer.subarray(written))
      written += count.written
      if (count.read < text.length) return decoder.decode(buffer.subarray(0, written)) + truncated
    }
    return decoder.decode(buffer.subarray(0, written))
  }
  documentRuntime.__MCU_DOCUMENT_ATTACHMENT_TEXT__ = read
  return () => {
    if (documentRuntime.__MCU_DOCUMENT_ATTACHMENT_TEXT__ === read) delete documentRuntime.__MCU_DOCUMENT_ATTACHMENT_TEXT__
  }
}

async function* pdfChunks(
  session: Awaited<ReturnType<DocumentAttachmentReaders['pdf']>>, signal: AbortSignal,
): AsyncGenerator<string> {
  let hasText = false
  try {
    const document = await session.document
    for (let number = 1; number <= Math.min(document.numPages, PDF_PAGE_LIMIT); number++) {
      signal.throwIfAborted()
      const page = await document.getPage(number)
      let items
      try { items = (await page.getTextContent()).items }
      finally { page.cleanup() }
      const text = items.map(item => 'str' in item && typeof item.str === 'string'
        ? item.str + ('hasEOL' in item && item.hasEOL === true ? '\n' : ' ') : '').join('').trim()
      if (text === '') continue
      if (!hasText) yield '[PDF 可选文字。页面图形和接线未提取。]\n'
      hasText = true
      yield `\n第 ${number} 页\n${text}\n`
    }
    if (hasText && document.numPages > PDF_PAGE_LIMIT) yield `\n[仅提取前 ${PDF_PAGE_LIMIT} 页。]\n`
  } finally { await session.dispose() }
}

function* workbookChunks(
  workbook: Awaited<ReturnType<DocumentAttachmentReaders['workbook']>>, signal: AbortSignal,
): Generator<string> {
  let hasValues = false
  for (const sheet of workbook.sheets) {
    // SheetJS uses 1 for hidden and 2 for very hidden; both are not visible.
    if (sheet.hide === 1 || sheet.hide === '1' || sheet.hide === 2 || sheet.hide === '2') continue
    const cells = (sheet.celldata ?? []).flatMap(({ r, c, v }) => {
      const value = v?.m ?? v?.v
      return typeof value === 'number' || typeof value === 'boolean' || (typeof value === 'string' && value.trim() !== '')
        ? [{ r, c, value }] : []
    }).sort((left, right) => left.r - right.r || left.c - right.c)
    if (cells.length === 0) continue
    hasValues = true
    yield `\n工作表 ${JSON.stringify(sheet.name)}\n`
    let row = -1
    for (const { r, c, value } of cells) {
      signal.throwIfAborted()
      const prefix = r === row ? '\t' : `\n第 ${r + 1} 行\t`
      yield `${prefix}列${c + 1}=${JSON.stringify(value)}`
      row = r
    }
    yield '\n'
  }
  if (hasValues && workbook.missingResults > 0) yield '\n[部分公式缺少已保存的计算结果。]\n'
}
