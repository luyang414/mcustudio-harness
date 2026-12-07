#!/usr/bin/env node
/**
 * 知识包发布校验：清单契约、逐文件哈希、唯一产物、Skill/链接/生成 profile/模板、时钟与查询冒烟。
 *
 * 用法：node tools/build/verify.mjs --series <domain/vendor/series> [--skill-dir <dir>]
 */
import { createHash } from 'node:crypto'
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { loadSeries, seriesArgs, skillsRoot } from './series.mjs'

const require = createRequire(import.meta.url)
const fail = message => {
  console.error(`knowledge verify failed: ${message}`)
  process.exit(1)
}

function selectedSeries() {
  try {
    const args = seriesArgs({ 'skill-dir': { type: 'string' } })
    const { module, moduleRoot } = loadSeries(args.series)
    return { module, moduleRoot, skillDir: resolve(args['skill-dir'] ?? join(skillsRoot, module.skill.skill_id)) }
  } catch (error) {
    fail(error.message)
  }
}

const { module: moduleJson, moduleRoot, skillDir } = selectedSeries()
const expectedId = moduleJson.skill.skill_id
const suitePath = join(moduleRoot, 'tests', 'verify-bundle.mjs')
const seriesChecks = existsSync(suitePath) ? await import(pathToFileURL(suitePath)) : {}

const utf8Decoder = new TextDecoder('utf-8', { fatal: true })
const readUtf8 = (file, label = file) => {
  try {
    return utf8Decoder.decode(readFileSync(file))
  } catch {
    fail(`file is not valid UTF-8: ${label}`)
  }
}

function checkSkillFrontmatter(root, expectedId) {
  const source = readUtf8(join(root, 'SKILL.md'), 'SKILL.md')
  const lines = source.split(/\r?\n/)
  if (lines[0] !== '---') fail('SKILL.md frontmatter is missing')
  const end = lines.indexOf('---', 1)
  if (end < 0) fail('SKILL.md frontmatter is not closed')
  const header = lines.slice(1, end).join('\n')
  const name = /^name:\s*(.+)$/m.exec(header)?.[1]?.trim()
  if (name !== expectedId) fail(`SKILL.md name mismatch: ${String(name)}`)
  const descriptionMatch = /^description:\s*(?:>-|\|)?\s*\n?\s*(.+)$/m.exec(header)
  const description = descriptionMatch?.[1]?.trim() ?? ''
  if (description === '') fail('SKILL.md description is missing')
  if (/knowledge_(?:query|source)/.test(description)) fail('SKILL.md description must not name tools')
  if (!/^metadata:\s*$/m.test(header) || !/^\s+keywords:\s*\[/m.test(header)) {
    fail('SKILL.md metadata.keywords is missing')
  }
  if (lines.length > 200) fail(`SKILL.md has ${lines.length} lines; maximum is 200`)
  if (!/^#\s+\S/m.test(source)) fail('SKILL.md H1 is missing')
}

function checkCoverage(knowledgeDir) {
  const file = join(knowledgeDir, 'coverage.json')
  if (!existsSync(file)) return
  const coverage = JSON.parse(readUtf8(file, 'coverage.json'))
  const isText = value => typeof value === 'string' && value.trim() !== ''
  const isTextList = value => Array.isArray(value) && value.every(isText)
  if (coverage?.format !== 'mcu-coverage-sample/1' || !Array.isArray(coverage.items) || !isTextList(coverage.gaps)) {
    fail('coverage.json must declare the coverage format, items and gaps')
  }
  for (const item of coverage.items) {
    if (!isText(item?.ipType) || !isText(item.status) || !isTextList(item.parts)
      || !isText(item.scope) || !isTextList(item.gaps)) {
      fail('coverage.json contains an invalid item')
    }
  }
}

function checkPackageText(root) {
  const files = []
  const visit = (directory) => {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const full = join(directory, entry.name)
      const relative = full.slice(root.length + 1).replace(/\\/g, '/')
      if (relative === 'references/sources') continue
      if (entry.isDirectory()) {
        visit(full)
        continue
      }
      if (/\.(?:md|json)$/u.test(relative)) files.push({ full, relative })
    }
  }
  visit(root)
  files.push({ full: join(root, 'references/sources/manifest.json'), relative: 'references/sources/manifest.json' })
  for (const file of files) {
    const source = readUtf8(file.full, file.relative)
    if (/\bv3\b|chip-template-generate-v2|"(?:templateVersion|projectTemplates)"\s*:/iu.test(source)) {
      fail(`internal authoring reference in knowledge pack: ${file.relative}`)
    }
    if (!file.relative.endsWith('.md')) continue
    for (const match of source.matchAll(/\[[^\]]*\]\(([^)]+)\)/g)) {
      let target = match[1].trim()
      if (target === '' || target.startsWith('#') || /^[a-z][a-z0-9+.-]*:/i.test(target)) continue
      target = target.replace(/^<|>$/g, '').split('#')[0]
      if (target === '') continue
      const resolved = resolve(dirname(file.full), target)
      if (!existsSync(resolved)) fail(`broken Markdown link: ${file.relative} -> ${match[1]}`)
    }
  }
}

const safeRelative = (value) => typeof value === 'string' && value !== ''
  && !value.startsWith('/') && !/^[A-Za-z]:/.test(value)
  && !value.includes('\\') && !value.split('/').some((part) => part === '' || part === '.' || part === '..')

function checkSourceContents(skillRoot, dataManifest, module) {
  const sourceManifestPath = join(skillRoot, 'references', 'sources', 'manifest.json')
  if (!existsSync(sourceManifestPath)) fail('sources manifest is missing')
  const sourceManifest = JSON.parse(readFileSync(sourceManifestPath, 'utf8'))
  const contents = sourceManifest.contents
  if (contents === null || typeof contents !== 'object' || Array.isArray(contents)) fail('sources contents are missing')
  const sources = sourceManifest.sources ?? {}
  const documents = []
  let sdkEntry
  for (const [id, source] of Object.entries(sources)) {
    if (source.kind === 'datasheet') documents.push({ kind: 'datasheet', title: `${module.series} 数据手册`, version: source.version })
    if (source.kind === 'reference') documents.push({ kind: 'reference-manual', title: `${module.series} 参考手册`, version: source.version })
    if (source.kind === 'sdk') {
      if (sdkEntry !== undefined) fail('sources manifest declares more than one SDK')
      sdkEntry = { id, ...source }
    }
  }
  if (sdkEntry === undefined) fail('sources manifest declares no SDK')
  if (!Array.isArray(contents.documents)) fail('contents.documents must be an array')
  if (JSON.stringify(contents.documents) !== JSON.stringify(documents)) {
    fail(`contents.documents do not match source metadata: ${JSON.stringify(contents.documents)}`)
  }
  if (contents.sdk?.version !== sdkEntry.version || contents.sdk.version !== dataManifest.codeReference?.sdkVersion) {
    fail('contents.sdk.version does not match the SDK source and code reference')
  }
  const expectedRoot = `references/sources/${sdkEntry.original.replace(/\\/g, '/')}`
  if (contents.sdk?.root !== expectedRoot) fail(`contents.sdk.root mismatch: ${String(contents.sdk?.root)}`)
  const sdkRoot = join(skillRoot, expectedRoot)
  if (!existsSync(sdkRoot) || !existsSync(join(sdkRoot, 'Drivers'))) fail('contents.sdk.root is missing or has no Drivers directory')
  const profilePath = join(skillRoot, 'references', 'knowledge', 'project', 'profiles', `${module.series}.json`)
  const profile = JSON.parse(readFileSync(profilePath, 'utf8'))
  if (JSON.stringify(contents.sdk.libraries) !== JSON.stringify(Object.keys(profile.libraries))
    || JSON.stringify(contents.sdk.toolchains) !== JSON.stringify([...new Set(Object.values(profile.parts).flatMap(part => Object.keys(part.startup).filter(toolchain => Object.hasOwn(part.linker, toolchain))))])) {
    fail('contents.sdk.libraries and toolchains must match the generation profile')
  }
  const required = [
    profile.sdk?.system,
    ...profile.codegen.hal.modules.flatMap(module => module.sources),
    ...Object.values(profile.libraries ?? {}).flatMap(library => [
      ...(library.copyTrees ?? []).map(tree => tree.source),
      ...(library.sources ?? []),
    ]),
    ...Object.values(profile.parts ?? {}).flatMap(part => [
      ...Object.values(part.startup ?? {}).map(startup => startup.source),
      ...Object.values(part.linker ?? {}).filter(linker => linker.kind === 'sdk').map(linker => linker.source),
    ]),
  ].filter(value => value !== undefined)
  for (const relative of required) {
    if (!existsSync(join(sdkRoot, relative))) fail(`contents.sdk required file is missing: ${relative}`)
  }
  const packs = []
  for (const [directory, extension] of [['MDK', '.pack'], ['IAR', '.zip']]) {
    const full = join(sdkRoot, 'Packs', directory)
    if (!existsSync(full)) continue
    for (const entry of readdirSync(full, { withFileTypes: true })) {
      if (!entry.isFile() || !entry.name.toLowerCase().endsWith(extension)) continue
      const match = /^(.+)\.(\d+\.\d+\.\d+)\.pack$/u.exec(entry.name)
        ?? /^(.+?)[_-][vV]?(\d+\.\d+\.\d+)\.zip$/u.exec(entry.name)
      if (match === null) fail(`cannot derive device pack identity from ${entry.name}`)
      packs.push({ id: match[1], version: match[2] })
    }
  }
  packs.sort((left, right) => left.id.localeCompare(right.id) || left.version.localeCompare(right.version))
  const declared = Array.isArray(contents.devicePacks) ? [...contents.devicePacks] : []
  declared.sort((left, right) => String(left.id).localeCompare(String(right.id)) || String(left.version).localeCompare(String(right.version)))
  if (JSON.stringify(declared) !== JSON.stringify(packs)) {
    fail(`contents.devicePacks do not match bundled packs: ${JSON.stringify(declared)}`)
  }
}

function checkQueryContract(root) {
  const contract = readUtf8(join(root, 'references', 'query-contract.md'), 'query-contract.md')
  for (const action of ['info', 'instances', 'coverage', 'resolve', 'parameters', 'pins', 'pin', 'nvic', 'dma', 'rcc', 'guide', 'verify', 'peripheral_config', 'peripheral_fields']) {
    if (!contract.includes('`' + action + '`')) fail(`query-contract is missing action ${action}`)
  }
  const runtime = readFileSync(join(root, 'query.cjs'), 'utf8')
  if (!runtime.includes("action === 'verify'")) fail('query.cjs is missing verify dispatch')
}

if (!existsSync(skillDir)) fail(`missing build output: ${skillDir}`)
const manifest = JSON.parse(readFileSync(join(skillDir, 'manifest.json'), 'utf8'))
const expectedTarget = {
  kind: 'mcu-series',
  vendor: moduleJson.vendor,
  series: moduleJson.series,
  parts: moduleJson.parts.map((part) => part.id)
}
if (manifest.target?.series !== expectedTarget.series) {
  fail(`target mismatch: expected ${expectedTarget.series}, got ${manifest.target?.series}`)
}
if (manifest.skill_id !== expectedId) fail(`skill_id mismatch: ${manifest.skill_id}`)
if (manifest.domain !== moduleJson.domain || manifest.vendor !== moduleJson.vendor || manifest.subject !== moduleJson.subject) {
  fail('domain/vendor/subject do not match module.json')
}
if (JSON.stringify(manifest.target) !== JSON.stringify(expectedTarget)) fail('target does not match module.json')
const expectedPackageId = moduleJson.vendor + '.' + moduleJson.subject
if (manifest.package_id !== expectedPackageId) fail(`package_id mismatch: expected ${expectedPackageId}`)
if (manifest.version !== moduleJson.skill.version) fail(`version mismatch: expected ${moduleJson.skill.version}`)
const expectedCapabilities = moduleJson.skill.capabilities
if (JSON.stringify([...manifest.capabilities].sort()) !== JSON.stringify([...expectedCapabilities].sort())) {
  fail('capabilities do not match coveredIpTypes')
}
if (manifest.distribution !== moduleJson.skill.distribution) fail('distribution does not match module.json')
if (typeof manifest.license !== 'string' || manifest.license.trim() === '') fail('license is missing')
if (manifest.query !== undefined) {
  const binding = manifest.query.binding
  if (binding?.format !== 'vendor-query-binding/1'
    || !Array.isArray(binding.request) || !Array.isArray(binding.response)
    || ['packageId', 'packageVersion', 'device', 'package'].some(field =>
      !binding.request.includes(field) || !binding.response.includes(field))) {
    fail('query.binding must declare packageId/packageVersion/device/package in request and response')
  }
}
if (manifest.generator !== undefined || existsSync(join(skillDir, 'project-generate.mjs'))) {
  fail('series knowledge pack contains a project generator')
}

const skillsDir = dirname(skillDir)
for (const entry of readdirSync(skillsDir, { withFileTypes: true })) {
  if (!entry.isDirectory() || join(skillsDir, entry.name) === skillDir) continue
  const other = join(skillsDir, entry.name, 'manifest.json')
  if (!existsSync(other)) continue
  try {
    const parsed = JSON.parse(readFileSync(other, 'utf8'))
    if (parsed.package_id === expectedPackageId) fail(`duplicate package output: ${entry.name}`)
  } catch {
    // 不可读的旧目录不属于本次产物，留给人工清理。
  }
}

const knowledgeDir = join(skillDir, 'references', 'knowledge')
const dataManifest = JSON.parse(readFileSync(join(knowledgeDir, 'manifest.json'), 'utf8'))
if (dataManifest.series !== moduleJson.series || dataManifest.id !== expectedPackageId || dataManifest.version !== manifest.version
  || JSON.stringify([...dataManifest.devices].sort()) !== JSON.stringify([...expectedTarget.parts].sort())) {
  fail('bundled knowledge manifest does not match the selected series, package, version and parts')
}
if (JSON.stringify(dataManifest.coveredIpTypes.map(name => name.toLowerCase()).sort()) !== JSON.stringify([...expectedCapabilities].sort())) {
  fail('bundled knowledge coverage does not match module.json')
}
const ipGuides = dataManifest.ipGuides ?? {}
if (ipGuides === null || typeof ipGuides !== 'object' || Array.isArray(ipGuides)) {
  fail('ipGuides must be an object when present')
}
for (const [ipType, relative] of Object.entries(ipGuides)) {
  if (typeof relative !== 'string' || !relative.startsWith('ips/') || relative.includes('\\')
    || relative.split('/').some((part) => part === '' || part === '.' || part === '..')) {
    fail(`ipGuides.${ipType} path is invalid: ${String(relative)}`)
  }
  if (!existsSync(join(knowledgeDir, relative))) {
    fail(`ipGuides.${ipType} path is missing: ${relative}`)
  }
}
if (existsSync(join(knowledgeDir, 'guides'))) fail('legacy guides/ directory is still present')
if (existsSync(join(skillDir, 'references', 'project-generation.md'))) {
  fail('legacy project-generation.md is still present')
}
checkSkillFrontmatter(skillDir, expectedId)
checkPackageText(skillDir)
checkQueryContract(skillDir)
checkSourceContents(skillDir, dataManifest, moduleJson)
if (existsSync(join(knowledgeDir, 'project', 'templates'))) fail('series knowledge pack contains project templates')
seriesChecks.checkGenerationProfile?.({
  root: knowledgeDir, skillRoot: skillDir, module: moduleJson, dataManifest, safeRelative, fail
})

const declared = new Map((manifest.files ?? []).map((file) => [file.path, file]))
const actual = []
const visit = (directory) => {
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const full = join(directory, entry.name)
    if (entry.isDirectory()) {
      visit(full)
      continue
    }
    const relative = full.slice(skillDir.length + 1).replace(/\\/g, '/')
    if (relative === 'manifest.json') continue
    actual.push(relative)
  }
}
visit(skillDir)
for (const file of actual) {
  const entry = declared.get(file)
  if (entry === undefined) fail(`undeclared file: ${file}`)
  const bytes = readFileSync(join(skillDir, file))
  if (bytes.length !== entry.bytes) fail(`size mismatch: ${file}`)
  const digest = createHash('sha256').update(bytes).digest('hex')
  if (digest !== entry.sha256) fail(`digest mismatch: ${file}`)
  declared.delete(file)
}
if (declared.size > 0) fail(`missing declared file: ${[...declared.keys()][0]}`)
checkCoverage(knowledgeDir)

const bundledSources = JSON.parse(readFileSync(join(skillDir, 'references', 'sources', 'manifest.json'), 'utf8'))
if (bundledSources.distribution !== manifest.distribution) fail('bundled sources distribution does not match the package')
const sourceIds = new Set()
if (!Array.isArray(manifest.sources) || manifest.sources.length === 0) fail('sources are missing')
for (const source of manifest.sources) {
  if (!source.source_id || sourceIds.has(source.source_id) || !source.kind || !source.version
    || !source.license || source.distribution !== manifest.distribution
    || bundledSources.sources?.[source.source_id]?.distribution !== source.distribution) fail('invalid or duplicate source metadata')
  sourceIds.add(source.source_id)
  if (typeof source.path !== 'string' || !source.path.startsWith('references/sources/')
    || source.path.split('/').some(part => part === '' || part === '.' || part === '..')) {
    fail(`source path is invalid: ${source.source_id}`)
  }
  if (source.kind === 'sdk') {
    const prefix = `${source.path}/`
    const files = manifest.files.filter(file => file.path.startsWith(prefix))
      .sort((left, right) => left.path < right.path ? -1 : left.path > right.path ? 1 : 0)
    if (files.length === 0) fail(`SDK source contains no declared files: ${source.source_id}`)
    const tree = createHash('sha256')
    for (const file of files) {
      tree.update(`${file.path.slice(prefix.length)}\t${file.bytes}\t${file.sha256}\n`, 'utf8')
    }
    if (source.sha256 !== `sha256-tree:${tree.digest('hex')}`) fail(`SDK source digest mismatch: ${source.source_id}`)
  } else {
    const file = manifest.files.find(file => file.path === source.path)
    if (file === undefined || source.sha256 !== `sha256:${file.sha256}`) fail(`source digest mismatch: ${source.source_id}`)
  }
}

const evidencePath = join(skillDir, 'references', 'knowledge', 'evidence-map.json')
const sourceManifestPath = join(skillDir, 'references', 'sources', 'manifest.json')
const chunksPath = join(skillDir, 'references', 'sources', 'chunks.jsonl')
const sdkRoot = join(skillDir, 'references', 'sources', 'sdk')
let evidenceFacts = 0
if (existsSync(evidencePath)) {
  const evidence = JSON.parse(readFileSync(evidencePath, 'utf8'))
  if (evidence.format !== 'mcu-knowledge-evidence/0.1' || !evidence.facts || typeof evidence.facts !== 'object') {
    fail('evidence-map format is invalid')
  }
  const sources = JSON.parse(readFileSync(sourceManifestPath, 'utf8')).sources ?? {}
  const chunks = new Map()
  const sections = new Set()
  for (const line of readFileSync(chunksPath, 'utf8').split(/\r?\n/)) {
    if (!line) continue
    const chunk = JSON.parse(line)
    chunks.set(chunk.chunk_id, chunk)
    sections.add(chunk.source_id + '\u0000' + chunk.section_slug)
  }
  for (const [fact, refs] of Object.entries(evidence.facts)) {
    if (!Array.isArray(refs) || refs.length === 0) fail(`evidence ${fact} has no locator`)
    for (const ref of refs) {
      if (!sources[ref.source_id]) fail(`evidence ${fact} source is not registered: ${ref.source_id}`)
      if (typeof ref.chunk_id === 'string') {
        const chunk = chunks.get(ref.chunk_id)
        if (chunk === undefined) fail(`evidence ${fact} chunk is missing: ${ref.chunk_id}`)
        if (chunk.source_id !== ref.source_id) fail(`evidence ${fact} chunk source mismatch`)
        if (ref.section_slug !== undefined && chunk.section_slug !== ref.section_slug) fail(`evidence ${fact} section mismatch`)
        if (typeof ref.match === 'string' && !String(chunk.text ?? '').includes(ref.match)) {
          fail(`evidence ${fact} chunk does not contain the expected text`)
        }
      } else if (typeof ref.sdk_path === 'string') {
        if (!/^[A-Za-z0-9._/-]+$/u.test(ref.sdk_path) || ref.sdk_path.split('/').includes('..')) fail(`evidence ${fact} sdk_path is unsafe`)
        if (!manifest.files.some(({ path }) => path === 'references/sources/sdk/' + ref.sdk_path)) {
          fail(`evidence ${fact} sdk path is not declared: ${ref.sdk_path}`)
        }
        const file = join(sdkRoot, ...ref.sdk_path.split('/'))
        if (!existsSync(file)) fail(`evidence ${fact} sdk file is missing: ${ref.sdk_path}`)
        if (!Number.isSafeInteger(ref.line) || ref.line < 1) fail(`evidence ${fact} sdk line is invalid`)
        const lines = readFileSync(file, 'utf8').split(/\r?\n/)
        if (ref.line > lines.length) fail(`evidence ${fact} sdk line is out of range: ${ref.sdk_path}:${ref.line}`)
        if (typeof ref.match === 'string' && !lines[ref.line - 1].includes(ref.match)) {
          fail(`evidence ${fact} sdk line does not contain the expected text`)
        }
      } else if (typeof ref.section_slug === 'string') {
        if (!sections.has(ref.source_id + '\u0000' + ref.section_slug)) fail(`evidence ${fact} section is missing`)
      } else {
        fail(`evidence ${fact} has no usable locator`)
      }
    }
    evidenceFacts += 1
  }
}

const { query } = require(join(skillDir, 'query.cjs'))
let checked = 0
const consumerPaths = JSON.parse(readFileSync(join(knowledgeDir, 'clock.json'), 'utf8')).consumerPaths
for (const part of moduleJson.parts) {
  const context = { device: part.id, packageVersion: manifest.version }
  const info = query(knowledgeDir, { ...context, action: 'info' })
  const instances = query(knowledgeDir, { ...context, action: 'instances' })
  if (info.status !== 'ok' || instances.status !== 'ok') fail('query info or instances failed for ' + part.id)
  checked += 2
  for (const [instance, entry] of Object.entries(instances.data)) {
    if (typeof entry.rcc?.source !== 'string' || entry.rcc.source.trim() === '') {
      fail('desktop peripheral view requires rcc.source for ' + part.id + ' / ' + instance)
    }
    const clockPath = consumerPaths[instance] ?? consumerPaths[instance.replace(/\d+$/, '')]
    if (!Array.isArray(clockPath) || clockPath.length === 0) {
      fail('desktop clock view requires a consumer path for ' + part.id + ' / ' + instance)
    }
    const parameters = query(knowledgeDir, { ...context, action: 'parameters', instance })
    const guide = query(knowledgeDir, { ...context, action: 'guide', instance })
    if (parameters.status !== 'ok' || Object.keys(parameters.data.parameters).length === 0 || guide.status !== 'ok') {
      fail('bundled parameters or guide unavailable for ' + part.id + ' / ' + instance)
    }
    checked += 2
  }
}

if (seriesChecks.checkBundle) {
  checked += seriesChecks.checkBundle({
    query, skillDir, knowledgeDir, manifest, bundledSources, sdkRoot, evidenceFacts, safeRelative, readUtf8, fail
  })
}

console.log(JSON.stringify({
  skill_id: manifest.skill_id,
  version: manifest.version,
  files: actual.length,
  queries: checked,
  evidence_facts: evidenceFacts,
  target: manifest.target,
  capabilities: manifest.capabilities,
  distribution: manifest.distribution
}, null, 2))
