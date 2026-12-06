import { expect, it, vi } from 'vitest'
import { ATTACHMENT_LIMITS } from '@mcustudio/desktop-protocol'
import { extractDocumentAttachment, installDocumentAttachmentText } from '../src/adapters/desktop-client/document-attachments'

it('preserves visible workbook coordinates and trims complete UTF-8 characters within the Host budget', async () => {
  const dispose = installDocumentAttachmentText({
    pdf: async () => { throw new Error('unexpected PDF read') },
    workbook: async () => ({
      missingResults: 0,
      sheets: [
        { name: 'Hidden', hide: 1, celldata: [{ r: 0, c: 0, v: { v: 'do not send' } }] },
        { name: 'VeryHidden', hide: 2, celldata: [{ r: 0, c: 0, v: { v: 'do not send either' } }] },
        { name: 'BOM', hide: 0, celldata: [
          { r: 2, c: 1, v: { v: 'U18' } },
          { r: 2, c: 3, v: { v: '器件'.repeat(ATTACHMENT_LIMITS.textBytes) } },
        ] },
      ],
    }),
  })
  try {
    const output = await extractDocumentAttachment('xlsx', new Blob(['workbook']), new AbortController().signal)
    expect(output).toHaveProperty('bytes')
    if (!('bytes' in output)) return
    const text = new TextDecoder('utf-8', { fatal: true }).decode(output.bytes)
    expect(text).toContain('工作表 "BOM"')
    expect(text).toContain('第 3 行\t列2="U18"\t列4=')
    expect(text).not.toContain('do not send')
    expect(text).not.toContain('do not send either')
    expect(text).toContain('后续内容已省略')
    expect(output.bytes.byteLength).toBeLessThanOrEqual(ATTACHMENT_LIMITS.textBytes)
  } finally { dispose() }
})

it('rejects an image-only PDF and releases the preview parser', async () => {
  const cleanup = vi.fn()
  const dispose = vi.fn(async () => {})
  const uninstall = installDocumentAttachmentText({
    pdf: async () => ({
      document: Promise.resolve({ numPages: 1, getPage: async () => ({ cleanup, getTextContent: async () => ({ items: [] }) }) }),
      dispose,
    }),
    workbook: async () => { throw new Error('unexpected workbook read') },
  })
  try {
    await expect(extractDocumentAttachment('pdf', new Blob(['PDF']), new AbortController().signal))
      .resolves.toEqual({ reason: 'DOCUMENT_NO_TEXT' })
    expect(cleanup).toHaveBeenCalledOnce()
    expect(dispose).toHaveBeenCalledOnce()
  } finally { uninstall() }
})
