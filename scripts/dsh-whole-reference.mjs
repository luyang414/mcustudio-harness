import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, globSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { join, posix, relative, resolve, sep } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const commit = '9c2670d3bce5275e0d1610272958121af87787bb'
const repo = fileURLToPath(new URL('../', import.meta.url))
const upstream = resolve(process.env.DSH_SOURCE_ROOT ?? 'D:/WorkSpace/deepseek-harness')
const referenceRoot = join(repo, '.cache', 'dsh-reference')
const output = join(referenceRoot, commit)
const snapshot = join(output, 'source')
const manifestFile = join(output, 'manifest.json')
const verify = process.argv[2] === '--verify'
if (process.argv.length !== (verify ? 3 : 2)) throw new Error('Usage: node scripts/dsh-whole-reference.mjs [--verify]')

const git = (...args) => execFileSync('git', ['-C', upstream, ...args], { encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 })
const json = path => JSON.parse(readFileSync(path, 'utf8'))
const slash = path => path.split(sep).join('/')
const load = path => import(pathToFileURL(join(upstream, path)).href)
const head = git('rev-parse', 'HEAD').trim()
if (head !== commit || git('status', '--porcelain', '--untracked-files=no') !== '') {
  throw new Error(`DSH_SOURCE_ROOT must be clean and checked out at ${commit}`)
}

// The upstream build record rejects missing, stale, or partially rebuilt bundles.
const { readClientBuildRecord } = await load('scripts/client-build-environment.ts')
const build = readClientBuildRecord(upstream)
const builtCommit = build.environment.DSH_CLIENT_COMMIT_HASH ?? ''
if (!/^[a-f0-9]{7,40}$/.test(builtCommit) || !commit.startsWith(builtCommit)) {
  throw new Error('Built client commit differs from the source snapshot')
}
if (build.environment.DSH_CLIENT_GIT_DIRTY === 'true') throw new Error('Built client came from a dirty checkout')

const tree = new Map(git('ls-tree', '-rz', commit).split('\0').filter(Boolean).map(row => {
  const tab = row.indexOf('\t')
  const [mode, type, oid] = row.slice(0, tab).split(' ')
  return [row.slice(tab + 1), { mode, type, oid }]
}))
const packages = new Map([...tree.keys()]
  .filter(path => /^(?:packages\/[^/]+\/[^/]+|vendor\/[^/]+)\/package\.json$/.test(path))
  .map(path => {
    const pkg = json(join(upstream, path))
    return [pkg.name, { dir: posix.dirname(path), pkg }]
  }))
function entryPath({ dir, pkg }, key) {
  const entry = pkg.exports?.[key]
  const path = typeof entry === 'string' ? entry : entry?.default
  if (typeof path !== 'string' || !path.startsWith('./')) throw new Error(`Missing ${key} export: ${pkg.name}`)
  return posix.join(dir, path)
}
const { PROFILE_TEMPLATES } = await load(entryPath(packages.get('@deepseek-ai/dsh-official-bundles'), '.'))
const { bundlePatchPaths, composeEntries, loadOverlayPatches } = await load(entryPath(packages.get('@deepseek-ai/dsh-app-boot'), '.'))
const { orderByModuleGraph } = await load(entryPath(packages.get('@deepseek-ai/dsh-client-modules'), '.'))

const layers = PROFILE_TEMPLATES.web.bundles.map(id => {
  const { dir, pkg } = packages.get(id)
  return { id, dir, patches: bundlePatchPaths(join(upstream, dir), pkg.dsh.bundle).map(path => slash(relative(upstream, path))) }
})
const browser = new Map([...packages].filter(([, row]) => row.pkg.dsh?.client?.platform === 'web'))
const plugins = new Map()
for (const entry of composeEntries(layers.map(({ patches }) =>
  patches.flatMap(path => loadOverlayPatches('DSH whole reference', join(upstream, path)))))) {
  if (entry.disabled === true || !browser.has(entry.name)) continue
  const row = browser.get(entry.name)
  const { inject, external, immediately } = row.pkg.dsh.client
  plugins.set(entry.name, {
    id: entry.name, package: row.dir, bundle: entryPath(row, './client'),
    ...(inject === undefined ? {} : { inject }),
    ...(external === undefined ? {} : { external }),
    ...(immediately === true ? { immediately } : {}),
  })
}
const modules = orderByModuleGraph([...plugins.values()]).map(({ id }) => plugins.get(id))
if (modules.length === 0) throw new Error('The composed Web profile has no browser modules')

const roots = new Set([
  'LICENSE', 'THIRD_PARTY_NOTICES.md', 'package.json', 'pnpm-lock.yaml', 'pnpm-workspace.yaml', 'patches',
  'tsconfig.base.json', 'tsconfig.base.client.json', 'tsconfig.client.json', 'tsdown.config.ts',
  'apps/web', 'apps/desktop/renderer', 'apps/desktop/src/client', 'apps/desktop/src/main.ts',
  'apps/desktop/src/project-manager.ts', 'apps/desktop/src/preload-app.ts', 'apps/desktop/src/web-document.ts',
  'apps/desktop/src/windows-layout.ts', 'apps/desktop/src/keyboard.ts', 'apps/desktop/src/keybindings.ts',
  'apps/desktop/src/directory-picker.ts', 'apps/desktop/src/single-instance.ts', 'apps/desktop/src/quit-confirmation.ts',
  'packages/client', 'packages/util/official-bundles', 'packages/test-support/remote-mock',
  'packages/test-support/client-runtime', 'vendor/README.md',
  'packages/boot/app-boot/src/profile.ts', 'packages/boot/app-boot/src/index.ts',
  'scripts/client-build-environment.ts', 'scripts/types', 'vitest.web.config.ts', 'vitest.shared.ts',
  ...layers.flatMap(({ dir, patches }) => [`${dir}/package.json`, ...patches]),
  ...[...browser.values()].map(({ dir }) => dir).filter(dir => !dir.startsWith('packages/client/')),
])

// Capture the real shared runtime inputs from compiled browser source maps.
// A dual-face package is retained for reference; this never selects its Node entry for the product.
const shared = new Set()
function captureSources(mapPath, browserBase = posix.dirname(mapPath)) {
  const { sources } = json(join(upstream, mapPath))
  for (const path of sources) {
    for (const base of new Set([browserBase, posix.dirname(mapPath)])) {
      const source = posix.normalize(posix.join(base, path))
      const owner = /^(packages\/[^/]+\/[^/]+|vendor\/[^/]+)\//.exec(source)?.[1]
      if (!owner || !tree.has(`${owner}/package.json`)) continue
      // The Web shell's Vite map points at prebundled lib/ JS for Cordis and the loader.
      if (!tree.has(source) && !source.startsWith(`${owner}/lib/`)) continue
      if (!owner.startsWith('packages/client/') && !roots.has(owner)) shared.add(owner)
      break
    }
  }
}
for (const { package: dir, bundle } of modules) {
  if (!existsSync(join(upstream, `${bundle}.map`))) throw new Error(`Missing browser map for ${bundle}`)
  for (const map of globSync(`${dir}/lib/client{,.*}.js.map`, { cwd: upstream }).map(slash)) {
    if (/\/client\.node(?:\.|$)/.test(map)) continue
    captureSources(map, 'plugins/scope/name')
  }
}
for (const map of globSync('apps/web/dist/assets/**/*.js.map', { cwd: upstream }).map(slash)) {
  captureSources(map)
}
for (const path of shared) roots.add(path)
const sourceRoots = [...roots].sort()
const files = [...tree].filter(([path]) => sourceRoots.some(root => path === root || path.startsWith(`${root}/`)))
for (const root of sourceRoots) {
  if (!files.some(([path]) => path === root || path.startsWith(`${root}/`))) throw new Error(`Source root not in the pinned commit: ${root}`)
}
for (const [path, { mode, type }] of files) {
  if (type !== 'blob' || !['100644', '100755'].includes(mode)) throw new Error(`Unsupported source entry: ${path}`)
}

if (!verify) {
  if (existsSync(output)) throw new Error(`Snapshot already exists: ${output}. Use --verify to check it.`)
  mkdirSync(referenceRoot, { recursive: true })
  mkdirSync(output)
  mkdirSync(snapshot)
  const archive = join(output, 'source.tar')
  execFileSync('git', ['-C', upstream, 'archive', '--format=tar', '-o', archive, commit, '--', ...sourceRoots])
  execFileSync('tar', ['-xf', archive, '-C', snapshot])
}

const inventory = files.map(([path, { oid }]) => {
  const bytes = readFileSync(join(snapshot, path))
  const blob = createHash('sha1').update(`blob ${bytes.length}\0`).update(bytes).digest('hex')
  if (blob !== oid) throw new Error(`Snapshot bytes differ from Git: ${path}`)
  return { path, sha256: createHash('sha256').update(bytes).digest('hex') }
})
const paths = new Set(inventory.map(({ path }) => path))
for (const path of readdirSync(snapshot, { recursive: true, withFileTypes: true })) {
  if (path.isDirectory()) continue
  const name = slash(relative(snapshot, join(path.parentPath, path.name)))
  if (!path.isFile() || !paths.has(name)) throw new Error(`Unexpected snapshot entry: ${name}`)
}
const content = `${JSON.stringify({ commit, entry: 'apps/web/index.html', layers, modules, sourceRoots, files: inventory }, null, 2)}\n`
if (verify) {
  if (readFileSync(manifestFile, 'utf8') !== content) throw new Error('Snapshot manifest differs from the pinned composition')
} else {
  writeFileSync(manifestFile, content)
}
console.log(`DSH reference ${verify ? 'verified' : 'exported'}: ${inventory.length} files, ${modules.length} boot modules → ${output}`)
