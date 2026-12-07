#!/usr/bin/env node
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const entry = resolve(here, 'engine', 'cli.mjs')
const output = process.argv[2] === undefined
  ? resolve(here, '..', '..', '..', 'build', 'project-generate.mjs')
  : resolve(process.argv[2])

const modules = []
const ids = new Map()
const external = new Set()

function visit(file) {
  if (ids.has(file)) return
  const id = modules.length
  ids.set(file, id)
  modules.push({ file, id, source: readFileSync(file, 'utf8') })
  const source = modules[id].source
  for (const match of source.matchAll(/^import\s+\{([\s\S]*?)\}\s+from\s+['"]([^'"]+)['"];?/gmu)) {
    const spec = match[2]
    if (spec.startsWith('node:')) {
      external.add(spec)
      continue
    }
    if (!spec.startsWith('.')) throw new Error(`unsupported package import ${spec} in ${file}`)
    visit(resolve(dirname(file), spec))
  }
}

visit(entry)

function transform(module) {
  let source = module.source.replace(/^#![^\n]*\n/u, '')
  source = source.replaceAll('import.meta.url', '__importMetaUrl')
  source = source.replace(
    /^import\s+\{([\s\S]*?)\}\s+from\s+['"]([^'"]+)['"];?/gmu,
    (match, names, spec) => {
      const imported = names.split(',').map((name) => name.trim()).filter(Boolean).join(', ')
      if (spec.startsWith('node:')) return `const { ${imported} } = __nodeRequire('${spec}');`
      const dependency = ids.get(resolve(dirname(module.file), spec))
      if (dependency === undefined) throw new Error(`unresolved import ${spec} in ${module.file}`)
      return `const { ${imported} } = __require(${dependency});`
    },
  )
  const exported = []
  source = source.replace(/^export\s+(function|class)\s+([A-Za-z_$][\w$]*)/gmu, (match, kind, name) => {
    exported.push(name)
    return `${kind} ${name}`
  })
  source = source.replace(/^export\s+const\s+([A-Za-z_$][\w$]*)/gmu, (match, name) => {
    exported.push(name)
    return `const ${name}`
  })
  source = source.replace(/^export\s+\{([^}]+)\};?/gmu, (match, names) => {
    for (const name of names.split(',').map((value) => value.trim()).filter(Boolean)) {
      exported.push(name)
    }
    return ''
  })
  if (/^export\b/mu.test(source)) throw new Error(`unsupported export in ${module.file}`)
  return `${source}\n${exported.map((name) => `exports.${name} = ${name};`).join('\n')}`
}

const header = `#!/usr/bin/env node
import { createRequire } from 'node:module'

const __nodeRequire = createRequire(import.meta.url)
const __importMetaUrl = import.meta.url
const __modules = new Map()
const __cache = new Map()
function __require(id) {
  if (__cache.has(id)) return __cache.get(id)
  const factory = __modules.get(id)
  if (factory === undefined) throw new Error('unknown bundled module: ' + id)
  const exports = {}
  __cache.set(id, exports)
  factory(exports, __require)
  return exports
}
`
const body = modules.map((module) => [
  `__modules.set(${module.id}, (exports, __require) => {`,
  transform(module),
  '})',
].join('\n')).join('\n')
const footer = `\n__require(${ids.get(entry)})\n`
const bundle = `${header}\n${body}\n${footer}`
mkdirSync(dirname(output), { recursive: true })
writeFileSync(output, bundle, 'utf8')
console.log(JSON.stringify({ output, bytes: Buffer.byteLength(bundle), modules: modules.length, external: [...external].sort() }, null, 2))
