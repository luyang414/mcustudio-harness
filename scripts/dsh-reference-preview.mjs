import { execFileSync, spawnSync } from 'node:child_process'
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { readFile, realpath } from 'node:fs/promises'
import { createServer } from 'node:http'
import { createRequire } from 'node:module'
import { extname, join, relative, resolve, isAbsolute } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { build } from 'esbuild'

const repo = fileURLToPath(new URL('../', import.meta.url))
const scope = '@deepseek-ai/dsh-client-'
const shellId = `${scope}ui-settings-shell`
const pluginManager = `${scope}ui-plugin-manager`
const remove = [pluginManager, `${scope}ui-cordis`, `${scope}hmr`, '@deepseek-ai/dsh-cordis-client-runner', '@deepseek-ai/dsh-api-job-controller']
const rev = 'local-preview'
const bootstrapId = `${scope}modules`
const shortcutsId = `${scope}shortcuts`
const layoutId = `${scope}ui-layout`
const brandId = '@mcustudio/reference-brand'
const brandName = 'McuStudio Harness'
const brandPath = '/_preview/mark.svg'
const brandSvg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><rect width="32" height="32" rx="8" fill="#355caa"/><text x="16" y="21" text-anchor="middle" font-family="sans-serif" font-size="14" font-weight="700" fill="white">AD</text></svg>'
const combo = ids => `/plugins/??${ids.map(id => `${id}/client.js`).join(',')}&rev=${rev}`
const json = path => JSON.parse(readFileSync(path, 'utf8'))

export function replaceOnce(source, from, to) {
  const index = source.indexOf(from)
  if (index < 0 || source.indexOf(from, index + from.length) >= 0) throw new Error(`DSH preview overlay no longer matches: ${from}`)
  return source.slice(0, index) + to + source.slice(index + from.length)
}

function brandBundle(localHost) {
  return `window.__ModuleLoader__.load({ id: ${JSON.stringify(brandId)}, factory: require => {
    const { jsx } = require('react/jsx-runtime');
    const Mark = ({ size, className }) => jsx('img', { src: ${JSON.stringify(brandPath)}, alt: '', width: size, height: size, className });
    const Name = () => jsx('span', { children: ${JSON.stringify(brandName)} });
    return { inject: ['slots'${localHost ? ", 'sessions', 'conversation'" : ''}], apply(ctx) {
      for (const [name, component] of [
        ['sidebar.brand.mark', Mark], ['sidebar.brand.name', Name], ['conversation.hero.brand.mark', Mark],
      ]) ctx.slots.inject(name, () => ctx.slots.register({ name }, component));
      ${localHost ? quoteSelectionSlot() : ''}
    } };
  } });`
}

function quoteSelectionSlot() {
  return `
    const { useEffect, useRef, useState } = require('react');
    const { Button } = require('@deepseek-ai/dsh-client-ui-primitives');
    const QuoteSelection = ({ insert }) => {
      const seat = useRef(null);
      const [selection, setSelection] = useState('');
      const read = () => {
        const body = seat.current?.closest('[data-document-preview]')?.querySelector('[data-textpreview-body]');
        const range = document.getSelection();
        if (!body || !range || range.isCollapsed || !body.contains(range.anchorNode) || !body.contains(range.focusNode)) return '';
        const text = range.toString();
        return text.length <= 4000 && text.trim() !== '' ? text : '';
      };
      useEffect(() => {
        const update = () => setSelection(read());
        document.addEventListener('selectionchange', update);
        return () => document.removeEventListener('selectionchange', update);
      }, []);
      const label = /^zh/i.test(document.documentElement.lang || navigator.language) ? '引用选中内容' : 'Quote selection';
      return jsx('span', { ref: seat, children: jsx(Button, {
        size: 'sm', variant: 'ghost', disabled: selection === '', title: label, 'aria-label': label,
        style: { flexShrink: 0, whiteSpace: 'nowrap' },
        onPointerDown: event => event.preventDefault(),
        onClick: () => { const text = read(); if (text && insert(text)) document.getSelection()?.removeAllRanges(); },
        children: label,
      }) });
    };
    const name = 'sidebar.right.tab.document.actions';
    ctx.slots.inject(name, () => ctx.slots.register({
      name, id: 'local-quote-selection', inject: sessionId => ({ insert: text => {
        const binding = ctx.sessions.binding(sessionId);
        return binding ? ctx.conversation.input.for(binding.ctx).actions.insertQuote(text) : false;
      } }),
    }, QuoteSelection));
  `
}

export function shellRegistration(registration) {
  registration = replaceOnce(registration, "import type {} from '@deepseek-ai/dsh-client-ui-plugin-manager/client'", "import { jsx } from 'react/jsx-runtime'")
  registration = replaceOnce(registration, "ctx.slots.inject('plugins.item'", "ctx.slots.inject('settings.section'")
  registration = replaceOnce(registration, "name: 'plugins.item'", "name: 'settings.section'")
  return replaceOnce(registration, '}, ShellCard)))', "}, props => jsx(ShellCard, { ...props, view: 'page' }))))")
}

async function shellBundle(source) {
  const dir = join(source, 'packages/client/ui-settings-shell/src/client')
  const registration = shellRegistration(readFileSync(join(dir, 'index.ts'), 'utf8'))
  const output = await build({
    stdin: { contents: registration, loader: 'ts', resolveDir: dir, sourcefile: 'shell-settings-section.ts' },
    bundle: true, write: false, format: 'cjs', platform: 'browser', target: 'chrome120', jsx: 'automatic',
    external: ['react/jsx-runtime', '@deepseek-ai/dsh-client-ui-primitives'],
  })
  return `window.__ModuleLoader__.load({ id: ${JSON.stringify(shellId)}, factory: require => {\nconst module = { exports: {} };\n${output.outputFiles[0].text}\nreturn module.exports;\n} });`
}

export async function fixtureBundle(source, upstream, aliases) {
  const fixturePath = join(source, 'apps/web/tests/fixtures/assembled-remote.fixture.json')
  let fixture = readFileSync(join(source, 'apps/web/tests/assembled-remote.ts'), 'utf8')
  for (const line of [
    "import { Buffer } from 'node:buffer'", "import { readFileSync } from 'node:fs'",
    "import { randomUUID } from 'node:crypto'", "import { join } from 'node:path'",
  ]) fixture = replaceOnce(fixture, line, '')
  fixture = replaceOnce(fixture, "const fixtureSource = readFileSync(\n  join(process.cwd(), 'apps/web/tests/fixtures/assembled-remote.fixture.json'),\n  'utf8',\n)",
    `const fixtureSource = ${JSON.stringify(readFileSync(fixturePath, 'utf8'))}\nconst randomUUID = () => crypto.randomUUID()\nexport const capturedSettings = JSON.parse(fixtureSource).settingsDescribe.value`)
  fixture = replaceOnce(fixture, "Buffer.from(bytes).toString('base64')", "btoa(Array.from(bytes, byte => String.fromCharCode(byte)).join(''))")
  const output = await build({
    entryPoints: [join(repo, 'scripts/dsh-reference-preview-fixture.mjs')],
    bundle: true, write: false, platform: 'browser', format: 'iife', target: 'chrome120',
    alias: {
      'dsh-welcome-settings': join(source, 'packages/client/ui-settings-models/src/onboarding-copy.ts'),
      ...(aliases ? { ...aliases, 'dsh-fixture-schema': join(source, 'vendor/schemastery/src/index.ts') } : {
        'dsh-fixture-schema': join(upstream, 'vendor/schemastery/lib/index.mjs'),
        '@deepseek-ai/dsh-remote-mock': join(upstream, 'packages/test-support/remote-mock/src/index.ts'),
        '@deepseek-ai/dsh-client-test-runtime/src/assembly/remote-default-responses.ts': join(source, 'packages/test-support/client-runtime/src/assembly/remote-default-responses.ts'),
      }),
    },
    plugins: [{
      name: 'dsh-fixture-source',
      setup(plugin) {
        plugin.onResolve({ filter: /^dsh-fixture$/ }, () => ({ path: 'dsh-fixture', namespace: 'dsh-fixture' }))
        plugin.onLoad({ filter: /.*/, namespace: 'dsh-fixture' }, () => ({ contents: fixture, loader: 'ts', resolveDir: source }))
      },
    }],
  })
  return output.outputFiles[0].text
}

export function selectModules(manifest, { upstreamReference = false } = {}) {
  const first = Object.values(json(new URL('./dsh-reference-first-cut.json', import.meta.url))).flat().map(name => `${scope}${name}`)
  const excluded = [...first, ...remove]
  // RC5's upstream notifications module injects the excluded account settings service.
  if (upstreamReference) excluded.push(`${scope}ui-account-notifications`)
  const cut = new Set(excluded)
  const keep = manifest.modules.filter(row => !cut.has(row.id)).map(row => row.id === shellId || row.id === `${scope}ui-entry-customization`
    ? { ...row, inject: row.inject.filter(id => id !== pluginManager), ...(row.external === undefined ? {} : { external: row.external.filter(id => id.replace(/\/client$/, '') !== pluginManager) }) } : row)
  if (cut.size !== excluded.length || keep.length + cut.size !== manifest.modules.length) throw new Error('Invalid preview cut roster')
  if (!keep.some(row => row.id === shellId) || !keep.some(row => row.id === bootstrapId)) throw new Error('Missing shell or bootstrap module')
  for (const { id, inject = [], external = [] } of keep) {
    const blocked = [...inject, ...external].filter(dep => cut.has(dep.replace(/\/client$/, '')))
    if (blocked.length) throw new Error(`${id} still requires ${blocked.join(', ')}`)
  }
  return keep
}

const mime = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.json': 'application/json', '.svg': 'image/svg+xml',
  '.png': 'image/png', '.webp': 'image/webp', '.woff2': 'font/woff2', '.wasm': 'application/wasm',
}
const csp = "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; connect-src 'none'; worker-src 'self' blob:; object-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'"

export function removeUpstreamIcons(index, prefix) {
  for (const line of [
    `<link rel="manifest" href="${prefix}manifest.webmanifest" />`, `<link rel="apple-touch-icon" href="${prefix}apple-touch-icon.png" />`,
    '<meta name="mobile-web-app-capable" content="yes" />', '<meta name="apple-mobile-web-app-title" content="DSH" />',
    `<link rel="icon" type="image/svg+xml" href="${prefix}favicon-dark.svg" media="(prefers-color-scheme: dark)" />`,
    `<link rel="icon" type="image/svg+xml" href="${prefix}favicon.svg" media="(prefers-color-scheme: light)" />`,
  ]) index = replaceOnce(index, `    ${line}\n`, '')
  return index
}

async function asset(root, segments) {
  if (segments.length === 0 || segments.some(segment => !/^[A-Za-z0-9_@.-]+$/.test(segment) || segment === '.' || segment === '..')) return
  try {
    const actual = await realpath(join(root, ...segments))
    const rel = relative(await realpath(root), actual)
    if (!rel || isAbsolute(rel) || rel === '..' || rel.startsWith('../') || rel.startsWith('..\\')) return
    return await readFile(actual)
  } catch (error) {
    if (['ENOENT', 'ENOTDIR', 'EISDIR'].includes(error.code)) return
    throw error
  }
}

export async function prepareReferenceAssets(upstream, { useDomShortcuts = false } = {}) {
  if (!upstream) throw new Error('Set DSH_SOURCE_ROOT to the isolated built DSH checkout')
  upstream = resolve(upstream)
  const env = { ...process.env, DSH_SOURCE_ROOT: upstream }
  if (process.versions.electron) env.ELECTRON_RUN_AS_NODE = '1'
  execFileSync(process.execPath, ['scripts/dsh-whole-reference.mjs', '--verify'], {
    cwd: repo, env, stdio: 'inherit',
  })
  const commit = execFileSync('git', ['-C', upstream, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim()
  const reference = join(repo, '.cache', 'dsh-reference', commit)
  const modules = selectModules(json(join(reference, 'manifest.json')), { upstreamReference: true })
  const source = join(reference, 'source')
  const dist = join(upstream, 'apps/web/dist')
  const { bootInjections } = await import(pathToFileURL(join(upstream, 'packages/client/modules/lib/index.js')).href)
  const [shell, fixture] = await Promise.all([shellBundle(source), fixtureBundle(source, upstream)])
  const bundles = new Map(modules.map(({ id, bundle }) => [id, id === shellId ? shell : readFileSync(join(upstream, bundle), 'utf8')]))
  bundles.set(layoutId, replaceOnce(bundles.get(layoutId), '{}.DSH_CLIENT_TITLE??t(`brand.localBuild`)', JSON.stringify(brandName)))
  if (useDomShortcuts) {
    // Keep the desktop layout marker and use the existing Web shortcut registry until the native bridge is ported.
    bundles.set(shortcutsId, replaceOnce(bundles.get(shortcutsId),
      'runtime:desktop===void 0?`web`:`desktop`,', 'runtime:"web",'))
  }
  const roots = new Map(modules.map(({ id, package: pkg }) => [id, join(upstream, pkg, 'lib')]))
  return assembleAssets({ dist, modules, bootInjections, fixture, bundles, roots, upstreamBuild: true })
}

export async function prepareLocalReferenceAssets({ localHost = false } = {}) {
  const root = join(repo, 'dist/dsh')
  const manifest = json(join(repo, 'vendor/dsh-frontend/manifest.json'))
  const { commit, modules: built } = json(join(root, 'build.json'))
  const modules = selectModules(manifest)
  if (commit !== manifest.commit || modules.length !== Object.keys(built).length || modules.some(({ id }) => {
    const row = built[id]
    return !/^client(?:\.browser)?\.js$/.test(row?.entry ?? '') || !Array.isArray(row.shared)
      || row.shared.some(name => !/^client\.[\w.-]+\.js$/.test(name))
  })) {
    throw new Error('Local DSH build does not match the selected boot graph; run pnpm desktop:dsh:build')
  }
  const { bootInjections } = await import('../vendor/dsh-frontend/boot-injections.mjs')
  const roots = new Map(modules.map(({ id, package: pkg }) => [id, join(root, pkg, 'lib')]))
  const bundles = new Map(modules.map(({ id }) => [id, readFileSync(join(roots.get(id), built[id].entry), 'utf8')]))
  const shared = modules.flatMap(({ id }) => built[id].shared.map(name => readFileSync(join(roots.get(id), name), 'utf8')))
  const transport = readFileSync(join(root, localHost ? 'host-transport.js' : 'fixture.js'), 'utf8')
  return assembleAssets({ dist: join(root, 'apps/web/dist'), modules, bootInjections, fixture: transport, bundles, roots, shared, localHost })
}

function assembleAssets({ dist, modules, bootInjections, fixture, bundles, roots, shared = [], upstreamBuild = false, localHost = false }) {
  const entries = modules.map(({ package: _package, bundle: _bundle, ...row }) => ({ ...row, url: combo([row.id]), rev }))
  entries.push({ id: brandId, inject: [`${scope}ui-sidebar`, `${scope}ui-conversation`,
    ...localHost ? [`${scope}ui-sidebar-documentpreview`] : []], url: combo([brandId]), rev })
  const batches = ['bootstrap', 'application'].map(phase => {
    const ids = entries.filter(row => (row.id === bootstrapId) === (phase === 'bootstrap')).map(row => row.id)
    return { phase, url: combo(ids), rev, entries: ids }
  })
  const graph = { rev, entries, batches }
  bundles.set(brandId, brandBundle(localHost))
  const transportPath = localHost ? '/_desktop/transport.js' : '/_preview/fixture.js'
  const scripts = new Map([[transportPath, fixture]])
  for (const { id, url } of entries) scripts.set(url, bundles.get(id))
  for (const batch of batches) {
    const code = batch.entries.map(id => bundles.get(id))
    if (batch.phase === 'bootstrap') code.push(...shared)
    scripts.set(batch.url, code.join('\n;\n'))
  }
  const script = src => `<script src="${src.replaceAll('&', '&amp;')}"></script>`
  const head = [script(transportPath)]
  for (const [index, row] of bootInjections(graph).entries()) {
    if (row.kind === 'script-src') head.push(script(row.src))
    else if (row.kind === 'script-preload') head.push(`<link rel="preload" as="script" href="${row.src.replaceAll('&', '&amp;')}">`)
    else if (row.kind === 'script' || row.kind === 'global') {
      const path = `/_preview/boot-${index}.js`
      scripts.set(path, row.kind === 'script' ? row.text : `window[${JSON.stringify(row.name)}]=${JSON.stringify(row.value)};`)
      head.push(script(path))
    } else throw new Error(`Unexpected DSH index injection ${row.kind}`)
  }
  let index = readFileSync(join(dist, 'index.html'), 'utf8')
  const entryAsset = /src="\.\/(assets\/index-[\w-]+\.js)"/.exec(index)?.[1]
  if (!entryAsset) throw new Error('Missing built Web shell entry')
  if (upstreamBuild) {
    // The source build removes the expression evaluator before bundling.
    scripts.set(`/${entryAsset}`, replaceOnce(readFileSync(join(dist, entryAsset), 'utf8'),
      'new Function("ctx","expr",`\n  with (ctx) {\n    return eval(expr)\n  }\n`)',
      '(() => { throw new Error("Config expressions are disabled in this preview") })'))
    index = removeUpstreamIcons(index, './')
  }
  index = replaceOnce(index, '<head>', `<head>\n${head.join('\n')}`)
  index = replaceOnce(index, '<title>DSH Local Build</title>', `<link rel="icon" href="${brandPath}" type="image/svg+xml" />\n    <title>${brandName} · ${localHost ? '本地 Host' : 'DSH 参考预览'}</title>`)
  if (!localHost) index = replaceOnce(index, '</body>', '<aside style="position:fixed;bottom:3px;right:6px;z-index:10000;background:#162032;color:#fff;padding:2px 8px;border-radius:5px;font:12px system-ui;pointer-events:none">界面预览 · 未连接本地 Host</aside>\n</body>')

  const count = modules.length
  const send = (status, type, body) => new Response(body, { status, headers: {
    'Content-Type': type, 'Content-Security-Policy': csp, 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'no-store',
  } })
  const missing = () => send(404, 'text/plain', 'Not found')
  async function handle(request) {
    if (request.method !== 'GET') return missing()
    try {
      const parsed = new URL(request.url)
      const path = parsed.pathname
      const url = `${path}${parsed.search}`
      if (scripts.has(url)) return send(200, mime['.js'], scripts.get(url))
      if (path === '/' || path === '/index.html') return send(200, mime['.html'], index)
      if (path === brandPath) return send(200, mime['.svg'], brandSvg)
      const parts = path.slice(1).split('/').map(decodeURIComponent)
      let bytes
      if (parts[0] === 'assets') {
        bytes = await asset(dist, parts)
      } else if (parts[0] === 'plugins') {
        const root = roots.get(`${parts[1]}/${parts[2]}`)
        const rest = parts.slice(3)
        if (root && (rest[0] === 'assets' || (rest.length === 1 && /^client\.[\w.-]+\.js$/.test(rest[0])))) bytes = await asset(root, rest)
      }
      const type = mime[extname(path)]
      if (bytes && type) return send(200, type, bytes)
      return missing()
    } catch {
      return missing()
    }
  }
  async function writeDesktopAssets(destination) {
    if (!localHost) throw new Error('Preview assets cannot be packaged as a local Host')
    mkdirSync(destination, { recursive: true })
    const files = Object.create(null)
    const add = async path => {
      const response = await handle({ method: 'GET', url: `https://app${path}` })
      if (!response.ok) throw new Error(`Unable to stage DSH asset: ${path}`)
      const file = createHash('sha256').update(path).digest('hex')
      writeFileSync(join(destination, file), Buffer.from(await response.arrayBuffer()))
      files[path] = { file, type: response.headers.get('Content-Type') }
    }
    const addDirectory = async (base, prefix) => {
      for (const path of readdirSync(base, { recursive: true, withFileTypes: true })) {
        if (!path.isFile() || !mime[extname(path.name)]) continue
        const name = relative(base, join(path.parentPath, path.name)).replaceAll('\\', '/')
        await add(prefix + name)
      }
    }
    for (const path of ['/index.html', brandPath, ...scripts.keys()]) await add(path)
    await addDirectory(join(dist, 'assets'), '/assets/')
    for (const [id, dir] of roots) {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        if (entry.isDirectory() && entry.name === 'assets') await addDirectory(join(dir, 'assets'), `/plugins/${id}/assets/`)
        else if (entry.isFile() && /^client\.[\w.-]+\.js$/.test(entry.name)) await add(`/plugins/${id}/${entry.name}`)
      }
    }
    writeFileSync(join(destination, 'routes.json'), JSON.stringify({ csp, files }))
  }
  return { count, handle, writeDesktopAssets }
}

export async function startReferencePreview(upstream) {
  const assets = await prepareReferenceAssets(upstream)
  const server = createServer(async (request, response) => {
    const host = `127.0.0.1:${server.address()?.port}`
    if (request.headers.host !== host || !request.url?.startsWith('/')) return response.writeHead(404).end()
    const assetResponse = await assets.handle({ method: request.method, url: `http://${host}${request.url}` })
    response.writeHead(assetResponse.status, Object.fromEntries(assetResponse.headers))
      .end(Buffer.from(await assetResponse.arrayBuffer()))
  })
  await new Promise((ready, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', ready) })
  return { origin: `http://127.0.0.1:${server.address().port}`, count: assets.count, close: () => new Promise(resolve => server.close(resolve)) }
}

if (import.meta.main) {
  if (process.argv.includes('--electron')) {
    const electron = createRequire(import.meta.url)('electron')
    const env = { ...process.env }
    delete env.ELECTRON_RUN_AS_NODE
    delete env.NODE_OPTIONS
    const local = process.argv.includes('--local')
    if (local) delete env.DSH_SOURCE_ROOT
    const result = spawnSync(electron, [fileURLToPath(new URL('./dsh-reference-electron.mjs', import.meta.url)), ...local ? ['--local'] : []], { env, stdio: 'inherit' })
    if (result.error) throw result.error
    process.exitCode = result.status ?? 1
  } else {
    const preview = await startReferencePreview(process.env.DSH_SOURCE_ROOT)
    console.log(`DSH 参考预览 (${preview.count} modules): ${preview.origin}/index.html`)
    console.log('Ctrl+C 关闭；页面数据只在浏览器内存中。')
  }
}
