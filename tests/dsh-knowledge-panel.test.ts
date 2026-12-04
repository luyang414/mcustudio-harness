import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { build } from 'esbuild'
import { expect, it } from 'vitest'

type Chunk = { type: 'chunk'; fileName: string; code: string; modules: Record<string, unknown> }
const vendor = resolve('vendor/dsh-frontend')
const { knowledgePanelOverlay: overlay } = await import(pathToFileURL(resolve(vendor, 'knowledge-panel.mjs')).href) as {
  knowledgePanelOverlay: { target: string; input: string; apply(source: string): string; assertEmitted(chunks: Chunk[]): void }
}

it('rejects a changed upstream anchor before bundling the overlay', () => {
  const upstream = readFileSync(resolve(vendor, 'source', overlay.target), 'utf8')
  expect(overlay.apply(upstream)).toContain('registerKnowledgePanel(ctx, {')
  expect(() => overlay.apply(upstream.replace('  const viewTabs =', '  const conversationTabs =')))
    .toThrow('DSH preview overlay no longer matches:   const viewTabs =')
})

async function bundleFixture(source: string): Promise<Chunk[]> {
  const input = overlay.input.replaceAll('\\', '/')
  const result = await build({
    stdin: { contents: source, loader: 'ts' }, bundle: true, format: 'cjs', write: false, metafile: true,
    plugins: [{
      name: 'knowledge-panel-fixture',
      setup(builder) {
        builder.onResolve({ filter: /register-knowledge-panel\.tsx$/ }, () => ({ path: input, namespace: 'fixture' }))
        builder.onLoad({ filter: /.*/, namespace: 'fixture' }, () => ({
          contents: 'export function registerKnowledgePanel(ctx) { ctx.register() }',
        }))
      },
    }],
  })
  const inputs = Object.entries(Object.values(result.metafile.outputs)[0]!.inputs)
    .filter(([, { bytesInOutput }]) => bytesInOutput > 0)
    .map(([id]) => [id.replace(/^fixture:/, ''), {}])
  return [{ type: 'chunk', fileName: 'client.js', code: result.outputFiles[0]!.text, modules: Object.fromEntries(inputs) }]
}

const entry = `export function apply(ctx) {
  const viewTabs = []
  return viewTabs
}`

it('requires the registration module and exactly one call in emitted code', async () => {
  const patched = overlay.apply(entry)
  const [correct, skipped, duplicate] = await Promise.all([
    bundleFixture(patched),
    bundleFixture(entry),
    bundleFixture(patched.replace('    registerKnowledgePanel(ctx, {', '    registerKnowledgePanel(ctx)\n    registerKnowledgePanel(ctx, {')),
  ])
  expect(() => overlay.assertEmitted(correct)).not.toThrow()
  expect(() => overlay.assertEmitted(skipped)).toThrow('registration module missing')
  expect(() => overlay.assertEmitted(duplicate)).toThrow('expected one registration call')
})

it.each([
  ['missing condition', ''],
  ['wrong condition', 'if (knowledgePanelHost) '],
  ['else branch', 'if (knowledgePanelHost?.studioDesktop) {} else '],
])('rejects a knowledge panel registration with %s', async (_label, guard) => {
  const patched = overlay.apply(entry).replace('if (knowledgePanelHost?.studioDesktop) ', guard)
  const files = await bundleFixture(patched)
  expect(() => overlay.assertEmitted(files)).toThrow('registration must be guarded by studioDesktop')
})
