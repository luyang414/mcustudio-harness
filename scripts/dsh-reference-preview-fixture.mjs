// Bundled into the local reference page. All replies stay in browser memory.
import { capturedSettings, createAssembledRemote } from 'dsh-fixture'
import Schema from 'dsh-fixture-schema'
import { WELCOME_NOTICE_SETTINGS_NAMESPACE, WELCOME_NOTICE_ACK_FIELD, WELCOME_NOTICE_VERSION } from 'dsh-welcome-settings'
import { ok } from '@deepseek-ai/dsh-remote-mock'

const { mock, fileUpload } = createAssembledRemote({ developerTools: false })
const shell = {
  ns: 'pwsh-sandbox',
  schema: Schema.object({ timeoutMs: Schema.number(), maxOutputBytes: Schema.number() }).toJSON(),
  value: { timeoutMs: 30000, maxOutputBytes: 64000 },
  applies: 'live', secrets: [], revision: 0,
}
const welcome = {
  ns: WELCOME_NOTICE_SETTINGS_NAMESPACE,
  schema: Schema.object({ [WELCOME_NOTICE_ACK_FIELD]: Schema.string() }).toJSON(),
  value: { [WELCOME_NOTICE_ACK_FIELD]: WELCOME_NOTICE_VERSION },
  applies: 'live', secrets: [], revision: 0,
}
mock.unary('settings/describe', () => ok({
  writable: false, hasDocument: true, namespaces: [...capturedSettings.namespaces, shell, welcome],
}))

const absent = path => ({ ok: false, error: { code: 'workspace-file/not-found', message: 'File is not in the preview fixture', details: { path } } })
const disabled = { ok: false, error: { code: 'gateway/internal', message: 'This action requires the desktop Host', details: {} } }
const root = '/tmp/fixture'
const name = 'README.md'
const file = `${root}/${name}`
const isFile = path => path === name || path === file
const pdfName = 'Fixture.pdf'
const pdfFile = `${root}/${pdfName}`
const isPdf = path => path === pdfName || path === pdfFile
const text = 'Local preview fixture.'
const metadata = { absolutePath: file, version: 'fixture-1', bytes: text.length }

function createPdfFixture() {
  const drawing = '0 g\n12 12 96 56 re f\n'
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 120 80] /Resources << >> /Contents 4 0 R >>',
    `<< /Length ${drawing.length} >>\nstream\n${drawing}endstream`,
  ]
  let pdf = '%PDF-1.4\n'
  const offsets = objects.map((object, index) => {
    const offset = pdf.length
    pdf += `${index + 1} 0 obj\n${object}\nendobj\n`
    return `${String(offset).padStart(10, '0')} 00000 n \n`
  })
  const xref = `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.join('')}trailer\n<< /Size 5 /Root 1 0 R >>\nstartxref\n${pdf.length}\n%%EOF\n`
  return new TextEncoder().encode(pdf + xref)
}
const pdfData = createPdfFixture()
const pdfMetadata = { absolutePath: pdfFile, version: 'fixture-pdf-1', bytes: pdfData.length }
mock.unary('settings/openSettingsDocument', () => disabled)
mock.unary('session/openWorkspacePath', () => disabled)
mock.unary('session/canOpenWorkspacePath', () => ok(false))
mock.unary('workspaceFiles/list', ({ path }) => path === root || path === ''
  ? ok({ path: '', entries: [{ name, type: 'file', size: text.length }, { name: pdfName, type: 'file', size: pdfData.length }], truncated: false })
  : absent(path))
mock.unary('workspaceFiles/stat', ({ path }) => isFile(path) ? ok(metadata) : isPdf(path) ? ok(pdfMetadata) : absent(path))
mock.unary('workspaceFiles/readBytes', ({ path, options }) => {
  if (!isPdf(path)) return absent(path)
  const offset = options?.range?.offset ?? 0
  const data = pdfData.slice(offset, options?.range?.length === undefined ? undefined : offset + options.range.length)
  return ok({ ...pdfMetadata, offset, data, eof: offset + data.length >= pdfData.length })
})
mock.unary('workspaceFiles/read', ({ path, range }) => {
  if (!isFile(path)) return absent(path)
  const offset = range?.offset ?? 1
  return ok({ ...metadata, offset, text: offset === 1 ? text : '', lines: offset === 1 ? 1 : 0, eof: true })
})
mock.stream('workspaceFiles/changes', (_args, stream) => stream.push({ kind: 'ready' }))

window.__DSH_MODELS_ONBOARDING__ = { credentialOnboarding: false }
window.__DSH_TRANSPORT__ = { rpc: mock.rpc }
window.__DSH_FILE_UPLOAD__ = { fetch: fileUpload }
window.__DSH_NATIVE_OPEN__ = {
  icon: () => '',
  fetch: async input => String(input) === 'open-in-app/apps'
    ? Response.json({ apps: [] }) : new Response(null, { status: 403 }),
}
