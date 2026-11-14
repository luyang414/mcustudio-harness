import { build } from 'esbuild'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('../', import.meta.url))
const result = await build({
  absWorkingDir: root,
  entryPoints: ['apps/desktop/src/preload.cts'],
  outfile: 'apps/desktop/lib/preload.cjs',
  bundle: true,
  platform: 'node',
  format: 'cjs',
  target: 'chrome148',
  external: ['electron'],
  metafile: true,
})
// Any additional Node built-in would fail in an Electron sandbox. Reject it at build time.
for (const output of Object.values(result.metafile.outputs)) {
  for (const imported of output.imports) {
    if (imported.external && imported.path !== 'electron') throw new Error(`Forbidden sandbox preload import: ${imported.path}`)
  }
}
console.log(`Sandbox preload bundled: ${resolve(root, 'apps/desktop/lib/preload.cjs')}`)
