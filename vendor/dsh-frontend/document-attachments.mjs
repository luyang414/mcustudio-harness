import { resolve } from 'node:path'
import { replaceOnce } from '../../scripts/dsh-reference-preview.mjs'

const input = resolve(import.meta.dirname, '../../apps/desktop/renderer/src/adapters/desktop-client/document-attachments.ts').replaceAll('\\', '/')
const preview = 'packages/client/ui-sidebar-documentpreview/src/client/index.ts'
const composer = 'packages/client/ui-attachment/src/client/ComposerAttachments.tsx'
const card = 'packages/client/ui-attachment/src/FileCard.tsx'
const copy = 'packages/client/ui-conversation/src/client/image-labels.ts'

export const documentAttachmentsOverlay = {
  input,
  targets: [preview, composer, card, copy],

  apply(file, source) {
    if (file === preview) return `import { installDocumentAttachmentText } from ${JSON.stringify(input)}
${replaceOnce(source, '  registerExcel(ctx, config.excel)', `  registerExcel(ctx, config.excel)
  ctx.effect(() => installDocumentAttachmentText({
    pdf: async (bytes, signal) => {
      const { openPdf } = await import('./pdf/runtime.ts')
      return openPdf(bytes, signal, () => {})
    },
    workbook: async (bytes, format, signal) => {
      const { parseExcel } = await import('./excel/parse.ts')
      return parseExcel(bytes, format, config.excel, signal)
    },
  }), 'local document attachments')`)}`
    if (file === composer) {
      let text = replaceOnce(source, '                const upload = uploads[attachment.id]\n                return (', `                const upload = uploads[attachment.id]
                const labels = fileCardLabels(t, attachment.file.name)
                const refusal = upload?.status === 'error' && upload.reason !== undefined
                  ? documentAttachmentFailureText(upload.reason) : undefined
                return (`)
      text = replaceOnce(text, '                    labels={fileCardLabels(t, attachment.file.name)}', '                    labels={refusal === undefined ? labels : { ...labels, failed: refusal }}')
      text = replaceOnce(text, '                    onRetry={() => { onRetryFile(attachment.id) }}', '                    {...refusal === undefined ? { onRetry: () => { onRetryFile(attachment.id) } } : {}}')
      return `import { documentAttachmentFailureText } from ${JSON.stringify(input)}\n${text}`
    }
    if (file === card) {
      let text = replaceOnce(source, '  onRetry: () => void', '  onRetry?: () => void')
      text = replaceOnce(text, "  const retryable = state === 'error'", "  const failed = state === 'error'\n  const retryable = failed && onRetry !== undefined")
      text = replaceOnce(text, '${retryable ? ` ${css.failed}`', '${failed ? ` ${css.failed}`')
      text = replaceOnce(text, 'className={retryable ? `${css.remove}', 'className={failed ? `${css.remove}')
      return replaceOnce(text, '<span className={css.body} aria-label={labels.label}>\n            <span className={css.name}>{name}</span>\n            <span className={css.meta}>{meta}</span>',
        '<span className={css.body} aria-label={failed ? `${name}：${meta}` : labels.label}>\n            <span className={css.name}>{name}</span>\n            <span className={failed ? `${css.meta} ${css.metaFailed}` : css.meta} title={failed ? meta : undefined}>{meta}</span>')
    }
    if (file === copy) return `import { documentAttachmentFailureText } from ${JSON.stringify(input)}
${replaceOnce(source, '  switch (reason) {', `  const documentFailure = documentAttachmentFailureText(reason)
  if (documentFailure !== undefined) return documentFailure
  switch (reason) {`)}`
    throw new Error(`Unknown DSH document attachment input: ${file}`)
  },
}
